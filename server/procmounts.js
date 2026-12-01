import fs from 'node:fs';

export function decodeOctalEscapes(str) {
  return str.replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
}

/**
 * Parst /proc/mounts-Text in dekodierte Einträge.
 * Jede nicht-leere Zeile mit mindestens drei Feldern ergibt { source, mountpoint, fstype, options } (options ggf. '').
 */
export function procMountEntries(text) {
  const entries = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const fields = line.split(/\s+/);
    if (fields.length < 3) continue;
    entries.push({
      source: decodeOctalEscapes(fields[0]),
      mountpoint: decodeOctalEscapes(fields[1]),
      fstype: fields[2],
      options: fields[3] ?? ''
    });
  }
  return entries;
}

/** Standard-Reader der Backends: der echte Mount-Zustand des Systems. */
export function readSystemProcMounts() {
  return fs.readFileSync('/proc/mounts', 'utf8');
}

/** Reader für SSM_PROC_MOUNTS (Testdatei statt /proc/mounts) oder undefined, wenn die Variable fehlt. */
export function procMountsReader(env = process.env) {
  const file = env.SSM_PROC_MOUNTS;
  if (!file) return undefined;
  return () => fs.readFileSync(file, 'utf8');
}
