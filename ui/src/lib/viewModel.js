// Reine Ansichtslogik ohne Svelte und Runes (lädt auch unter node --test).

import { KIND, SMB_SERVER_PREFIX, aliasKey, endpointLabel, isFavoritePath, kindOf, mountTarget, smbServerAlias, targetLabel } from './mountTarget.js';

export { aliasKey, endpointLabel, isFavoritePath };

const TRAY_STANDARD = ['mounted', 'pinned', 'all'].map((id) => ({ kind: 'section', id, visible: true }));

export const DEFAULT_SETTINGS = { theme: 'system', codeOpen: 'replace', recentLimit: 10, tray: TRAY_STANDARD };

export const RECENT_LIMITS = [5, 10, 15, 20];

export const CODE_MODES = [
  { value: 'replace', label: 'Im HostBuddy-Fenster ersetzen' },
  { value: 'add', label: 'Zusätzlich ins HostBuddy-Fenster' },
  { value: 'new', label: 'Neues Fenster' }
];

export const ACTIONS = {
  code: { icon: 'code', label: 'Code', title: 'In VS Code öffnen' },
  files: { icon: 'files', label: 'Dateien', title: 'Im Dateimanager öffnen' },
  remote: { icon: 'remote', label: 'Remote', title: 'Per Remote-SSH öffnen' },
  terminal: { icon: 'terminal', label: 'Terminal', title: 'Terminal öffnen' },
  unmount: { icon: 'unmount', label: 'Aushängen', title: 'Aushängen' },
  mount: { icon: 'mount', label: 'Einhängen', title: 'Einhängen' },
  password: { icon: 'password', label: 'Passwort …', title: 'Passwort verwalten' }
};

export function sameAlias(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  return aliasKey(a) === aliasKey(b);
}

// Ein fehlgeschlagenes Aushängen gilt nur, solange sein Mount (der Host oder der Ordner `failedPath`) noch besteht.
export function failureApplies(host, st) {
  if (st.failedAction === '') return true;
  if (st.failedPath) return (host.mounts ?? []).some((m) => m.path === st.failedPath);
  return Boolean(host.mounted);
}

// Eine Teilmount-Zeile zeigt nur den Fehler ihres eigenen Ordners, nicht den des Hosts oder eines anderen Ordners.
export function folderErrorApplies(path, st) {
  return st.error !== '' && st.failedPath === path;
}

export function orderedCodeModes(defaultMode) {
  const first = CODE_MODES.find((m) => m.value === defaultMode);
  return first ? [first, ...CODE_MODES.filter((m) => m !== first)] : [...CODE_MODES];
}

// Stufen des Merkens: 0 nicht gemerkt, 1 gepinnt (zugleich Favorit), 2 Favorit ohne Pin.
export const MARK_LEVELS = [
  { level: 0, label: 'Nicht gemerkt', icon: 'unmark' },
  { level: 2, label: 'Favorit', hint: 'Im Server-Panel unter »Favoriten«', icon: 'favorite' },
  { level: 1, label: 'Pinned', hint: 'Favorit und zusätzlich links im Reiter »Pinned«', icon: 'pinned' }
];

// Merk-Zustand eines Ziels: `levels` (Favorit und Pin, drei Stufen), `toggle` (nur Pin) oder null (nichts zu merken).
export function markState(target) {
  const mode = target.canFavorite ? 'levels' : target.canPin ? 'toggle' : null;
  const level = target.pinned ? 1 : target.favorite ? 2 : 0;
  return { mode, level };
}

// Merken eines Ziels als [Aktion, Optionen] für die Stufe `level`; null, wenn die Stufe im Modus nicht erlaubt ist.
export function markAction(target, level) {
  const { mode } = markState(target);
  if (mode === null) return null;
  if (mode === 'toggle' && level !== 0 && level !== 1) return null;
  if (!MARK_LEVELS.some((l) => l.level === level)) return null;
  return ['favorite', { level }];
}

// Anker eines Ziels als [Aktion, Optionen]; ohne Anker null.
export function persistAction(target) {
  return target.canPersist ? ['persist', { persistent: !target.persistent, mounted: target.mounted }] : null;
}

// Felder des Dialogs »Ziel ändern«, unter denen ein Fehler stehen kann; andere Fehler stehen unten.
const TARGET_DIALOG_FIELDS = new Set(['target', 'onAccess', 'idleMinutes']);

// Prüfung vor dem Absenden: { field, message } oder null. Der Server prüft dasselbe, meldet beides aber in einem Satz.
export function targetDialogCheck({ target, onAccess, idleMinutes }) {
  if (!onAccess) return null;
  if (target.trim() === '') return { field: 'target', message: 'Für »Bei Zugriff einhängen« ein Ziel angeben.' };
  const minutes = Number(idleMinutes);
  if (String(idleMinutes).trim() === '' || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    return { field: 'idleMinutes', message: 'Ganze Minuten von 1 bis 1440 angeben.' };
  }
  return null;
}

// Fehler beim Speichern als { field, message }: Feld aus der Antwort des Servers, sonst null (unten im Dialog).
export function fieldError(err, fields = TARGET_DIALOG_FIELDS, fallback = 'Ziel konnte nicht gespeichert werden.') {
  return {
    field: fields.has(err?.field) ? err.field : null,
    message: err?.message || fallback
  };
}

// Sperrgrund für »Bei Zugriff einhängen« im Ziel-Dialog (#15): fehlender Helfer vor gemerktem Passwort; sonst null.
export function onAccessBlock({ available, hasPassword }) {
  if (!available) return 'Dafür fehlt der Helfer: sudo bin/install-automount';
  if (hasPassword) return 'Nicht mit gemerktem Passwort: Beim Zugriff kann niemand nachfragen.';
  return null;
}

// Sind Stern und Anker eines Ziels gesperrt? `disabled` heißt: die SSH-Konfiguration wurde nicht vollständig
// gelesen (`!view.complete`). Dann lehnt der Server nur Zustandsänderungen an SSH-Zielen ab; Aktionsknöpfe
// (Ein-/Aushängen, Öffnen, Wiederholen) und alles an SMB-Zielen bleiben bedienbar.
export function configLocked(target, disabled) {
  return Boolean(disabled) && target.needsCompleteConfig === true;
}

// Ist »Ziel ändern« gesperrt? Bei unvollständiger Konfiguration (configLocked) und solange der Eintrag eingehängt
// ist – der Server lehnt das Ändern im eingehängten Zustand ab. Eine Bedingung für Zielzeile und Kontextmenü.
export function targetChangeBlocked(target, disabled) {
  return configLocked(target, disabled) || Boolean(target.mounted);
}

// Kontextmenü eines Ziels in Gruppen mit Trennern: Öffnen · Einhängen (Aktion, Login, Ziel) · Merken ·
// Verwaltung (Passwort, danach `extra`, z. B. »Aus Verlauf entfernen«). `run(key, opts?)` führt die Aktion für
// das Ziel aus; `disabled` wie bei configLocked sperrt Login, Ziel und Merken.
const OPEN_KEYS = ['code', 'files', 'remote', 'terminal'];

// Einträge »Ziel ändern …« und »Passwort …«, die Kontextmenü und »⋯« der Detailansicht teilen; false, wo es sie nicht gibt.
const targetItem = (target, run, disabled) =>
  canSetTarget(target) && {
    icon: 'folder',
    label: 'Ziel ändern …',
    ...(targetChangeBlocked(target, disabled) ? { disabled: true } : {}),
    onSelect: () => run('target')
  };
const passwordItem = (target, run) =>
  target.actions.includes('password') && { icon: ACTIONS.password.icon, label: 'Passwort …', onSelect: () => run('password') };
const lockOf = (target, disabled) => (configLocked(target, disabled) ? { disabled: true } : {});

export function targetMenuItems(target, run, { extra = [], disabled = false } = {}) {
  const lock = lockOf(target, disabled);
  const action = (key) => ({ icon: ACTIONS[key].icon, label: ACTIONS[key].label, onSelect: () => run(key) });
  const open = target.actions.filter((key) => OPEN_KEYS.includes(key)).map(action);

  const persist = persistAction(target);
  const mount = [
    ...target.actions.filter((key) => key === 'mount' || key === 'unmount').map(action),
    // Bei Zugriff schließt Login aus: wie im Mount-Balken ausgeblendet statt ausgegraut
    persist && !target.onAccess && { icon: 'login', label: 'Beim Login einhängen', checked: target.persistent, ...lock, onSelect: () => run(...persist) },
    targetItem(target, run, disabled)
  ];

  const { mode, level } = markState(target);
  let mark = [];
  if (mode === 'levels') {
    mark = [
      { type: 'label', label: 'Merken' },
      ...MARK_LEVELS.map((l) => ({
        ...(l.icon ? { icon: l.icon } : {}),
        label: l.label,
        checked: level === l.level,
        exclusive: true,
        ...lock,
        onSelect: () => run(...markAction(target, l.level))
      }))
    ];
  } else if (mode === 'toggle') {
    mark = [{ icon: 'pinned', label: 'Pinnen', checked: level === 1, ...lock, onSelect: () => run(...markAction(target, level === 1 ? 0 : 1)) }];
  }

  const manage = [passwordItem(target, run), ...extra];

  const groups = [open, mount, mark, manage].map((group) => group.filter(Boolean)).filter((group) => group.length > 0);
  return groups.flatMap((group, i) => (i === 0 ? group : [{ type: 'separator' }, ...group]));
}

// »⋯« im Kopf der Detailansicht: nur die Verwaltung (Passwort …, Ziel ändern …, danach `extra`) – Öffnen, Ein-/Aushängen,
// Login und Merken stehen dort als eigene Knöpfe. Einträge und Sperre wie im Kontextmenü.
export function targetManageItems(target, run, { extra = [], disabled = false } = {}) {
  return [passwordItem(target, run), targetItem(target, run, disabled), ...extra].filter(Boolean);
}

// Eigenes Mount-Ziel (#9): für SSH-Hosts, SSH-Ordner (nicht »/«, das ist der Host) und SMB-Freigaben.
export function canSetTarget(target) {
  if (target.configOnly) return false;
  if (target.kind === KIND.SSH_FOLDER) return target.path !== '/';
  return target.kind === KIND.SSH || target.kind === KIND.SMB_SHARE;
}

// Standard-Ort ohne eigenes Ziel, wie der Server ihn bildet (ohne -2-Zusätze bei belegten Namen); `base` ist das
// Basisverzeichnis in gespeicherter Form (#8).
export function defaultMountPath(target, base = '~/mnt') {
  if (target.kind === KIND.SMB_SHARE) {
    const { host, share } = entryFromAlias(target.alias);
    return `${base}/${host}-${share}`;
  }
  if (target.kind === KIND.SSH_FOLDER) return `${base}/${target.alias}.${target.path.replace(/^\//, '').replaceAll('/', '-')}`;
  return `${base}/${target.alias}`;
}

// Text eines Umzugsergebnisses beim Wechsel des Basisverzeichnisses (#8).
export function mountResultText(result) {
  switch (result.status) {
    case 'moved':
      return 'umgezogen';
    case 'busy':
      return `belegt – bleibt vorerst in ${result.from}`;
    case 'failed':
      return `Aushängen fehlgeschlagen: ${result.message}`;
    case 'remount_failed':
      return `Wiedereinhängen fehlgeschlagen: ${result.message}`;
    case 'skipped':
      return `übersprungen: ${result.message}`;
    case 'link_blocked':
      return 'Link im neuen Verzeichnis belegt – Freigabe bleibt über /run/ssm-cifs erreichbar';
    default:
      return result.message ?? result.status;
  }
}

// Eigenes Ziel eines Eintrags aus der Liste `targets` von GET /api/hosts, sonst null.
export function targetInfo(targets, entry) {
  const key = entryKey(entry);
  const found = (targets ?? []).find((t) => entryKey(t) === key);
  if (!found) return null;
  return {
    target: found.target,
    shared: found.shared === true,
    onAccess: found.onAccess ?? null,
    fstabUnit: found.fstabUnit ?? null,
    ...(found.invalid ? { invalid: true } : {})
  };
}

function mountedHosts(groups) {
  const seen = new Set();
  const result = [];
  for (const group of groups) {
    for (const host of group.hosts) {
      if (!host.mounted) continue;
      const key = aliasKey(host.alias);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(host);
    }
  }
  return result.sort((a, b) => a.alias.localeCompare(b.alias, 'de'));
}

// configOnly: gekennzeichnete Hosts (view.configOnly) stehen nicht in den Gruppen; wer sie finden will, reicht sie mit.
export function findHostInGroups(groups, alias, configOnly = []) {
  if (!alias) return undefined;
  for (const group of groups) {
    const host = group.hosts.find((h) => sameAlias(h.alias, alias));
    if (host) return host;
  }
  return configOnly.find((h) => sameAlias(h.alias, alias));
}

/**
 * Home-Verzeichnis, abgeleitet aus dem Pfad der eigenen Host-Datei (…/.ssh/hostbuddy.config) eines eigenen Hosts.
 * null, wenn kein eigener Host da ist oder der Pfad anders aussieht: dann zeigt tildePath alles unverändert.
 */
export function homeDir(groups) {
  const suffix = '/.ssh/hostbuddy.config';
  for (const group of groups) {
    for (const host of group.hosts) {
      if (host.managed && typeof host.sourceFile === 'string' && host.sourceFile.endsWith(suffix)) {
        return host.sourceFile.slice(0, -suffix.length) || null;
      }
    }
  }
  return null;
}

/** Kürzt einen Pfad unter dem Home-Verzeichnis zu ~/…; andere Pfade bleiben unverändert. */
export function tildePath(file, home) {
  if (!home) return file;
  if (file === home) return '~';
  return file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file;
}

/**
 * Eingabe im Ziel-Dialog als Pfad unter ~/ (ohne das ~/): das Feld meint immer das Home-Verzeichnis. Ein Pfad im
 * Home verliert dessen Anfang, »~/« und führende »/« bzw. »./« entfallen; so wird auch »/tmp/x« zu »tmp/x«.
 * Leer heißt Standard (auch für das Home selbst).
 */
export function homeRelative(raw, home) {
  let rest = String(raw ?? '').trim();
  if (home && (rest === home || rest.startsWith(`${home}/`))) rest = rest.slice(home.length);
  else if (rest === '~' || rest.startsWith('~/')) rest = rest.slice(1);
  return rest.replace(/^(\.?\/)+/, '').replace(/\/+$/, '');
}

export function resolveTheme(setting, prefersDark) {
  if (setting === 'light' || setting === 'dark') return setting;
  return prefersDark ? 'dark' : 'light';
}

// Stammt ein `contextmenu`-/`click`-Ereignis von der Tastatur (Menütaste, Umschalt+F10, Enter auf »⋯«)?
// Chromium liefert PointerEvents; tastaturerzeugte haben einen leeren `pointerType`.
export function isKeyboardTriggered(event) {
  if ('pointerType' in event) {
    if (event.pointerType === '') return true;
    if (event.type === 'contextmenu' && event.button !== 2) return true;
    return false;
  }
  if (event.clientX === 0 && event.clientY === 0) return true;
  return event.type === 'click' && event.detail === 0;
}

// Anordnung für Drag & Drop (svelte-dnd-action). IDs sind kollisionsfrei:
// benannte Gruppen »g:Name«, Server »h:Alias«, »Ohne Gruppe« immer UNGROUPED_ID.
export const GROUP_ZONE = 'group';
export const HOST_ZONE = 'host';
export const UNGROUPED_ID = 'ungrouped';
const PLACEHOLDER_ID = 'id:dnd-shadow-placeholder-0000'; // SHADOW_PLACEHOLDER_ITEM_ID der Bibliothek

function groupId(name) {
  return name === '' ? UNGROUPED_ID : `g:${name}`;
}

export function layoutFromGroups(groups, { includeUngrouped = false } = {}) {
  const toEntry = (group) => ({
    id: groupId(group.name),
    name: group.name,
    collapsed: Boolean(group.collapsed),
    hosts: group.hosts.map((host) => ({ id: `h:${host.alias}`, host }))
  });
  if (!includeUngrouped) return groups.map(toEntry);
  const named = groups.filter((g) => g.name !== '').map(toEntry);
  const ungrouped = groups.find((g) => g.name === '');
  return [...named, ungrouped ? toEntry(ungrouped) : { id: UNGROUPED_ID, name: '', collapsed: false, hosts: [] }];
}

function realGroups(layout) {
  return layout.filter((g) => g.id !== PLACEHOLDER_ID);
}

function realHosts(group) {
  return group.hosts.filter((h) => h.id !== PLACEHOLDER_ID);
}

export function layoutRequest(layout) {
  const seen = new Set();
  const groups = realGroups(layout).map((group) => ({
    name: group.id === UNGROUPED_ID ? '' : group.name,
    hosts: realHosts(group)
      .map((h) => h.id.slice(2))
      .filter((alias) => {
        if (seen.has(alias)) return false;
        seen.add(alias);
        return true;
      })
  }));
  return [...groups.filter((g) => g.name !== ''), ...groups.filter((g) => g.name === '')];
}

export function sameLayout(a, b) {
  const ga = realGroups(a);
  const gb = realGroups(b);
  if (ga.length !== gb.length) return false;
  return ga.every((group, i) => {
    const other = gb[i];
    if (group.id !== other.id) return false;
    const ha = realHosts(group);
    const hb = realHosts(other);
    return ha.length === hb.length && ha.every((h, j) => h.id === hb[j].id);
  });
}

export function needsLogin(err) {
  return err?.code === 'AUTH_REQUIRED' || err?.code === 'AUTH_FAILED';
}

/** Generischer AUTH_REQUIRED-Text, den der Server bei fehlenden Zugangsdaten sendet. */
export const GENERIC_AUTH_MESSAGE = 'Anmeldung erforderlich.';

/**
 * Fehlermeldung für den Anmeldedialog: leer bei generischem AUTH_REQUIRED,
 * sonst die Fehlermeldung.
 */
export function loginErrorText(err) {
  if (!err?.message || err.message === GENERIC_AUTH_MESSAGE) return '';
  return err.message;
}

/**
 * Verständliche Fehlerzeile für die Fehlerkarte: { title, hint, raw }. Erst der Code des Servers, dann Muster im
 * Rohtext; `raw` ist die einklappbare »Technische Meldung« und nur bei übersetzten Meldungen gesetzt.
 * Unbekanntes zeigt `fallbackTitle` mit dem Rohtext als sichtbarem Text – die Servermeldungen sind meist schon
 * deutsch und nennen die Abhilfe. Ohne `fallbackTitle` (globale Fehler) ist die Meldung selbst der Text.
 */
export function friendlyError({ text, code } = {}, { fallbackTitle = 'Aktion fehlgeschlagen' } = {}) {
  const raw = String(text ?? '');
  const known = (title, hint) => ({ title, hint, raw });
  if (code === 'BUSY') return known('Ordner ist noch belegt', 'Eine Datei darin ist noch geöffnet, z. B. in VS Code oder einem Terminal.');
  if (code === 'TIMEOUT') return known('Zeitüberschreitung', 'Der Server antwortet nicht rechtzeitig.');
  // Der Servertext nennt hier die Handlung (z. B. »per `ssh alias` verbinden«) und ist selbst der Hinweis.
  if (code === 'HOSTKEY_UNKNOWN' || code === 'HOSTKEY') return { title: 'Host-Schlüssel nicht bestätigt', hint: raw, raw: '' };
  if (code === 'UNREACHABLE') return known('Server nicht erreichbar', 'Ist er eingeschaltet und im Netz?');
  if (/Connection refused/i.test(raw)) return known('Server lehnt die Verbindung ab', 'Läuft der SSH-Dienst?');
  if (/timed out|No route to host|mount error\(113\)/i.test(raw)) {
    return known('Server nicht erreichbar', 'Ist er eingeschaltet und im Netz?');
  }
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(raw)) {
    return known('Host-Schlüssel hat sich geändert', 'Eintrag in ~/.ssh/known_hosts prüfen.');
  }
  // Nur die SSH-Anmeldung (»Permission denied (publickey,password)«) – ein lokales »Permission denied« am
  // Mountpunkt oder bei FUSE ist keine fehlgeschlagene Anmeldung.
  if (/Permission denied \(|authentication fail/i.test(raw)) return known('Anmeldung fehlgeschlagen', 'Benutzer und Passwort prüfen.');
  return { title: fallbackTitle, hint: raw, raw: '' };
}

// SMB-Freigaben als Pseudo-Hosts: Alias »host/share« (SSH-Aliase enthalten nie einen Schrägstrich).
export function smbAlias(host, share) {
  return `${host}/${share}`;
}

export function parseSmbAlias(alias) {
  if (typeof alias !== 'string') return null;
  const i = alias.indexOf('/');
  if (i <= 0 || i === alias.length - 1) return null;
  return { host: alias.slice(0, i), share: alias.slice(i + 1) };
}

// Pseudo-Host einer SMB-Freigabe; `share` sind die geladenen Daten (sonst Suche in server.shares).
export function smbShareHost(server, name, share) {
  const key = String(name).toLowerCase();
  const data = share ?? (server.shares ?? []).find((s) => s.name.toLowerCase() === key);
  return {
    kind: 'smb',
    alias: smbAlias(server.host, name),
    host: server.host,
    share: name,
    hostName: server.host,
    user: server.user || undefined,
    mounted: Boolean(data?.mounted),
    mountpoint: data?.mountpoint,
    linkPath: data?.linkPath,
    favorite: (server.favorites ?? []).some((f) => f.toLowerCase() === key),
    pinned: (server.pinnedShares ?? []).some((f) => f.toLowerCase() === key),
    persistent: (server.persistentShares ?? []).some((f) => f.toLowerCase() === key)
  };
}

// Pro Server: geladene Freigaben plus nicht geladene Favoriten (nicht eingehängt).
export function smbEntries(smb) {
  return smb.map((server) => {
    const loaded = new Set(server.shares.map((s) => s.name.toLowerCase()));
    const hosts = server.shares.map((share) => smbShareHost(server, share.name, share));
    for (const name of server.favorites ?? []) {
      if (loaded.has(name.toLowerCase())) continue;
      loaded.add(name.toLowerCase());
      hosts.push(smbShareHost(server, name));
    }
    return { server, hosts };
  });
}

export function findSmbData(smbData, host) {
  return (smbData ?? []).find((s) => s.host.toLowerCase() === String(host).toLowerCase());
}

// Zeilen eines SMB-Servers: Favoriten (in Reihenfolge von favorites) ∪ alle geladenen Freigaben.
export function smbServerRows(serverHost, smbData) {
  const data = findSmbData(smbData, serverHost.host);
  if (!data) return [];
  const shares = data.shares ?? [];
  const favorites = data.favorites ?? [];
  const favoriteKeys = new Set(favorites.map((n) => n.toLowerCase()));
  const names = new Map();
  for (const name of favorites) {
    if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }
  for (const share of shares) {
    if (!names.has(share.name.toLowerCase())) names.set(share.name.toLowerCase(), share.name);
  }
  const rows = [];
  for (const [key, name] of names) {
    const share = shares.find((s) => s.name.toLowerCase() === key);
    const host = smbShareHost(data, name, share);
    rows.push({ name, favorite: favoriteKeys.has(key), mounted: host.mounted, host });
  }
  const order = (r) => (r.favorite ? favorites.findIndex((f) => f.toLowerCase() === r.name.toLowerCase()) : Infinity);
  return rows.sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.favorite) return order(a) - order(b);
    return Number(b.mounted) - Number(a.mounted) || a.name.localeCompare(b.name, 'de');
  });
}

// Aufteilung der Panel-Zeilen, jede Freigabe in genau einer Liste: Favoriten, eingehängte Nicht-Favoriten, Browser.
export function smbPanelSections(rows) {
  return {
    favorites: rows.filter((r) => r.favorite),
    mounted: rows.filter((r) => r.mounted && !r.favorite),
    shares: rows.filter((r) => !r.favorite && !r.mounted)
  };
}

// SSH-Host-Panel wie smbPanelSections: Favoriten-Pfade und eingehängte Ordner ohne Stern – jeder Pfad steht
// in genau einer Liste, ein entfavorisierter, aber eingehängter Ordner bleibt so erreichbar.
export function hostPanelSections(host) {
  const favorites = host.favorites ?? [];
  const mounted = (host.mounts ?? []).map((m) => m.path).filter((p) => !favorites.includes(p));
  return { favorites, mounted };
}

export function smbBrowserOpenByDefault(serverHost, smbData) {
  const favorites = findSmbData(smbData, serverHost.host)?.favorites?.length ?? 0;
  return favorites === 0 && (serverHost.mountedCount ?? 0) === 0;
}

// Bereich »Eingehängt«: Zeilen { key, host, path } – ein Host, eine Freigabe oder (mit path) ein Teilmount des
// echten Hosts. Jedes Eingehängte steht einzeln da und lässt sich in seiner Zeile aushängen; SMB-Server selbst nie.
export function mountedItems(groups, smbData) {
  const seen = new Set();
  const rows = [];
  const push = (host, path) => {
    const key = path === undefined ? aliasKey(host.alias) : `${aliasKey(host.alias)}:${path}`;
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({ key, host, path });
  };
  mountedHosts(groups).filter((h) => kindOf(h) !== KIND.SMB_SERVER).forEach((h) => push(h));
  for (const group of groups) {
    for (const host of group.hosts) {
      for (const m of host.mounts ?? []) push(host, m.path);
    }
  }
  smbEntries(smbData ?? []).flatMap((e) => e.hosts.filter((h) => h.mounted)).forEach((h) => push(h));
  return rows
    .map((row) => [targetLabel(row.host, row.path), row])
    .sort(([a], [b]) => a.localeCompare(b, 'de'))
    .map(([, row]) => row);
}

// Ziel einer Zeile aus »Eingehängt«.
export function rowTarget(row) {
  return mountTarget(row.host, row.path);
}

export function findEntry(groups, entries, alias, configOnly = []) {
  const host = findHostInGroups(groups, alias, configOnly);
  if (host) return host;
  for (const entry of entries) {
    const found = entry.hosts.find((h) => sameAlias(h.alias, alias));
    if (found) return found;
  }
  // Nicht geladene Freigabe (z. B. aus dem Verlauf): Server bekannt, Freigabe nicht.
  const parsed = parseSmbAlias(alias);
  if (!parsed) return undefined;
  const entry = entries.find((e) => e.server.host.toLowerCase() === parsed.host.toLowerCase());
  return entry ? smbShareHost(entry.server, parsed.share) : undefined;
}

// Auswahl der Spaltenansicht { alias, path? } → { host, path } oder undefined, wenn der Eintrag fehlt.
// Ein Ordner bleibt auswählbar, auch wenn er gerade nicht eingehängt ist; `path` gibt es nur bei SSH-Hosts.
export function resolveSelection(groups, entries, selection, configOnly = []) {
  if (!selection) return undefined;
  const host = findEntry(groups, entries, selection.alias, configOnly);
  if (!host) return undefined;
  return { host, path: kindOf(host) === KIND.SSH ? selection.path : undefined };
}

// Markierung einer Zeile zur Auswahl { alias, path?, server }: 'selected' für die angeklickte Zeile,
// 'related' für andere Zeilen desselben Servers, sonst null.
export function selectionMark(target, selection) {
  if (!selection) return null;
  if (sameAlias(target.alias, selection.alias) && (target.path ?? undefined) === (selection.path ?? undefined)) return 'selected';
  return target.server === selection.server ? 'related' : null;
}

// --- Favoriten, Verlauf und Filter ---

export function entryAlias(entry) {
  if (entry.kind !== 'smb') return entry.alias;
  return entry.share === undefined ? smbServerAlias(entry.host) : smbAlias(entry.host, entry.share);
}

// Schlüssel eines Favoriten-Eintrags, gleich wie `entryKey` im Server (server/state.js).
export function entryKey(entry) {
  if (entry.kind === 'smb') {
    const host = `smb:${entry.host.toLowerCase()}`;
    return entry.share === undefined ? host : `${host}/${entry.share.toLowerCase()}`;
  }
  const host = `ssh:${entry.alias.toLowerCase()}`;
  return entry.path === undefined ? host : `${host}:${entry.path}`;
}

// Eintrag zu einem Alias; `path` (nur SSH) macht daraus den Eintrag eines Ordners.
export function entryFromAlias(alias, path) {
  const smb = parseSmbAlias(alias);
  if (smb) return { kind: 'smb', host: smb.host, share: smb.share };
  if (alias.startsWith(SMB_SERVER_PREFIX)) return { kind: 'smb', host: alias.slice(SMB_SERVER_PREFIX.length) };
  return path ? { kind: 'ssh', alias, path } : { kind: 'ssh', alias };
}

// Führt eine Zustandsänderung aus und lädt danach neu. Bei einem Fehler erst neu laden, dann melden: ein gelungenes
// Neuladen leert die Fehlermeldung in App. Ein fehlgeschlagenes Neuladen meldet App selbst.
export async function mutateAndRefresh(task, message, { onRefresh, onError }) {
  let failure = null;
  try {
    await task();
  } catch (err) {
    failure = err?.message || message;
  }
  try {
    await onRefresh();
  } catch {
    // siehe oben
  }
  if (failure !== null) onError(failure);
}

// »Aus Verlauf entfernen« für `entry`, falls er im Verlauf `recent` steht (Abgleich über entryKey), sonst [].
// Gemeinsam für die Reiter-Zeile »Zuletzt« und das »⋯« der Detailansicht.
export function recentMenuExtra(recent, entry, { api, onRefresh, onError }) {
  const key = entryKey(entry);
  const found = (recent ?? []).find((e) => entryKey(e) === key);
  if (!found) return [];
  return [
    {
      label: 'Aus Verlauf entfernen',
      onSelect: () => mutateAndRefresh(() => api.deleteRecent(found), 'Der Eintrag konnte nicht entfernt werden.', { onRefresh, onError })
    }
  ];
}

// Ergänzt je SMB-Server `favorites` (Freigaben ab Stufe 1, alphabetisch), `pinnedShares` (Stufe 1) und
// `persistentShares` (dauerhaft einzuhängende SMB-Einträge).
export function withFavorites(smbServers, favorites, persistent = []) {
  const byName = (a, b) => a.localeCompare(b, 'de');
  const sharesOf = (entries, server) =>
    (entries ?? [])
      .filter((e) => e.kind === 'smb' && e.share !== undefined && e.host.toLowerCase() === server.host.toLowerCase())
      .map((e) => e.share);
  return smbServers.map((server) => ({
    ...server,
    favorites: sharesOf(favorites, server).sort(byName),
    pinnedShares: sharesOf((favorites ?? []).filter((e) => e.level === 1), server).sort(byName),
    persistentShares: sharesOf(persistent, server)
  }));
}

// Einträge zu Zeilen { entry, host, path? } auflösen: SSH-Hosts (mit Ordner `path`), SMB-Freigaben und
// SMB-Server (Host-Eintrag »smb:<host>«). Unbekanntes fällt weg.
export function resolveEntries(entries, groups, smbServers) {
  const result = [];
  for (const entry of entries ?? []) {
    if (entry.kind === 'smb' && entry.share !== undefined) {
      const server = findSmbData(smbServers, entry.host);
      if (server) result.push({ entry, host: smbShareHost(server, entry.share), path: undefined });
      continue;
    }
    const host = findHostInGroups(groups, entry.kind === 'smb' ? smbServerAlias(entry.host) : entry.alias);
    const expected = entry.kind === 'smb' ? KIND.SMB_SERVER : KIND.SSH;
    if (host && kindOf(host) === expected) result.push({ entry, host, path: entry.path });
  }
  return result;
}

export function matchesQuery(host, query, shareNames = [], path = undefined) {
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return true;
  const fields = [host.alias, host.hostName, host.user, host.host, host.share, path, ...(kindOf(host) === KIND.SMB_SERVER ? shareNames : [])];
  return fields.some((f) => typeof f === 'string' && f.toLowerCase().includes(needle));
}

// Freigabenamen (inkl. Favoriten) eines SMB-Servers für die Suche; für andere Ziele leer.
export function smbShareNames(host, smbServers) {
  const server = kindOf(host) === KIND.SMB_SERVER ? findSmbData(smbServers, host.host) : undefined;
  return server ? [...(server.shares ?? []).map((s) => s.name), ...(server.favorites ?? [])] : [];
}

// Suche im Bereich »Nur Konfiguration«: dieselben Felder wie bei den Gruppen; leere Suche lässt alles stehen.
export function filterConfigOnly(hosts, query) {
  if (!String(query ?? '').trim()) return hosts;
  return hosts.filter((host) => matchesQuery(host, query));
}

export function filterGroups(groups, query, smbServers) {
  if (!String(query ?? '').trim()) return groups;
  const result = [];
  for (const group of groups) {
    const hosts = group.hosts.filter((host) => matchesQuery(host, query, smbShareNames(host, smbServers)));
    if (hosts.length > 0) result.push({ ...group, collapsed: false, hosts });
  }
  return result;
}

export const PINNED_ZONE = 'pinned';

export function favoriteItems(rows) {
  return rows.map(({ entry, host, path }) => ({ id: 'p:' + entryKey(entry), entry, host, path }));
}

// Sichtbare Einträge nehmen ihre Positionen in `all` in neuer Reihenfolge ein, ausgeblendete behalten ihre.
export function reorderFavorites(all, visibleOrdered) {
  const visible = new Set(visibleOrdered.map(entryKey));
  const queue = [...visibleOrdered];
  return all.map((e) => (visible.has(entryKey(e)) ? queue.shift() : e));
}

export const TABS = [
  { id: 'pinned', label: 'Pinned' },
  { id: 'recent', label: 'Zuletzt' },
  { id: 'all', label: 'Alle' }
];

// Kacheln des Überblicks aus gepinnten Zeilen { entry, host, path } (Reihenfolge wie im Reiter »Pinned«) oder
// aus Zeilen von mountedItems { key, host, path }, die ihren Schlüssel mitbringen.
// `subtitle` ist die Unterzeile, `mono` ihr Endstück in Monospace (Ort oder Endpunkt), sonst ''.
// SMB-Server zählen ihre Freigaben nur, wenn die Liste geladen ist (`smbServers` aus withFavorites).
export function overviewTiles(rows, smbServers = []) {
  return rows.map((row) => {
    const target = mountTarget(row.host, row.path);
    return { key: row.key ?? entryKey(row.entry), target, ...tileSubtitle(target, row.host, smbServers) };
  });
}

// Abschnitt »Pinned« des Überblicks: Eingehängtes steht schon unter »Eingehängt«. SMB-Server sind selbst kein
// Mount und bleiben immer (auch teilweise eingehängt).
export function pinnedNotMounted(rows) {
  return rows.filter((row) => {
    const target = mountTarget(row.host, row.path);
    return target.kind === KIND.SMB_SERVER || !target.mounted;
  });
}

// Zustandszeile des Überblicks; pinnedCount zählt alle Pins (Stufe 1), auch eingehängte.
export function overviewStatus(mountedCount, pinnedCount) {
  const mounted = mountedCount > 0 ? `${mountedCount} eingehängt` : 'Nichts eingehängt';
  return pinnedCount > 0 ? `${mounted} · ${pinnedCount} gepinnt` : mounted;
}

function tileSubtitle(target, host, smbServers) {
  if (target.kind === KIND.SSH) return { subtitle: target.endpoint, mono: target.endpoint };
  if (target.kind === KIND.SMB_SERVER) {
    const data = findSmbData(smbServers, host.host);
    if (!data?.loaded) return { subtitle: 'SMB-Server', mono: '' };
    const shares = data.shares ?? [];
    const mounted = shares.filter((s) => s.mounted).length;
    return { subtitle: `SMB-Server · ${mounted} von ${shares.length} Freigaben eingehängt`, mono: '' };
  }
  if (target.mounted && target.mountLocation) {
    return { subtitle: `Eingehängt unter ${target.mountLocation}`, mono: target.mountLocation };
  }
  const kindText = target.kind === KIND.SMB_SHARE ? 'Freigabe' : 'Ordner';
  return { subtitle: `${kindText} · ${target.waiting ? 'Wartet auf Zugriff' : 'nicht eingehängt'}`, mono: '' };
}

export function initialTab(stored, pinnedCount) {
  if (TABS.some((t) => t.id === stored)) return stored;
  return pinnedCount > 0 ? 'pinned' : 'all';
}

