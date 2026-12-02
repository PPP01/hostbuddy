import path from 'node:path';

// Einzige Quelle für den Namen der App. LEGACY_ID nutzt nur die Übernahme aus ssh-mounter (server/legacy.js,
// server/secrets.js).
export const APP_ID = 'hostdock';
export const APP_NAME = 'HostDock';
export const LEGACY_ID = 'ssh-mounter';

export const configDir = (home, id = APP_ID) => path.join(home, '.config', id);
export const cacheDir = (home, id = APP_ID) => path.join(home, '.cache', id);
export const statePath = (home) => path.join(configDir(home), 'state.json');
/** Feste Startdatei des App-Fensters; ihr Pfad bestimmt die Fensterkennung (siehe windowClass in browser.js). */
export const startFilePath = (home) => path.join(cacheDir(home), 'start.html');
/** Präfix der systemd-Benutzer-Units für dauerhafte Mounts. */
export const unitPrefix = (id = APP_ID) => `${id}-automount`;
