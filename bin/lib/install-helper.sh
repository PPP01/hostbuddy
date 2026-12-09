# Gemeinsamer Ablauf von bin/install-automount und bin/install-cifs (#26).
# Wird eingebunden, nicht ausgeführt. Der Aufrufer setzt vorher:
#   NAME      – automount oder cifs; ergibt Helfer ssm-$NAME, Vorlage
#               system/ssm-$NAME.sudoers.in und Testnaht SSM_<NAME>_TEST_DIR
#   PACKAGES  – Liste »Programm:Paket« der benötigten Programme
# Läuft als Root aus dem Checkout: Pfade nur über den eigenen Ort bilden,
# nie über PATH oder das aktuelle Verzeichnis.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TEMPLATE="$SCRIPT_DIR/system/ssm-$NAME.sudoers.in"
HELPER_SRC="$SCRIPT_DIR/system/ssm-$NAME"

# -- Testnaht: nur wenn nicht Root und SSM_<NAME>_TEST_DIR gesetzt --
test_var="SSM_${NAME^^}_TEST_DIR"
TEST_DIR="${!test_var:-}"
if [[ $EUID -ne 0 ]] && [[ -n "$TEST_DIR" ]]; then
  SBIN_DIR="$TEST_DIR/sbin"
  SUDOERS_DIR="$TEST_DIR/sudoers.d"
  SUDOERS_FILE="$TEST_DIR/sudoers"
  BIN_SEARCH="$TEST_DIR/bin"
  TEST_MODE=1
else
  SBIN_DIR="/usr/local/sbin"
  SUDOERS_DIR="/etc/sudoers.d"
  SUDOERS_FILE="/etc/sudoers"
  BIN_SEARCH=""
  TEST_MODE=0
fi

HELPER_DST="$SBIN_DIR/ssm-$NAME"

die() { echo "install-$NAME: $1" >&2; exit "${2:-1}"; }

# -- Hilfe --
usage() {
  echo "Aufruf: sudo bin/install-$NAME        – installiert Helfer und Regel"
  echo "        bin/install-$NAME --check      – prüft nur Pakete und Installation"
  exit 0
}

# -- Paketprüfung --
check_packages() {
  local missing=0
  for pair in "${PACKAGES[@]}"; do
    local cmd="${pair%%:*}"
    local pkg="${pair#*:}"
    local found=0

    if [[ $TEST_MODE -eq 1 ]]; then
      # Im Testmodus nur in $BIN_SEARCH suchen
      [[ -x "$BIN_SEARCH/$cmd" ]] && found=1
    else
      command -v "$cmd" >/dev/null 2>&1 && found=1
    fi

    if [[ $found -eq 0 ]]; then
      echo "Fehlt: $cmd – Paket $pkg installieren"
      missing=1
    fi
  done

  return $missing
}

# -- Argument prüfen --
case "${1:-}" in
  --check)
    rc=0
    check_packages || rc=1

    if [[ -x "$HELPER_DST" ]]; then
      echo "Helfer installiert: $HELPER_DST"
    else
      echo "Helfer nicht installiert: $HELPER_DST"
    fi

    # sudoers-Datei prüfen – Fallback auf id -un, wenn SUDO_USER fehlt
    check_user="${SUDO_USER:-$(id -un)}"
    local_sudoers="$SUDOERS_DIR/ssm-$NAME-$check_user"
    if [[ -f "$local_sudoers" ]]; then
      echo "sudoers-Datei vorhanden: $local_sudoers"
    else
      echo "sudoers-Datei fehlt: $local_sudoers"
    fi

    exit $rc
    ;;
  --help|-h)
    usage
    ;;
  "")
    # Installation – weiter unten
    ;;
  *)
    die "Unbekanntes Argument: »$1«" 2
    ;;
esac

# -- Ab hier: Installation – Root erforderlich (nicht im Testmodus) --
if [[ $TEST_MODE -eq 0 ]] && [[ $EUID -ne 0 ]]; then
  die "Root-Rechte erforderlich – mit sudo aufrufen"
fi

# -- SUDO_USER prüfen --
user="${SUDO_USER:-}"
if [[ -z "$user" ]]; then
  die "SUDO_USER nicht gesetzt"
fi
if [[ "$user" == "root" ]]; then
  die "SUDO_USER darf nicht root sein"
fi
if [[ ! "$user" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; then
  die "Ungültiger SUDO_USER: »$user«"
fi

# -- Pakete prüfen --
if ! check_packages; then
  die "Fehlende Pakete – Installation abgebrochen"
fi

# -- Logging-Warnung --
# Eingeschaltetes log_input/log_stdin: nicht in Kommentaren und nicht
# negiert (!log_input schaltet aus, so steht es in den eigenen Regeln).
# Ein einzelnes grep statt einer Pipe: Mit pipefail könnte grep -q per
# SIGPIPE einen Treffer als Fehler melden.
LOGGING_RE='^([^#]*[^!#_[:alnum:]])?(log_input|log_stdin)([^_[:alnum:]]|$)'

warn_logging() {
  # Hauptdatei prüfen
  if [[ -f "$SUDOERS_FILE" ]]; then
    if grep -qE "$LOGGING_RE" "$SUDOERS_FILE" 2>/dev/null; then
      echo "Warnung: $SUDOERS_FILE enthält log_input/log_stdin – stdin wird protokolliert"
    fi
  fi
  # sudoers.d/* prüfen
  if [[ -d "$SUDOERS_DIR" ]]; then
    for f in "$SUDOERS_DIR"/*; do
      [[ -f "$f" ]] || continue
      if grep -qE "$LOGGING_RE" "$f" 2>/dev/null; then
        echo "Warnung: $f enthält log_input/log_stdin – stdin wird protokolliert"
      fi
    done
  fi
  return 0
}

warn_logging

# -- Aufräumen bei Abbruch: temporäre Dateien entfernen --
tmp_helper=""
tmp_sudoers=""
trap 'rm -f -- "${tmp_helper:-}" "${tmp_sudoers:-}"' EXIT

# -- Helfer installieren (atomar: temporäre Datei + mv) --
tmp_helper="$(mktemp "$SBIN_DIR/ssm-$NAME.XXXXXX")"
cp "$HELPER_SRC" "$tmp_helper"
chmod 0755 "$tmp_helper"
if [[ $TEST_MODE -eq 0 ]]; then
  chown root:root "$tmp_helper"
fi
mv "$tmp_helper" "$HELPER_DST"
tmp_helper=""
echo "Helfer installiert: $HELPER_DST"

# -- sudoers-Datei schreiben (nach visudo-Prüfung) --
sudoers_target="$SUDOERS_DIR/ssm-$NAME-$user"
tmp_sudoers="$(mktemp "$SUDOERS_DIR/ssm-$NAME-$user.XXXXXX")"

# Vorlage mit ersetztem __USER__ in die temporäre Datei schreiben
sed "s/__USER__/$user/g" "$TEMPLATE" > "$tmp_sudoers"
chmod 0440 "$tmp_sudoers"

# visudo prüft die temporäre Datei – stderr durchreichen, damit der
# Nutzer den Grund der Ablehnung sieht
if ! visudo -cf "$tmp_sudoers" >/dev/null; then
  die "visudo hat die sudoers-Datei abgelehnt"
fi

mv "$tmp_sudoers" "$sudoers_target"
tmp_sudoers=""
echo "sudoers-Datei installiert: $sudoers_target"

# -- Probelauf (nicht im Testmodus) --
if [[ $TEST_MODE -eq 0 ]]; then
  echo "Probelauf: stdin-Durchreichung durch sudo prüfen …"
  probe_out=$(printf 'a\nb\nc\n' | setsid sudo -n -u "$user" sudo -n "$HELPER_DST" --probe 2>&1) || true
  if [[ "$probe_out" == *"probe ok"* ]]; then
    echo "Probelauf erfolgreich: $probe_out"
  else
    echo "Probelauf fehlgeschlagen: $probe_out" >&2
    die "stdin-Durchreichung durch sudo funktioniert nicht"
  fi
fi

echo "Installation abgeschlossen."
