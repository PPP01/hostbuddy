// Reine Logik der GNOME-Erweiterung, ohne gi://-Importe: lädt unter GJS und unter node --test.

export const PROTOCOL = 1;

const KEY_RE = /^[0-9a-f]{64}$/;

/** Endpunktdatei des Servers; null bei Fehler, { protocolMismatch: true } bei anderer Protokollversion. */
export function parseEndpoint(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const { protocol, pid, port, startedAt, key } = data;
  if (!Number.isInteger(protocol) || !Number.isInteger(pid) || pid <= 0) return null;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  if (typeof startedAt !== 'number' || typeof key !== 'string' || !KEY_RE.test(key)) return null;
  if (protocol !== PROTOCOL) return { protocolMismatch: true };
  return { protocol, pid, port, startedAt, key };
}

const splitCmdline = (cmdline) => String(cmdline).split('\0').filter(Boolean);

/** Läuft in diesem Prozess (NUL-getrennte /proc/<pid>/cmdline) genau unser Server-Skript? */
export function isServerCmdline(cmdline, serverEntry) {
  return splitCmdline(cmdline).slice(1).includes(serverEntry);
}

/** Ist das ein Browser-Hauptprozess (kein --type=) mit dem ssh-mounter-Profil? */
export function isProfileCmdline(cmdline, profileDir) {
  const args = splitCmdline(cmdline);
  return args.includes(`--user-data-dir=${profileDir}`) && !args.some((a) => a.startsWith('--type='));
}

/** Zeitlimit (s) für das Menümodell; Aktionen dürfen länger dauern (sshfs bis 15 s, SMB bis 25 s im Server). */
export const MENU_TIMEOUT_S = 10;
export const ACTION_TIMEOUT_S = 40;

const DELAYS = [2, 5, 10];

/** Wartezeit in Sekunden vor dem nächsten Verbindungsversuch. */
export function reconnectDelay(attempt) {
  return DELAYS[attempt] ?? 30;
}

/** Menüabschnitte aus dem Modell von GET /api/tray; leere Abschnitte entfallen samt Überschrift. */
export function menuSections(model) {
  const out = [];
  if (model.mounted?.length) {
    out.push({ kind: 'header', text: 'Eingehängt' });
    for (const row of model.mounted) out.push({ kind: 'row', row });
  }
  if (model.pinned?.length) {
    out.push({ kind: 'header', text: 'Pinned' });
    for (const row of model.pinned) out.push({ kind: 'row', row });
  }
  const groups = (model.groups ?? []).filter((g) => g.rows?.length);
  if (groups.length) {
    out.push({ kind: 'header', text: 'Alle Server' });
    for (const g of groups) out.push({ kind: 'group', name: g.name || 'Ohne Gruppe', rows: g.rows });
  }
  return out;
}

export const ACTION_UI = Object.freeze({
  terminal: { icon: 'utilities-terminal-symbolic', label: 'Terminal' },
  remote: { icon: 'network-server-symbolic', label: 'Remote' },
  code: { icon: 'text-editor-symbolic', label: 'Code' },
  files: { icon: 'folder-symbolic', label: 'Dateien' },
  mount: { icon: 'media-playback-start-symbolic', label: 'Einhängen' },
  unmount: { icon: 'media-eject-symbolic', label: 'Aushängen' },
  window: { icon: 'window-new-symbolic', label: 'Öffnen' }
});

export const STATUS_DOT = Object.freeze({ mounted: '●', partial: '◐', none: '○' });

/** Rückmeldung zu einer API-Antwort: nichts, Hinweis, Fehler oder Anmeldung nötig. */
export function responseFeedback(status, data) {
  if (status >= 200 && status < 300) return data?.note ? { kind: 'note', text: data.note } : { kind: 'none' };
  if (status === 401 && (data?.code === 'AUTH_REQUIRED' || data?.code === 'AUTH_FAILED')) {
    return { kind: 'auth', text: data.error ?? 'Anmeldung erforderlich.' };
  }
  return { kind: 'error', text: data?.error ?? 'Unbekannter Fehler.' };
}
