// SMB-Freigaben über gvfs (`gio`): Namensprüfung und Pfad-Helfer.
// Host-, Freigaben- und Zugangsdatennamen gelangen in eine Mount-URL und in
// stdin-Zeilen von gio – deshalb werden sie streng geprüft.

// Steuerzeichen (\x00-\x1f, \x7f)
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/;

/** Hostname oder IPv4: 1–253 Zeichen, nur [A-Za-z0-9.-], kein führendes/endendes `.` oder `-`, kein `..`. */
export function isValidHost(host) {
  if (typeof host !== 'string') return false;
  if (host.length < 1 || host.length > 253) return false;
  if (!/^[A-Za-z0-9.-]+$/.test(host)) return false;
  if (/^[.-]|[.-]$/.test(host)) return false;
  return !host.includes('..');
}

/** Freigabename: nicht leer, höchstens 80 Zeichen, keine Steuerzeichen, kein `/` oder `\`, kein führendes `-`. */
export function isValidShare(name) {
  if (typeof name !== 'string') return false;
  if (name.length < 1 || name.length > 80) return false;
  if (CONTROL.test(name) || /[/\\]/.test(name)) return false;
  return !name.startsWith('-');
}

/** Benutzer oder Domain: höchstens 64 Zeichen, keine Steuerzeichen, kein `/ \ ; @`; leer erlaubt. */
export function isValidCredField(value) {
  if (typeof value !== 'string') return false;
  if (value.length > 64) return false;
  return !CONTROL.test(value) && !/[/\\;@]/.test(value);
}

/** Passwort: 1–256 Zeichen, keine Steuerzeichen (insbesondere kein Zeilenumbruch, da stdin zeilenweise gelesen wird). */
export function isValidPassword(value) {
  if (typeof value !== 'string') return false;
  if (value.length < 1 || value.length > 256) return false;
  return !CONTROL.test(value);
}

/** Baut `smb://[benutzer@]host[/freigabe]`; Benutzer und Freigabe werden URL-kodiert. */
export function buildMountUrl({ host, share, user }) {
  const auth = user ? `${encodeURIComponent(user)}@` : '';
  const path = share === undefined ? '' : `/${encodeURIComponent(share)}`;
  return `smb://${auth}${host}${path}`;
}

/**
 * Liest Einträge des gvfs-Ordners (`smb-share:server=…,share=…[,user=…]`).
 * Weitere Schlüssel werden ignoriert; ungültige Prozent-Kodierung verwirft den Eintrag.
 */
export function parseGvfsNames(names) {
  const prefix = 'smb-share:';
  const result = [];
  for (const entry of names) {
    if (typeof entry !== 'string' || !entry.startsWith(prefix)) continue;
    const fields = {};
    for (const part of entry.slice(prefix.length).split(',')) {
      const i = part.indexOf('=');
      if (i > 0) fields[part.slice(0, i)] = part.slice(i + 1);
    }
    if (fields.server === undefined || fields.share === undefined) continue;
    try {
      const host = decodeURIComponent(fields.server);
      const share = decodeURIComponent(fields.share);
      if (host === '' || share === '') continue;
      result.push({ host, share, entry });
    } catch {
      // ungültige Prozent-Kodierung: Eintrag verwerfen
    }
  }
  return result;
}

/** Laufzeitordner von gvfs: `$XDG_RUNTIME_DIR/gvfs`, ersatzweise `/run/user/<uid>/gvfs`. */
export function gvfsDirFromEnv(env = process.env, uid = process.getuid?.()) {
  const base = env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
  return `${base}/gvfs`;
}
