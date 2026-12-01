#!/usr/bin/env bash
# Prüft die GNOME-Erweiterung in einer headless GNOME Shell (kein Fenster, kein Fokuswechsel).
# Alles läuft mit Fixture-HOME, eigenem D-Bus, eigener dconf-Datenbank und gefälschten Programmen –
# die echte Sitzung, die echte dconf und die echten Mounts bleiben unberührt.
#
# Aufruf: scripts/shell-test.sh [Ausgabeordner für den Screenshot]
# Exit 0, wenn die Erweiterung lädt, das Menü die Fixture-Hosts zeigt, eine Aktion ankommt und ein gestoppter
# Server als »ssh-mounter starten« erscheint.
set -euo pipefail

ROOT_DIR="$(dirname "$(dirname "$(readlink -f "$0")")")"
UUID="ssh-mounter@patric"

if [[ "${1:-}" != "--inner" ]]; then
  OUT_DIR="$(readlink -f "${1:-$PWD}")"
  T="$(mktemp -d)"
  FX_READY=0
  cleanup() {
    # Nur den Server des Fixture-HOME beenden – nie einen des echten HOME (falls der Aufbau scheiterte).
    if [[ "$FX_READY" == "1" ]]; then
      node "$ROOT_DIR/server/client.js" quit >/dev/null 2>&1 || true
    fi
    rm -rf "$T"
  }
  trap cleanup EXIT

  # Fixture-HOME mit gefälschten Werkzeugen (sshfs, wezterm, code, systemctl, …).
  FX_MODULE="$ROOT_DIR/scripts/fixture-home.js" FX_BASE="$T" node -e '
    import(process.env.FX_MODULE).then(({ createFixtureHome }) => {
      const fs = require("node:fs");
      const fx = createFixtureHome(process.env.FX_BASE);
      const lines = Object.entries(fx.env).map(([k, v]) => `export ${k}=${JSON.stringify(String(v))}`);
      lines.push(`export FX_LAUNCH_LOG=${JSON.stringify(fx.launchLog)}`);
      fs.writeFileSync(process.env.FX_BASE + "/env.sh", lines.join("\n") + "\n");
    });
  '
  # Ab hier ist HOME das Fixture-HOME (auch für cleanup).
  # shellcheck disable=SC1091
  source "$T/env.sh"
  [[ "$HOME" == "$T"/* ]] || { echo "FEHLER: Fixture-HOME nicht gesetzt" >&2; exit 1; }
  FX_READY=1

  # Zustand für ein volles Menü: docker1 und ein Ordner gepinnt, ha ganz eingehängt.
  mkdir -p "$HOME/.config/ssh-mounter" "$HOME/mnt/ha"
  printf '%s\n' '{"favorites":[{"kind":"ssh","alias":"docker1","level":1},{"kind":"ssh","alias":"docker1","path":"/opt/app","level":1}]}' \
    > "$HOME/.config/ssh-mounter/state.json"
  printf 'ha:/ %s fuse.sshfs rw,nosuid,nodev 0 0\n' "$HOME/mnt/ha" > "$SSM_PROC_MOUNTS"

  mkdir -p "$T/data/gnome-shell/extensions" "$T/config"
  ln -s "$ROOT_DIR/gnome-extension/$UUID" "$T/data/gnome-shell/extensions/$UUID"
  ln -s "$ROOT_DIR/scripts/shell-test-helper@local" "$T/data/gnome-shell/extensions/shell-test-helper@local"
  printf '#!/bin/sh\nprintf "%%s\\n" "$@" >> "%s"\n' "$T/browser.log" > "$T/fake-browser"
  chmod +x "$T/fake-browser"

  env -u GNOME_SHELL_SESSION_MODE -u DISPLAY -u WAYLAND_DISPLAY \
    XDG_DATA_HOME="$T/data" XDG_CONFIG_HOME="$T/config" XDG_CACHE_HOME="$HOME/.cache" \
    SSH_MOUNTER_BROWSER="$T/fake-browser" SSM_NO_SYSTEMD_RUN=1 SSM_IDLE_GRACE_MS=2000 \
    T="$T" OUT_DIR="$OUT_DIR" \
    dbus-run-session -- "$0" --inner
  exit $?
fi

# ---- innerhalb der eigenen D-Bus-Sitzung ----
fail() { echo "FEHLER: $*" >&2; exit 1; }
ev() {
  gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell --method org.gnome.Shell.Eval "$1"
}

gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell enabled-extensions "['shell-test-helper@local', '$UUID']"
[[ -f "$XDG_CONFIG_HOME/dconf/user" ]] || fail "dconf schreibt nicht in die isolierte Datenbank"

gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x800 >"$T/shell.log" 2>&1 &
SHELL_PID=$!
trap 'kill $SHELL_PID 2>/dev/null; wait $SHELL_PID 2>/dev/null || true' EXIT

for _ in $(seq 1 60); do
  if ev '1' 2>/dev/null | grep -q "true"; then break; fi
  sleep 0.5
done
ev '1' | grep -q true || fail "Eval nicht erreichbar (unsicherer Modus?)"

echo "Erweiterungszustand: $(ev "Main.extensionManager.lookup('$UUID')?.state + ' ' + (Main.extensionManager.lookup('$UUID')?.error ?? '')")"
ev "Main.extensionManager.lookup('$UUID')?.state === 1" | grep -q "'true'" || fail "Erweiterung nicht aktiv"

for _ in $(seq 1 40); do
  [[ -f "$HOME/.cache/ssh-mounter/endpoint.json" ]] && break
  sleep 0.5
done
[[ -f "$HOME/.cache/ssh-mounter/endpoint.json" ]] || fail "Server wurde nicht gestartet"
sleep 1

MENU="Main.panel.statusArea['$UUID'].menu"
ITEMS="$MENU._getMenuItems().map(i => (i.label_actor?.text ?? i.label?.text ?? '') + (i.menu ? ' [' + i.menu._getMenuItems().map(s => s.label_actor?.text ?? '').join(', ') + ']' : '')).join(' | ')"

ev "$MENU.open(false); true" >/dev/null
sleep 2
LIST="$(ev "$ITEMS")"
echo "Menü: $LIST"
for want in "Fenster öffnen" "Eingehängt" "Pinned" "docker1: /opt/app" "Alle Server" "docker2" "web1" "Beenden"; do
  grep -q "$want" <<<"$LIST" || fail "Menü enthält »$want« nicht"
done
# Gruppe »Docker« aufklappen, damit der Screenshot die Knöpfe einer Gruppe zeigt.
ev "(() => { const g = $MENU._getMenuItems().find(i => i.menu && i.label?.text === 'Docker'); g?.setSubmenuShown(true); return Boolean(g); })()" >/dev/null
sleep 1
gdbus call --session --dest org.gnome.Shell.Screenshot --object-path /org/gnome/Shell/Screenshot \
  --method org.gnome.Shell.Screenshot.Screenshot false false "$OUT_DIR/tray-menu.png" >/dev/null \
  && echo "Screenshot: $OUT_DIR/tray-menu.png"

# Klick auf die Zeile docker1 in einer Gruppe: erste Aktion ist »Terminal«.
ev "(() => { for (const g of $MENU._getMenuItems()) { if (!g.menu) continue; for (const r of g.menu._getMenuItems()) if (r.label_actor?.text === 'docker1') { r.activate(null); return true; } } return false; })()" | grep -q "true" \
  || fail "Zeile docker1 nicht gefunden"
for _ in $(seq 1 20); do
  grep -q "ARG docker1" "$FX_LAUNCH_LOG" 2>/dev/null && break
  sleep 0.25
done
grep -q "CALL wezterm" "$FX_LAUNCH_LOG" && grep -q "ARG docker1" "$FX_LAUNCH_LOG" \
  || fail "Terminal-Aktion kam nicht an: $(cat "$FX_LAUNCH_LOG" 2>/dev/null)"
echo "Aktion: wezterm $(grep '^ARG' "$FX_LAUNCH_LOG" | tr '\n' ' ')"

# »Fenster öffnen«: Server startet den (Ersatz-)Browser mit einer Startdatei.
ev "Main.extensionManager.lookup('$UUID').stateObj._showWindow(); true" >/dev/null
for _ in $(seq 1 20); do
  grep -q -- "--app=file://" "$T/browser.log" 2>/dev/null && break
  sleep 0.25
done
grep -q -- "--app=file://.*start-" "$T/browser.log" || fail "Fenster öffnen startete keinen Browser"
echo "Fenster: $(grep -- '--app=' "$T/browser.log" | tail -1)"

# Doppelklick im Anwendungsmenü: zwei gleichzeitige ShowWindow-Aufrufe per D-Bus öffnen genau ein Fenster.
BEFORE="$(grep -c -- '--app=' "$T/browser.log")"
CALLS=()
for _ in 1 2; do
  gdbus call --session --dest org.gnome.Shell --object-path /de/patric/SshMounter \
    --method de.patric.SshMounter.ShowWindow >/dev/null &
  CALLS+=($!)
done
wait "${CALLS[@]}"
sleep 3
AFTER="$(grep -c -- '--app=' "$T/browser.log")"
[[ "$AFTER" -eq $((BEFORE + 1)) ]] || fail "Doppelter ShowWindow-Aufruf öffnete $((AFTER - BEFORE)) Fenster statt 1"
echo "ShowWindow (doppelt): 1 Fenster"

# Server von außen beenden: Menü muss »ssh-mounter starten« zeigen, Shell bleibt bedienbar.
node "$(dirname "$0")/../server/client.js" quit
sleep 1
ev "$MENU.close(); $MENU.open(false); true" >/dev/null
sleep 1
LIST="$(ev "$ITEMS")"
echo "Menü nach Stopp: $LIST"
grep -q "ssh-mounter starten" <<<"$LIST" || fail "Menü zeigt nach Stopp nicht »ssh-mounter starten«"

if grep -E "JS ERROR|$UUID.*(Error|error)" "$T/shell.log" >/dev/null; then
  grep -E -A5 "JS ERROR|$UUID" "$T/shell.log" | head -40 >&2
  fail "Fehler im Shell-Log"
fi
echo "OK"
