import fs from 'node:fs';
import path from 'node:path';
import { makeCodedError } from './errors.js';
import { CONTROL_CHARS_RE } from './paths.js';
import { procMountEntries } from './procmounts.js';

const MAX_DIRS = 500;
const collator = new Intl.Collator('de', { sensitivity: 'base' });
const isInside = (child, parent) => child === parent || child.startsWith(`${parent}/`);

/**
 * Unterordner von `rel` (Pfad relativ zum Home, '' = Home) für die Ordnerauswahl und die Tab-Ergänzung im
 * Ziel-Dialog. Nur Ordner, keine Symlinks; versteckte filtert die Oberfläche. Ein Mountpunkt wird nicht gelesen:
 * Ein Automount würde sonst einhängen, ein hängender SSHFS-Mount die Anfrage blockieren.
 * Ergebnis: { dirs: [{ name, mounted, blocked }], truncated } plus `mounted` bzw. `missing` (true) ohne Liste.
 * blocked: Basisverzeichnis `base` (absolut) oder darin – dort sind keine Ziele erlaubt.
 */
export async function listLocalDirs(rel, { home, base, procMountsText = '', limit = MAX_DIRS }) {
  if (typeof rel !== 'string' || CONTROL_CHARS_RE.test(rel) || rel.includes('\\') || rel.startsWith('/') || rel.startsWith('~')) {
    throw makeCodedError('INVALID', 'Ungültiger Pfad.');
  }
  if (rel.split('/').includes('..')) throw makeCodedError('INVALID', 'Ungültiger Pfad.');

  // /proc/mounts nennt echte Pfade; das Home kann ein Symlink sein.
  const realHome = await fs.promises.realpath(home).catch(() => home);
  const dir = path.join(realHome, rel);
  const mountpoints = new Set(procMountEntries(procMountsText).map((e) => e.mountpoint));
  if (mountpoints.has(dir)) return { dirs: [], truncated: false, mounted: true };

  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return { dirs: [], truncated: false, missing: true };
    if (err.code === 'EACCES') return { dirs: [], truncated: false, denied: true };
    throw err;
  }
  const baseAbs = path.join(realHome, path.relative(home, base));
  const names = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort(collator.compare);
  const dirs = names.slice(0, limit).map((name) => {
    const abs = path.join(dir, name);
    return { name, mounted: mountpoints.has(abs), blocked: isInside(abs, baseAbs) };
  });
  return { dirs, truncated: names.length > limit };
}
