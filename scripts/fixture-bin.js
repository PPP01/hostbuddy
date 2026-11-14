import fs from 'node:fs';
import path from 'node:path';

// Einfach-Anführungszeichen für Bash, damit eingesetzte Pfade nie ausgewertet werden.
const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;

/**
 * Legt gefälschte sshfs/fusermount3 an, die statt eines echten Mounts nur
 * die Datei procFile (Ersatz für /proc/mounts) verändern.
 */
export function createFakeBinaries(dir, { procFile, busyFile }) {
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

  for (const [name, text] of [['sshfs', sshfs], ['fusermount3', fusermount3]]) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, text, { mode: 0o755 });
    fs.chmodSync(file, 0o755);
  }
}
