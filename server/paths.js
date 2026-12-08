import fs from 'node:fs';
import path from 'node:path';

/** Steuerzeichen (\x00-\x1f, \x7f); gemeinsam für Pfade, Namen und Zustandswerte. */
// eslint-disable-next-line no-control-regex
export const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

/**
 * Normalisiert einen absoluten Remote-Pfad oder liefert null bei ungültigen Pfaden.
 */
export function normalizeRemotePath(p) {
  if (typeof p !== 'string') return null;
  if (p === '') return '';
  if (CONTROL_CHARS_RE.test(p) || p.includes('\\')) return null;
  if (!p.startsWith('/')) return null;
  const parts = p.split('/');
  if (parts.includes('..')) return null;
  const normalized = path.posix.normalize(p);
  if (normalized.length > 1 && normalized.endsWith('/')) {
    return normalized.slice(0, -1);
  }
  return normalized;
}

/**
 * Liest den optionalen Ordnerpfad eines Mounts oder Favoriten. Ganz-Host heißt überall path === undefined:
 * fehlender Pfad und »/« ergeben { ok: true, path: undefined }, sonst der normalisierte Pfad eines Teilmounts.
 * Ungültige und leere Pfade ergeben { ok: false }.
 */
export function parseFolderPath(raw) {
  if (raw === undefined) return { ok: true, path: undefined };
  const normalized = normalizeRemotePath(raw);
  if (normalized === null || normalized === '') return { ok: false };
  return { ok: true, path: normalized === '/' ? undefined : normalized };
}

/** Ziel mit echtem Elternordner: so steht es in /proc/mounts und /etc/fstab, auch bei verlinktem Home. Nicht auflösbar → p. */
export function realParentPath(p, fsImpl = fs) {
  try {
    return path.join(fsImpl.realpathSync(path.dirname(p)), path.basename(p));
  } catch {
    return p;
  }
}
