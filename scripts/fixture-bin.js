import fs from 'node:fs';
import path from 'node:path';

// Einfach-Anführungszeichen für Bash, damit eingesetzte Pfade nie ausgewertet werden.
const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;

/**
 * Legt gefälschte sshfs/fusermount3 an, die statt eines echten Mounts nur
 * die Datei procFile (Ersatz für /proc/mounts) verändern, dazu ssh (Ordnerbrowser
 * lokal, ssh -G echt) sowie wezterm/code/xdg-open, die ihre Aufrufe in
 * launchLog protokollieren (ohne launchLog nichts). Mit gvfsDir entsteht zusätzlich
 * ein gefälschtes gio (SMB-Mount und -Liste; Passwort in der Fixture: »geheim«).
 */
export function createFakeBinaries(dir, { procFile, busyFile, launchLog, gvfsDir }) {
  fs.mkdirSync(dir, { recursive: true });

  const sshfs = [
    '#!/usr/bin/env bash',
    `PROC=${q(procFile)}`,
    'src="$1"',
    'mp="$2"',
    'alias="${src%%:*}"',
    'if [ "$alias" = "fehler" ]; then',
    '  echo "ssh: connect to host fehler port 22: Connection refused" >&2',
    '  exit 1',
    'fi',
    'printf \'%s %s fuse.sshfs rw 0 0\\n\' "$src" "$mp" >> "$PROC"',
    '[ -d "$mp" ] && mkdir -p "$mp/srv"',
    'exit 0',
    ''
  ].join('\n');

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

  // Gefälschtes gio: Anmeldung gültig mit Passwort »geheim« auf stdin oder mit der
  // Marker-Datei <gvfsDir>/../smb-saved (gespeicherte Zugangsdaten).
  const gio = gvfsDir ? [
    '#!/usr/bin/env bash',
    `GVFS=${q(gvfsDir)}`,
    'SAVED="$GVFS/../smb-saved"',
    'sub="$1"',
    'unmount=0',
    'upath=""',
    'if [ "$sub" = "mount" ] && [ "$2" = "-u" ]; then',
    '  unmount=1; url="$3"',
    '  case "$url" in /*) upath="$url"; url="" ;; esac',
    'else url="$2"; fi',
    'rest="${url#smb://}"',
    'auth="${rest%%/*}"',
    'case "$rest" in */*) share="${rest#*/}" ;; *) share="" ;; esac',
    'hasuser=0',
    'case "$auth" in *@*) hasuser=1; host="${auth#*@}" ;; *) host="$auth" ;; esac',
    'share="${share%/}"',
    'case "$share" in */*|..) echo "gio: ungültiger Ort" >&2; exit 1 ;; esac',
    'name="smb-share:server=$host,share=${share,,}"',
    'name="${name// /%20}"',
    'dir="$GVFS/$name"',
    'login() {',
    '  [ -e "$SAVED" ] && return 0',
    '  echo "Anmeldung erforderlich"',
    '  [ "$hasuser" = 0 ] && printf "User [fixture]: "',
    '  printf "Domain [WORKGROUP]: "',
    '  printf "Password: "',
    '  user=""; dom=""; pw=""',
    '  [ "$hasuser" = 0 ] && IFS= read -r user',
    '  IFS= read -r dom',
    '  IFS= read -r pw',
    '  [ "$pw" = "geheim" ] || exit 2',
    '  : > "$SAVED"',
    '}',
    'if [ "$sub" = "list" ]; then',
    '  if [ ! -e "$SAVED" ]; then',
    '    echo "gio: smb://$host/: Der angegebene Ort ist nicht eingehängt" >&2',
    '    exit 2',
    '  fi',
    '  printf "%s\\n" "Filme" "Meine Fotos" "Musik" \'admin$\'',
    '  exit 0',
    'fi',
    'if [ "$sub" != "mount" ]; then',
    '  echo "gio: Unbekannter Befehl" >&2',
    '  exit 1',
    'fi',
    'if [ "$unmount" = 1 ]; then',
    '  if [ -n "$upath" ]; then',
    '    case "$upath" in *..*) echo "gio: ungültiger Ort" >&2; exit 1 ;; esac',
    '    case "$upath" in "$GVFS"/smb-share:*) dir="$upath"; url="$upath" ;; *) echo "gio: $upath: ungültiger Ort" >&2; exit 1 ;; esac',
    '  fi',
    '  if [ ! -d "$dir" ]; then',
    '    echo "gio: $url: Der angegebene Ort ist nicht eingehängt" >&2',
    '    exit 2',
    '  fi',
    '  rm -rf "$dir"',
    '  exit 0',
    'fi',
    'if [ -z "$share" ]; then',
    '  login',
    '  exit 0',
    'fi',
    'if [ -d "$dir" ]; then',
    '  echo "gio: $url: Ort ist bereits eingehängt" >&2',
    '  exit 2',
    'fi',
    'login',
    'mkdir -p "$dir"',
    'exit 0',
    ''
  ].join('\n') : null;

  const starter = (name) => [
    '#!/usr/bin/env bash',
    launchLog ? `LOG=${q(launchLog)}` : 'LOG=""',
    'if [ -n "$LOG" ]; then',
    `  { echo "CALL ${name}"; for a in "$@"; do printf 'ARG %s\\n' "$a"; done; } >> "$LOG"`,
    'fi',
    'exit 0',
    ''
  ].join('\n');

  const scripts = [['sshfs', sshfs], ['fusermount3', fusermount3], ['ssh', ssh]];
  if (gio) scripts.push(['gio', gio]);
  for (const name of ['wezterm', 'code', 'xdg-open']) scripts.push([name, starter(name)]);

  for (const [name, text] of scripts) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, text, { mode: 0o755 });
    fs.chmodSync(file, 0o755);
  }
}
