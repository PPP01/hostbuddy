// Reine Ansichtslogik ohne Svelte und Runes (lädt auch unter node --test).

export const NARROW_QUERY = '(max-width: 799px)';

export const DEFAULT_SETTINGS = { view: 'columns', buttons: 'both', theme: 'system', codeOpen: 'replace', mountedView: 'compact' };

export const CODE_MODES = [
  { value: 'replace', label: 'Im ssh-mounter-Fenster ersetzen' },
  { value: 'add', label: 'Zusätzlich ins ssh-mounter-Fenster' },
  { value: 'new', label: 'Neues Fenster' }
];

export const ACTIONS = {
  code: { icon: '⌨', label: 'Code', title: 'In VS Code öffnen' },
  files: { icon: '📁', label: 'Dateien', title: 'Im Dateimanager öffnen' },
  remote: { icon: '⇄', label: 'Remote', title: 'Per Remote-SSH öffnen' },
  terminal: { icon: '>_', label: 'Terminal', title: 'Terminal öffnen' },
  unmount: { icon: '⏏', label: 'Aushängen', title: 'Aushängen' },
  mount: { icon: '⏻', label: 'Einhängen', title: 'Einhängen' },
  password: { icon: '🔑', label: 'Passwort…', title: 'Passwort verwalten' }
};

export function endpointLabel(host) {
  const userPart = host.user ? `${host.user}@` : '';
  const hostPart = host.hostName || host.alias;
  const portPart = host.port && host.port !== 22 ? `:${host.port}` : '';
  return `${userPart}${hostPart}${portPart}`;
}

export function aliasKey(alias) {
  return String(alias).toLowerCase();
}

export function sameAlias(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  return aliasKey(a) === aliasKey(b);
}

export function isSmbServer(host) {
  return host?.kind === 'smb-server';
}

export function hostActions(host) {
  if (isSmbServer(host)) return ['password'];
  if (host.kind === 'smb') return host.mounted ? ['code', 'files', 'unmount'] : ['mount'];
  return host.mounted
    ? ['code', 'files', 'remote', 'terminal', 'unmount', 'password']
    : ['remote', 'terminal', 'mount', 'password'];
}

export function pathActions(host) {
  if (isSmbServer(host)) return [];
  if (host.kind === 'smb') return [];
  return host.mounted ? ['code', 'files', 'remote', 'terminal'] : ['remote', 'terminal'];
}

export function orderedCodeModes(defaultMode) {
  const first = CODE_MODES.find((m) => m.value === defaultMode);
  return first ? [first, ...CODE_MODES.filter((m) => m !== first)] : [...CODE_MODES];
}

export function actionMenuItems(keys, run) {
  return keys.map((key) => ({ label: ACTIONS[key].label, onSelect: () => run(key) }));
}

export function isFavoritePath(host, path) {
  return Array.isArray(host?.favorites) && host.favorites.includes(path);
}

export function folderMenuItems({ host, isFavorite, run, toggleFavorite }) {
  return [
    ...actionMenuItems(pathActions(host), run),
    { label: isFavorite ? '★ Als Favorit entfernen' : '★ Als Favorit setzen', onSelect: () => toggleFavorite() }
  ];
}

export function mountedHosts(groups) {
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

export function findHostInGroups(groups, alias) {
  if (!alias) return undefined;
  for (const group of groups) {
    const host = group.hosts.find((h) => sameAlias(h.alias, alias));
    if (host) return host;
  }
  return undefined;
}

export function resolveTheme(setting, prefersDark) {
  if (setting === 'light' || setting === 'dark') return setting;
  return prefersDark ? 'dark' : 'light';
}

export function effectiveView(setting, narrow) {
  return narrow ? 'list' : setting;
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

export function smbShareKey(host, share) {
  return `${host}/${share}`.toLowerCase();
}

export function smbEndpoint(server) {
  return server.user ? `${server.user}@${server.host}` : server.host;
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

export function smbEntries(smb) {
  return smb.map((server) => ({
    server,
    hosts: server.shares.map((share) => ({
      kind: 'smb',
      alias: smbAlias(server.host, share.name),
      host: server.host,
      share: share.name,
      title: `${server.host} / ${share.name}`,
      hostName: server.host,
      user: server.user || undefined,
      mounted: share.mounted,
      mountpoint: share.mountpoint,
      linkPath: share.linkPath,
      favorites: []
    }))
  }));
}

// Zeilen eines SMB-Servers: Favoriten ∪ eingehängte Freigaben ∪ (Browser offen) alle geladenen.
export function smbServerRows(serverHost, smbData, { browserOpen = false } = {}) {
  const data = (smbData ?? []).find((s) => s.host.toLowerCase() === String(serverHost.host).toLowerCase());
  const shares = data?.shares ?? [];
  const favorites = [...(serverHost.favorites ?? []), ...(data?.favorites ?? [])];
  const favoriteKeys = new Set(favorites.map((n) => n.toLowerCase()));
  const rows = new Map();
  const add = (name, share) => {
    const key = name.toLowerCase();
    const row = rows.get(key);
    if (row) {
      if (share && !row.share) row.share = share;
      return;
    }
    rows.set(key, { name, share });
  };
  for (const name of favorites) add(name, undefined);
  for (const share of shares) {
    if (share.mounted || browserOpen) add(share.name, share);
  }
  const result = [];
  for (const [key, { name }] of rows) {
    const share = shares.find((s) => s.name.toLowerCase() === key);
    const mounted = Boolean(share?.mounted);
    const row = {
      name,
      favorite: favoriteKeys.has(key),
      mounted,
      host: {
        kind: 'smb',
        alias: smbAlias(serverHost.host, name),
        host: serverHost.host,
        share: name,
        title: `${serverHost.host} / ${name}`,
        hostName: serverHost.host,
        user: serverHost.user || undefined,
        mounted,
        mountpoint: share?.mountpoint,
        linkPath: share?.linkPath,
        favorites: []
      }
    };
    if (share?.mountpoint) row.mountpoint = share.mountpoint;
    result.push(row);
  }
  return result.sort((a, b) => Number(b.mounted) - Number(a.mounted) || a.name.localeCompare(b.name, 'de'));
}

// Aufteilung der Panel-Zeilen, jede Freigabe in genau einer Liste: Favoriten, eingehängte Nicht-Favoriten, Browser.
export function smbPanelSections(rows) {
  return {
    favorites: rows.filter((r) => r.favorite),
    mounted: rows.filter((r) => r.mounted && !r.favorite),
    shares: rows.filter((r) => !r.favorite && !r.mounted)
  };
}

export function smbBrowserOpenByDefault(serverHost, smbData) {
  const data = (smbData ?? []).find((s) => s.host.toLowerCase() === String(serverHost.host).toLowerCase());
  const favorites = (serverHost.favorites?.length ?? 0) + (data?.favorites?.length ?? 0);
  return favorites === 0 && (serverHost.mountedCount ?? 0) === 0;
}

// Bereich »Eingehängt«: compact = je SMB-Server eine Zeile, single = je Freigabe eine Zeile.
export function mountedItems(groups, smbData, mode) {
  const seen = new Set();
  const result = [];
  const push = (host) => {
    const key = aliasKey(host.alias);
    if (seen.has(key)) return;
    seen.add(key);
    result.push(host);
  };
  mountedHosts(groups).filter((h) => !isSmbServer(h)).forEach(push);
  if (mode === 'single') {
    smbEntries(smbData ?? []).flatMap((e) => e.hosts.filter((h) => h.mounted)).forEach(push);
  } else {
    for (const group of groups) {
      for (const host of group.hosts) {
        if (isSmbServer(host) && host.mountedCount > 0) {
          push({ ...host, title: `${host.host} · ${host.mountedCount} eingehängt` });
        }
      }
    }
  }
  const label = (h) => h.title ?? h.alias;
  return result.sort((a, b) => label(a).localeCompare(label(b), 'de'));
}

export function findEntry(groups, entries, alias) {
  const host = findHostInGroups(groups, alias);
  if (host) return host;
  for (const entry of entries) {
    const found = entry.hosts.find((h) => sameAlias(h.alias, alias));
    if (found) return found;
  }
  return undefined;
}
