import path from 'node:path';

// Einzige Quelle für den Namen der App. LEGACY_IDS nennt die früheren Namen, neuester zuerst; Ordner, Units und
// SSH-Datei übernimmt nur LEGACY_IDS[0] (server/legacy.js), der Schlüsselbund sucht unter allen (server/secrets.js).
export const APP_ID = 'hostbuddy';
export const APP_NAME = 'HostBuddy';
export const LEGACY_IDS = ['hostdock', 'ssh-mounter'];

export const configDir = (home, id = APP_ID) => path.join(home, '.config', id);
export const cacheDir = (home, id = APP_ID) => path.join(home, '.cache', id);
export const statePath = (home) => path.join(configDir(home), 'state.json');
/** Feste Startdatei des App-Fensters; ihr Pfad bestimmt die Fensterkennung (siehe windowClass in browser.js). */
export const startFilePath = (home) => path.join(cacheDir(home), 'start.html');
/** Eigene SSH-Datei der App; in ~/.ssh/config per Include eingebunden. */
export const hostFilePath = (home, id = APP_ID) => path.join(home, '.ssh', `${id}.config`);
/** Präfix der systemd-Benutzer-Units für dauerhafte Mounts. */
export const unitPrefix = (id = APP_ID) => `${id}-automount`;
