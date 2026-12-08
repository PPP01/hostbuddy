import fs from 'node:fs';
import path from 'node:path';

/** Das Passwort, das die Fakes (sshfs, ssm-cifs, smbclient) erwarten. */
export const FIXTURE_PASSWORD = 'geheim';

// Einfach-Anführungszeichen für Bash, damit eingesetzte Pfade nie ausgewertet werden.
export const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;

/**
 * Legt gefälschte Binaries an, die statt echter Systemwerkzeuge nur die
 * Datei procFile (Ersatz für /proc/mounts) verändern, Aktionen protokollieren
 * oder einfache Schlüsselbund- und CIFS-Operationen simulieren.
 *
 * Binaries: sshfs, fusermount3, ssh, sudo, ssm-cifs, smbclient, secret-tool,
 *           wezterm, code, xdg-open, systemctl, notify-send;
 *           mit automountRoot (#15) zusätzlich ssm-automount und ssm-automount-trigger.
 * kein gio mehr (gvfs entfällt).
 */
export function createFakeBinaries(dir, { procFile, busyFile, launchLog, keyringDir, mountRoot, automountRoot, automountUser }) {
  fs.mkdirSync(dir, { recursive: true });

  // ── sshfs ─────────────────────────────────────────────────────────────────
  // Host »passwort« verlangt password_stdin in den Optionen und »geheim« auf stdin.
  const sshfs = [
    '#!/usr/bin/env bash',
    `PROC=${q(procFile)}`,
    'src="$1"',
    'mp="$2"',
    'alias="${src%%:*}"',
    '# Host passwort: password_stdin prüfen und Passwort von stdin lesen',
    'if [ "$alias" = "passwort" ]; then',
    '  has_pw_stdin=0',
    '  for a in "$@"; do',
    '    case "$a" in *password_stdin*) has_pw_stdin=1 ;; esac',
    '  done',
    '  pw=""',
    '  if [ "$has_pw_stdin" = 1 ]; then',
    '    IFS= read -r pw',
    '  fi',
    `  if [ "$has_pw_stdin" = 0 ] || [ "$pw" != ${q(FIXTURE_PASSWORD)} ]; then`,
    '    echo "Permission denied (publickey,password)." >&2',
    '    exit 1',
    '  fi',
    'fi',
    'if [ "$alias" = "fehler" ]; then',
    '  echo "ssh: connect to host fehler port 22: Connection refused" >&2',
    '  exit 1',
    'fi',
    'printf \'%s %s fuse.sshfs rw 0 0\\n\' "$src" "$mp" >> "$PROC"',
    '[ -d "$mp" ] && mkdir -p "$mp/srv"',
    'exit 0',
    ''
  ].join('\n');

  // ── fusermount3 ────────────────────────────────────────────────────────────
  const fusermount3 = [
    '#!/usr/bin/env bash',
    `PROC=${q(procFile)}`,
    `BUSY=${q(busyFile)}`,
    'flag="$1"',
    'mp="$2"',
    'if [ -e "$BUSY" ] && [ "$flag" = "-u" ]; then',
    '  echo "fusermount3: failed to unmount $mp: Device or resource busy" >&2',
    '  exit 1',
    'fi',
    'tmp="$PROC.tmp.$$"',
    'awk -v mp="$mp" \'$2 != mp\' "$PROC" > "$tmp"',
    'mv "$tmp" "$PROC"',
    'exit 0',
    ''
  ].join('\n');

  // ── ssh ────────────────────────────────────────────────────────────────────
  const ssh = [
    '#!/usr/bin/env bash',
    'self="$(cd "$(dirname "$0")" && pwd -P)"',
    'for a in "$@"; do',
    '  if [ "$a" = "--" ]; then break; fi',
    '  if [ "$a" = "-G" ]; then',
    '    clean=""',
    '    IFS=: read -ra parts <<< "$PATH"',
    '    for p in "${parts[@]}"; do',
    '      real="$(cd "$p" 2>/dev/null && pwd -P)"',
    '      [ "$real" = "$self" ] || clean="${clean:+$clean:}$p"',
    '    done',
    '    if [ -n "$SSM_FAKE_SSH_ACTIVE" ]; then',
    '      echo "fake-ssh: echtes ssh nicht gefunden (Rekursion abgebrochen)" >&2',
    '      exit 126',
    '    fi',
    '    SSM_FAKE_SSH_ACTIVE=1 PATH="$clean" exec ssh "$@"',
    '  fi',
    'done',
    'while [ $# -gt 0 ] && [ "$1" != "--" ]; do shift; done',
    'shift',
    'target="$1"',
    'shift',
    'case "$target" in',
    '  fehler)',
    '    echo "ssh: connect to host fehler port 22: Connection refused" >&2',
    '    exit 255 ;;',
    '  schluessel)',
    '    echo "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@" >&2',
    '    echo "@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @" >&2',
    '    echo "Host key verification failed." >&2',
    '    exit 255 ;;',
    'esac',
    'cmd="$*"',
    'exec sh -c "$cmd"',
    ''
  ].join('\n');

  // ── sudo ───────────────────────────────────────────────────────────────────
  // Verwirft ein führendes -n und führt den Rest aus.
  const sudo = [
    '#!/usr/bin/env bash',
    '[ "$1" = "-n" ] && shift',
    'exec "$@"',
    ''
  ].join('\n');

  // ── ssm-cifs ───────────────────────────────────────────────────────────────
  // Simuliert den echten CIFS-Helfer: mount liest genau drei Zeilen von stdin
  // (Benutzer, Domain, Passwort, jede mit Zeilenumbruch), danach EOF.
  // Zu wenige oder zu viele Zeilen → Exit 2 (wie der echte Helfer).
  // Argumente: mount erwartet genau sub+host+share ($#=3),
  // umount sub+host+share und optional --lazy ($#=3 oder 4).
  // Passwort »geheim«; Freigabe Musik auf nas.test auch als Gast (leeres PW).
  // Leerzeichen werden im procFile als \040 kodiert.
  const ssm_cifs = [
    '#!/usr/bin/env bash',
    `PROC=${q(procFile)}`,
    `BUSY=${q(busyFile)}`,
    `MROOT=${q(mountRoot)}`,
    'sub="$1"',
    'host="$2"',
    'share="$3"',
    'lazy="$4"',
    'mp="$MROOT/$host/$share"',
    '# Leerzeichen als \\040 kodieren (für procFile)',
    'enc_mp="${mp// /\\\\040}"',
    'enc_src="//${host}/${share}"',
    'enc_src="${enc_src// /\\\\040}"',
    '',
    'if [ "$sub" = "mount" ]; then',
    '  # Genau drei Argumente (sub host share) erforderlich',
    '  if [ "$#" -ne 3 ]; then',
    '    echo "ssm-cifs: mount erwartet genau host und share" >&2',
    '    exit 2',
    '  fi',
    '  # Genau drei stdin-Zeilen lesen; zu wenige oder zu viele → Exit 2',
    '  IFS= read -r user   || exit 2',
    '  IFS= read -r domain || exit 2',
    '  IFS= read -r pw     || exit 2',
    '  if IFS= read -r extra || [ -n "${extra:-}" ]; then exit 2; fi',
    '  if [ "$host" = "weg.test" ]; then',
    '    echo "mount error(113): No route to host" >&2',
    '    exit 32',
    '  fi',
    '  # Leeres Passwort: nur Musik auf nas.test als Gast erlaubt',
    '  if [ -z "$pw" ]; then',
    '    if [ "$host" = "nas.test" ] && [ "$share" = "Musik" ]; then',
    '      :  # Gast-Zugriff erlaubt',
    '    else',
    '      echo "mount error(13): Permission denied" >&2',
    '      exit 32',
    '    fi',
    `  elif [ "$pw" != ${q(FIXTURE_PASSWORD)} ]; then`,
    '    echo "mount error(13): Permission denied" >&2',
    '    exit 32',
    '  fi',
    '  mkdir -p "$mp"',
    '  printf \'%s %s cifs rw 0 0\\n\' "$enc_src" "$enc_mp" >> "$PROC"',
    '  touch "$mp/beispiel.txt"',
    '  exit 0',
    'fi',
    '',
    'if [ "$sub" = "umount" ]; then',
    '  # Drei oder vier Argumente; viertes darf nur --lazy sein',
    '  if [ "$#" -lt 3 ] || [ "$#" -gt 4 ]; then',
    '    echo "ssm-cifs: umount erwartet host share [--lazy]" >&2',
    '    exit 2',
    '  fi',
    '  if [ "$#" -eq 4 ] && [ "$lazy" != "--lazy" ]; then',
    '    echo "ssm-cifs: unbekannte Option: $lazy" >&2',
    '    exit 2',
    '  fi',
    '  if [ -e "$BUSY" ] && [ "$lazy" != "--lazy" ]; then',
    '    echo "umount: $mp: target is busy." >&2',
    '    exit 32',
    '  fi',
    '  rm -f "$mp/beispiel.txt"',
    '  rmdir "$mp" 2>/dev/null || true',
    '  tmp="$PROC.tmp.$$"',
    '  # ENVIRON statt -v, damit \\040 nicht als Awk-Escape gedeutet wird',
    '  SSM_AWK_MP="$enc_mp" awk \'$2 != ENVIRON["SSM_AWK_MP"]\' "$PROC" > "$tmp"',
    '  mv "$tmp" "$PROC"',
    '  exit 0',
    'fi',
    '',
    'echo "ssm-cifs: unbekannter Befehl: $sub" >&2',
    'exit 2',
    ''
  ].join('\n');

  // ── ssm-automount (#15) ───────────────────────────────────────────────────
  // Simuliert den root-Helfer: arm trägt autofs am Baumpfad <root>/<benutzer>/<name> ein und legt den Ordner an;
  // unmount entfernt nur die fuse.sshfs-Zeile (autofs bleibt, wie beim echten Helfer); disarm entfernt beide.
  // Alias und Pfad merkt sich arm in <root>/.arm/<name> für den Fake-Trigger. Exit 5 = belegt (busyFile).
  const ssm_automount = [
    '#!/usr/bin/env bash',
    `PROC=${q(procFile)}`,
    `BUSY=${q(busyFile)}`,
    `ROOT=${q(automountRoot ?? '')}`,
    `USERNAME=${q(automountUser ?? '')}`,
    'cmd="$1"',
    'name="$2"',
    'tree="$ROOT/$USERNAME/$name"',
    '# Zeilen am Baumpfad entfernen: alle (disarm) oder nur fuse.sshfs (unmount)',
    'drop() {',
    '  tmp="$PROC.tmp.$$"',
    '  SSM_AWK_MP="$tree" SSM_AWK_ALL="$1" awk \'$2 != ENVIRON["SSM_AWK_MP"] || (ENVIRON["SSM_AWK_ALL"] != "1" && $3 != "fuse.sshfs")\' "$PROC" > "$tmp"',
    '  mv "$tmp" "$PROC"',
    '}',
    'case "$cmd" in',
    '  --version) echo "ssm-automount 1"; exit 0 ;;',
    '  --probe) exit 0 ;;',
    '  arm)',
    '    [ "$#" -eq 7 ] || { echo "ssm-automount: arm erwartet sechs Argumente" >&2; exit 2; }',
    '    mkdir -p "$tree" "$ROOT/.arm"',
    '    printf \'%s\\n%s\\n\' "$3" "$4" > "$ROOT/.arm/$name"',
    '    drop 1',
    '    printf \'systemd-1 %s autofs rw 0 0\\n\' "$tree" >> "$PROC"',
    '    exit 0 ;;',
    '  unmount)',
    '    if [ -e "$BUSY" ] && [ "$3" != "--lazy" ]; then',
    '      echo "ssm-automount: belegt: »$tree« ist eingehängt" >&2',
    '      exit 5',
    '    fi',
    '    rm -f "$tree/beispiel.txt"',
    '    drop 0',
    '    exit 0 ;;',
    '  disarm)',
    '    rm -f "$tree/beispiel.txt" "$ROOT/.arm/$name"',
    '    rmdir "$tree" 2>/dev/null || true',
    '    drop 1',
    '    exit 0 ;;',
    'esac',
    'echo "ssm-automount: Unbekannter Befehl: »$cmd«" >&2',
    'exit 2',
    ''
  ].join('\n');

  // ── ssm-automount-trigger (#15) ───────────────────────────────────────────
  // Ersetzt den Zugriff auf den Baumpfad: steht dort autofs und noch kein fuse.sshfs, hängt er mit der Quelle
  // <alias>:<pfad>/ ein (Alias »fehler« bleibt unerreichbar) und legt eine Beispieldatei ab.
  const ssm_automount_trigger = [
    '#!/usr/bin/env bash',
    `PROC=${q(procFile)}`,
    `ROOT=${q(automountRoot ?? '')}`,
    'tree="${1%/}"',
    'name="${tree##*/}"',
    'awk -v mp="$tree" \'$2 == mp && $3 == "autofs" { f = 1 } END { exit !f }\' "$PROC" || exit 0',
    'awk -v mp="$tree" \'$2 == mp && $3 == "fuse.sshfs" { f = 1 } END { exit f ? 0 : 1 }\' "$PROC" && exit 0',
    '{ IFS= read -r alias; IFS= read -r rpath; } < "$ROOT/.arm/$name" || exit 1',
    'if [ "$alias" = "fehler" ]; then',
    '  echo "ls: cannot access \'$tree\': Input/output error" >&2',
    '  exit 2',
    'fi',
    '# Die echte Quelle endet auf /, auch bei Pfad /',
    'printf \'%s:%s/ %s fuse.sshfs rw,nosuid,nodev,relatime,user_id=0,group_id=0,allow_other 0 0\\n\' "$alias" "${rpath%/}" "$tree" >> "$PROC"',
    'touch "$tree/beispiel.txt"',
    'exit 0',
    ''
  ].join('\n');

  // ── smbclient ──────────────────────────────────────────────────────────────
  // Simuliert »smbclient -L <host> -g«: ohne -N Passwort-Prompt auf stdout,
  // Passwort von stdin lesen. nas.test verlangt »geheim«, gast.test erlaubt
  // -U guest -N ohne Passwort.
  const smbclient = [
    '#!/usr/bin/env bash',
    'host=""',
    'user="guest"',
    'no_pass=0',
    '# Argumente durchgehen: -L host, -U user, -W domain, -N',
    'prev=""',
    'for a in "$@"; do',
    '  case "$prev" in',
    '    -L) host="$a" ;;',
    '    -U) user="$a" ;;',
    '    -W) ;;',
    '  esac',
    '  case "$a" in',
    '    -N) no_pass=1 ;;',
    '  esac',
    '  prev="$a"',
    'done',
    '# Ohne -N: Passwort-Prompt auf stdout, dann von stdin lesen',
    'if [ "$no_pass" = 0 ]; then',
    "  printf 'Password for [WORKGROUP\\\\%s]:' \"$user\"",
    '  IFS= read -r pw',
    'else',
    '  pw=""',
    'fi',
    '# Zugriff prüfen',
    'ok=0',
    'case "$host" in',
    '  nas.test)',
    `    [ "$pw" = ${q(FIXTURE_PASSWORD)} ] && ok=1`,
    '    ;;',
    '  gast.test)',
    '    [ "$no_pass" = 1 ] && [ "$user" = "guest" ] && ok=1',
    '    ;;',
    'esac',
    'if [ "$ok" = 1 ]; then',
    "  printf 'Disk|Filme|\\nDisk|Meine Fotos|\\nDisk|Musik|\\nDisk|admin$|\\nIPC|IPC$|\\n'",
    '  exit 0',
    'fi',
    'echo "session setup failed: NT_STATUS_LOGON_FAILURE"',
    'exit 1',
    ''
  ].join('\n');

  // ── secret-tool ────────────────────────────────────────────────────────────
  // Simuliert store/lookup/clear auf Dateien <keyringDir>/<kind>-<host>.
  // Die Attribute werden nach store/lookup/clear aus den Argument-Paaren gelesen.
  // store: schreibt stdin als Datei (kein Zeilenumbruch hinzugefügt).
  // lookup: gibt Dateiinhalt ohne Zeilenumbruch aus, Exit 1 wenn fehlend.
  // clear: löscht die Datei.
  const secret_tool = [
    '#!/usr/bin/env bash',
    `KEYRING=${q(keyringDir)}`,
    'sub="$1"',
    'shift',
    '# Attribut-Paare durchsuchen: kind und host finden',
    'kind=""',
    'host=""',
    'key=""',
    'for a in "$@"; do',
    '  # --label=… und andere Optionen überspringen',
    '  case "$a" in --*) key=""; continue ;; esac',
    '  if [ "$key" = "kind" ]; then kind="$a"; key=""; continue; fi',
    '  if [ "$key" = "host" ]; then host="$a"; key=""; continue; fi',
    '  key="$a"',
    'done',
    'file="$KEYRING/${kind}-${host}"',
    'case "$sub" in',
    '  store)',
    '    cat > "$file"',
    '    ;;',
    '  lookup)',
    '    [ -f "$file" ] || exit 1',
    '    cat "$file"',
    '    ;;',
    '  clear)',
    '    rm -f "$file"',
    '    ;;',
    '  *)',
    '    echo "secret-tool: unbekannter Befehl: $sub" >&2',
    '    exit 1',
    '    ;;',
    'esac',
    'exit 0',
    ''
  ].join('\n');

  // ── Starter (wezterm, code, xdg-open, systemctl, notify-send) ──
  const starter = (name) => [
    '#!/usr/bin/env bash',
    launchLog ? `LOG=${q(launchLog)}` : 'LOG=""',
    'if [ -n "$LOG" ]; then',
    `  { echo "CALL ${name}"; for a in "$@"; do printf 'ARG %s\\n' "$a"; done; } >> "$LOG"`,
    'fi',
    'exit 0',
    ''
  ].join('\n');

  const scripts = [
    ['sshfs', sshfs],
    ['fusermount3', fusermount3],
    ['ssh', ssh],
    ['sudo', sudo],
    ['ssm-cifs', ssm_cifs],
    ['smbclient', smbclient],
    ['secret-tool', secret_tool]
  ];
  if (automountRoot) scripts.push(['ssm-automount', ssm_automount], ['ssm-automount-trigger', ssm_automount_trigger]);
  for (const name of ['wezterm', 'code', 'xdg-open', 'systemctl', 'notify-send']) scripts.push([name, starter(name)]);

  for (const [name, text] of scripts) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, text, { mode: 0o755 });
    fs.chmodSync(file, 0o755);
  }
}
