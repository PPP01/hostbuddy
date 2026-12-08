import fs from 'node:fs';
import path from 'node:path';
import { CONTROL_CHARS_RE, realParentPath } from './paths.js';

// Eigene Mount-Ziele (#9): ein Pfad im Home, an dem ein Eintrag statt unter ~/mnt eingehängt (SSH) bzw. verlinkt
// (SMB) wird. Gespeichert wird die Form mit »~«, aufgelöst erst bei Verwendung.

/**
 * Löst ein gespeichertes oder eingegebenes Ziel zu einem absoluten, normalisierten Pfad auf.
 * Erlaubt sind »/…«, »~« und »~/…«; null bei allem anderen, bei Steuerzeichen, Backslash und »..«-Segmenten.
 */
export function expandTarget(raw, home) {
  if (typeof raw !== 'string' || raw === '') return null;
  if (CONTROL_CHARS_RE.test(raw) || raw.includes('\\')) return null;
  let abs;
  if (raw === '~') abs = home;
  else if (raw.startsWith('~/')) abs = `${home}/${raw.slice(2)}`;
  else if (raw.startsWith('/')) abs = raw;
  else return null;
  if (abs.split('/').includes('..')) return null;
  const normalized = path.posix.normalize(abs);
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
}

const isInside = (child, parent) => child.startsWith(`${parent}/`);

/**
 * Ordner mit Inhalt am Ziel? Darüber hängt die App nicht ein, weil der Mount den Inhalt verdecken würde; der Dialog
 * soll das schon beim Speichern sagen. Fehlende Pfade, Dateien und Links (etwa ein eigener Link) zählen nicht, ebenso
 * Mountpunkte (`mountpoints`: echte Pfade aus /proc/mounts): deren Inhalt gehört dem Mount, und ein Blick hinein
 * würde einen Automount auslösen.
 */
export function isFilledFolder(abs, mountpoints, fsImpl = fs) {
  if (mountpoints.has(abs) || mountpoints.has(realParentPath(abs, fsImpl))) return false;
  try {
    return fsImpl.lstatSync(abs).isDirectory() && fsImpl.readdirSync(abs).length > 0;
  } catch {
    return false;
  }
}

/**
 * Prüft ein eingegebenes Ziel: im Home, nicht das Home selbst, nicht in oder unter `base` (~/mnt).
 * Liefert den absoluten Pfad und die gespeicherte Form mit »~« oder eine Meldung.
 */
export function validateTarget(raw, { home, base }) {
  const checked = checkInHome(raw, home, {
    self: 'Das Home-Verzeichnis selbst ist kein Ziel.',
    outside: 'Das Ziel muss im Home-Verzeichnis liegen.'
  });
  if (!checked.ok) return checked;
  const baseDir = path.posix.normalize(base);
  if (checked.path === baseDir || isInside(checked.path, baseDir)) {
    return { ok: false, message: `Ziele im Basisverzeichnis (${tildePath(baseDir, home)}) sind nicht erlaubt.` };
  }
  return checked;
}

/** Prüft ein eingegebenes Basisverzeichnis (#8): im Home, nicht das Home selbst. Ergebnis wie validateTarget. */
export function validateBase(raw, { home }) {
  return checkInHome(raw, home, {
    self: 'Das Home-Verzeichnis selbst ist kein Basisverzeichnis.',
    outside: 'Das Basisverzeichnis muss im Home-Verzeichnis liegen.'
  });
}

// Gemeinsame Prüfung »im Home, nicht das Home selbst« mit den Meldungen des Aufrufers.
function checkInHome(raw, home, messages) {
  const abs = expandTarget(raw, home);
  if (abs === null) return { ok: false, message: 'Ungültiger Pfad.' };
  const homeDir = path.posix.normalize(home);
  if (abs === homeDir) return { ok: false, message: messages.self };
  if (!isInside(abs, homeDir)) return { ok: false, message: messages.outside };
  return { ok: true, path: abs, stored: `~/${abs.slice(homeDir.length + 1)}` };
}

/** Pfad im Home in der Form »~/…« (für Meldungen); andere Pfade unverändert. */
export function tildePath(abs, home) {
  const homeDir = path.posix.normalize(home);
  if (abs === homeDir) return '~';
  return isInside(abs, homeDir) ? `~/${abs.slice(homeDir.length + 1)}` : abs;
}

/** Beschriftung eines Eintrags: SSH »alias« bzw. »alias: /pfad«, SMB »host: /freigabe«. */
export function entryLabel(entry) {
  if (entry.kind === 'smb') return `${entry.host}: /${entry.share}`;
  return entry.path ? `${entry.alias}: ${entry.path}` : entry.alias;
}
