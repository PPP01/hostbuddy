// Gemerkte Einstellungen im localStorage des Fensters. Geschrieben wird nur unter dem neuen Namen; gelesen
// wird bis zum ersten Schreiben auch der Wert aus hostdock (früherer Name, gleiches Browserprofil).
const PREFIX = 'hostbuddy.';
const LEGACY_PREFIX = 'hostdock.';

/** Wert unter dem neuen Schlüssel, sonst unter dem alten; null, wenn keiner da ist. Wirft wie storage. */
export function readSetting(storage, name) {
  return storage.getItem(PREFIX + name) ?? storage.getItem(LEGACY_PREFIX + name);
}

/** Speichert unter dem neuen Schlüssel (null entfernt ihn) und vergisst den alten. Wirft wie storage. */
export function writeSetting(storage, name, value) {
  if (value === null) storage.removeItem(PREFIX + name);
  else storage.setItem(PREFIX + name, value);
  storage.removeItem(LEGACY_PREFIX + name);
}
