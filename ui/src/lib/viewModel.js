// Reine Ansichtslogik ohne Svelte und Runes (lädt auch unter node --test).

export const NARROW_QUERY = '(max-width: 799px)';

export const DEFAULT_SETTINGS = { view: 'columns', buttons: 'both', theme: 'system', codeOpen: 'replace', mountedView: 'compact', recentLimit: 10 };

export const RECENT_LIMITS = [5, 10, 15, 20];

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

// Zustand eines Ordners bei einem SSH-Host: eingehängt (eigener Teilmount), abgedeckt (Ganz-Host oder
// Teilmount eines Vorfahren) und dauerhaft (Anker).
export function folderMountState(host, path) {
  // »/« ist der ganze Host: Zustand, Anker und Mountpunkt kommen vom Host-Eintrag.
  if (path === '/') {
    return {
      mounted: Boolean(host?.mounted),
      covered: Boolean(host?.mounted),
      persistent: Boolean(host?.persistent),
      ...(host?.mounted && host?.mountpoint ? { mountpoint: host.mountpoint } : {})
    };
  }
  const mounts = host?.mounts ?? [];
  const own = mounts.find((m) => m.path === path);
  const covered = Boolean(host?.mounted) || mounts.some((m) => path.startsWith(`${m.path}/`));
  return {
    mounted: own !== undefined,
    covered,
    persistent: (host?.persistentPaths ?? []).includes(path),
    ...(own ? { mountpoint: own.mountpoint } : {})
  };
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

// Ohne path die Aktionen aller Ordner eines Hosts; mit path zusätzlich Einhängen/Aushängen des Ordners.
export function pathActions(host, path) {
  if (isSmbServer(host)) return [];
  if (host.kind === 'smb') return [];
  if (path === undefined) return host.mounted ? ['code', 'files', 'remote', 'terminal'] : ['remote', 'terminal'];
  const state = folderMountState(host, path);
  return [
    ...(state.mounted || state.covered ? ['code', 'files'] : []),
    'remote',
    'terminal',
    state.mounted ? 'unmount' : 'mount'
  ];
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

export function folderMenuItems({ host, path, isFavorite, run, toggleFavorite }) {
  return [
    ...actionMenuItems(pathActions(host, path), run),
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

// Pseudo-Host einer SMB-Freigabe; `share` sind die geladenen Daten (sonst Suche in server.shares).
export function smbShareHost(server, name, share) {
  const key = String(name).toLowerCase();
  const data = share ?? (server.shares ?? []).find((s) => s.name.toLowerCase() === key);
  return {
    kind: 'smb',
    alias: smbAlias(server.host, name),
    host: server.host,
    share: name,
    title: `${server.host} / ${name}`,
    hostName: server.host,
    user: server.user || undefined,
    mounted: Boolean(data?.mounted),
    mountpoint: data?.mountpoint,
    linkPath: data?.linkPath,
    favorites: [],
    pinned: (server.favorites ?? []).some((f) => f.toLowerCase() === key),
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

function findSmbData(smbData, host) {
  return (smbData ?? []).find((s) => s.host.toLowerCase() === String(host).toLowerCase());
}

// Zeilen eines SMB-Servers: Favoriten (in Reihenfolge von favorites) ∪ eingehängte Freigaben ∪ (Browser offen) alle geladenen.
export function smbServerRows(serverHost, smbData, { browserOpen = false } = {}) {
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
    if ((share.mounted || browserOpen) && !names.has(share.name.toLowerCase())) names.set(share.name.toLowerCase(), share.name);
  }
  const rows = [];
  for (const [key, name] of names) {
    const share = shares.find((s) => s.name.toLowerCase() === key);
    const host = smbShareHost(data, name, share);
    rows.push({ name, favorite: favoriteKeys.has(key), mounted: host.mounted, host, ...(share?.mountpoint ? { mountpoint: share.mountpoint } : {}) });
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

export function smbBrowserOpenByDefault(serverHost, smbData) {
  const favorites = findSmbData(smbData, serverHost.host)?.favorites?.length ?? 0;
  return favorites === 0 && (serverHost.mountedCount ?? 0) === 0;
}

// Bereich »Eingehängt«: compact = je SMB-Server eine Zeile, single = je Freigabe eine Zeile.
export function mountedItems(groups, smbData, mode) {
  const seen = new Set();
  const result = [];
  const push = (host) => {
    const key = host.key ?? aliasKey(host.alias);
    if (seen.has(key)) return;
    seen.add(key);
    result.push(host);
  };
  mountedHosts(groups).filter((h) => !isSmbServer(h)).forEach(push);
  // Teilmounts: je eingehängtem Ordner eine eigene Zeile; Aktionen laufen mit Host-Alias plus path.
  for (const group of groups) {
    for (const host of group.hosts) {
      for (const m of host.mounts ?? []) {
        push({
          ...host,
          kind: 'ssh-folder',
          key: `${aliasKey(host.alias)}:${m.path}`,
          path: m.path,
          mountpoint: m.mountpoint,
          mounted: true,
          persistent: (host.persistentPaths ?? []).includes(m.path),
          title: `${host.title ?? host.alias} / ${m.path}`
        });
      }
    }
  }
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
  // Nicht geladene Freigabe (z. B. aus dem Verlauf): Server bekannt, Freigabe nicht.
  const parsed = parseSmbAlias(alias);
  if (!parsed) return undefined;
  const entry = entries.find((e) => e.server.host.toLowerCase() === parsed.host.toLowerCase());
  return entry ? smbShareHost(entry.server, parsed.share) : undefined;
}

// --- Favoriten, Verlauf und Filter ---

export function entryAlias(entry) {
  return entry.kind === 'smb' ? smbAlias(entry.host, entry.share) : entry.alias;
}

export function entryFromAlias(alias) {
  const smb = parseSmbAlias(alias);
  return smb ? { kind: 'smb', host: smb.host, share: smb.share } : { kind: 'ssh', alias };
}

// Ergänzt je SMB-Server `favorites` aus den angehefteten SMB-Einträgen (in Reihenfolge von `pinned`)
// und `persistentShares` aus den dauerhaft einzuhängenden SMB-Einträgen.
export function withPinnedShares(smbServers, pinned, persistent = []) {
  const sharesOf = (entries, server) =>
    (entries ?? [])
      .filter((e) => e.kind === 'smb' && e.host.toLowerCase() === server.host.toLowerCase())
      .map((e) => e.share);
  return smbServers.map((server) => ({
    ...server,
    favorites: sharesOf(pinned, server),
    persistentShares: sharesOf(persistent, server)
  }));
}

// Einträge zu Hosts auflösen; Unbekanntes und SMB-Server-Zeilen fallen weg.
export function resolveEntries(entries, groups, smbServers) {
  const result = [];
  for (const entry of entries ?? []) {
    if (entry.kind === 'smb') {
      const server = findSmbData(smbServers, entry.host);
      if (server) result.push({ entry, host: smbShareHost(server, entry.share) });
    } else {
      const host = findHostInGroups(groups, entry.alias);
      if (host && !isSmbServer(host)) result.push({ entry, host });
    }
  }
  return result;
}

export function matchesQuery(host, query, shareNames = []) {
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return true;
  const fields = [host.alias, host.hostName, host.user, host.host, host.share, ...(isSmbServer(host) ? shareNames : [])];
  return fields.some((f) => typeof f === 'string' && f.toLowerCase().includes(needle));
}

export function filterGroups(groups, query, smbServers) {
  if (!String(query ?? '').trim()) return groups;
  const result = [];
  for (const group of groups) {
    const hosts = group.hosts.filter((host) => {
      const server = isSmbServer(host) ? findSmbData(smbServers, host.host) : undefined;
      const shareNames = server ? [...(server.shares ?? []).map((s) => s.name), ...(server.favorites ?? [])] : [];
      return matchesQuery(host, query, shareNames);
    });
    if (hosts.length > 0) result.push({ ...group, collapsed: false, hosts });
  }
  return result;
}

export const PINNED_ZONE = 'pinned';

export function pinnedItems(rows) {
  return rows.map(({ entry, host }) => ({ id: 'p:' + aliasKey(entryAlias(entry)), entry, host }));
}

// Sichtbare Einträge nehmen ihre Positionen in `all` in neuer Reihenfolge ein, ausgeblendete behalten ihre.
export function reorderPinned(all, visibleOrdered) {
  const visible = new Set(visibleOrdered.map((e) => aliasKey(entryAlias(e))));
  const queue = [...visibleOrdered];
  return all.map((e) => (visible.has(aliasKey(entryAlias(e))) ? queue.shift() : e));
}

export const TABS = [
  { id: 'pinned', label: '★ Favoriten' },
  { id: 'recent', label: '⟲ Zuletzt' },
  { id: 'all', label: 'Alle' }
];

export function initialTab(stored, pinnedCount) {
  if (TABS.some((t) => t.id === stored)) return stored;
  return pinnedCount > 0 ? 'pinned' : 'all';
}

export function pinMenuItem(host, onToggle) {
  if (isSmbServer(host)) return null;
  return { label: host.pinned ? '★ Als Favorit entfernen' : '★ Als Favorit setzen', onSelect: () => onToggle() };
}

export function persistMenuItem(host, onToggle) {
  if (isSmbServer(host)) return null;
  return { label: host.persistent ? '⚓ Nicht mehr dauerhaft' : '⚓ Dauerhaft einhängen', onSelect: () => onToggle() };
}
