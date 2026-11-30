// Arten-Modell der Oberfläche: welche Art ein Eintrag ist und was daraus folgt (rein, lädt unter node --test).

export const KIND = Object.freeze({ SSH: 'ssh', SSH_FOLDER: 'ssh-folder', SMB_SHARE: 'smb', SMB_SERVER: 'smb-server' });

export function aliasKey(alias) {
  return String(alias).toLowerCase();
}

export function endpointLabel(host) {
  const userPart = host.user ? `${host.user}@` : '';
  const hostPart = host.hostName || host.alias;
  const portPart = host.port && host.port !== 22 ? `:${host.port}` : '';
  return `${userPart}${hostPart}${portPart}`;
}

export function isFavoritePath(host, path) {
  return Array.isArray(host?.favorites) && host.favorites.includes(path);
}

// Fehlendes `kind` ist ein SSH-Host.
export function kindOf(host) {
  return host?.kind ?? KIND.SSH;
}

const kindEntry = (entry) => Object.freeze(entry);

// Je Art: Aktionen zum Zustand, Favorit (Anheften) und Anker erlaubt, Icon, Anzeigename ohne Umgebung.
export const KIND_TABLE = Object.freeze({
  [KIND.SSH]: kindEntry({
    actions: (t) =>
      t.mounted ? ['code', 'files', 'remote', 'terminal', 'unmount', 'password'] : ['remote', 'terminal', 'mount', 'password'],
    canPin: true,
    canPersist: true,
    icon: null,
    label: (host) => host.title ?? host.alias
  }),
  [KIND.SSH_FOLDER]: kindEntry({
    actions: (t) => [...(t.mounted || t.covered ? ['code', 'files'] : []), 'remote', 'terminal', t.mounted ? 'unmount' : 'mount'],
    canPin: false,
    canPersist: true,
    icon: null,
    // Ohne path ist host selbst die Teilmount-Zeile aus »Eingehängt« und trägt den Namen schon als title.
    label: (host, path) => (path === undefined ? host.title : `${host.title ?? host.alias} / ${path}`)
  }),
  [KIND.SMB_SHARE]: kindEntry({
    actions: (t) => (t.mounted ? ['code', 'files', 'unmount'] : ['mount']),
    canPin: true,
    canPersist: true,
    icon: 'smb',
    label: (host) => `${host.host} / ${host.share}`
  }),
  [KIND.SMB_SERVER]: kindEntry({
    actions: () => ['password'],
    canPin: false,
    canPersist: false,
    icon: 'smb',
    label: (host) => host.title ?? host.host
  })
});

// Ordner `path` eines SSH-Hosts: eigener Teilmount, abgedeckt (Ganz-Host oder Teilmount eines Vorfahren), Anker, Favorit.
function folderState(host, path) {
  const mounts = host.mounts ?? [];
  const own = mounts.find((m) => m.path === path);
  return {
    mounted: own !== undefined,
    covered: Boolean(host.mounted) || mounts.some((m) => path.startsWith(`${m.path}/`)),
    persistent: (host.persistentPaths ?? []).includes(path),
    favorite: isFavoritePath(host, path),
    mountLocation: own?.mountpoint
  };
}

// Ein ganzes Objekt (Host, Freigabe, Server oder Teilmount-Zeile) bringt seinen Zustand selbst mit.
function ownState(host, kind) {
  const mounted = Boolean(host.mounted);
  const folderRow = kind === KIND.SSH_FOLDER;
  return {
    mounted,
    // Die Teilmount-Zeile kennt nur Vorfahren-Teilmounts; ihr `mounted` ist der eigene Mount, nicht der Ganz-Host.
    covered: folderRow ? (host.mounts ?? []).some((m) => host.path.startsWith(`${m.path}/`)) : mounted,
    persistent: Boolean(host.persistent),
    favorite: folderRow ? isFavoritePath(host, host.path) : Boolean(host.pinned),
    mountLocation: mounted ? (host.linkPath ?? host.mountpoint) : undefined
  };
}

// Ziel einer Aktion: der Eintrag selbst oder (nur bei SSH-Hosts) sein Ordner `path`.
// »/« ist der ganze Host: derselbe Target wie ohne Pfad. Den rohen Ordnerpfad (z. B. eines »/«-Favoriten)
// behält der Aufrufer für actions.run – beim Öffnen und bei Favoriten ist »/« ein echter Ordner.
export function mountTarget(host, path) {
  const base = kindOf(host);
  const folderPath = base === KIND.SSH && path !== undefined && path !== '/' ? path : undefined;
  const kind = folderPath === undefined ? base : KIND.SSH_FOLDER;
  const ownPath = folderPath ?? (base === KIND.SSH_FOLDER ? host.path : undefined);
  const entry = KIND_TABLE[kind];
  const target = {
    key: ownPath === undefined ? aliasKey(host.alias) : `${aliasKey(host.alias)}:${ownPath}`,
    kind,
    alias: host.alias,
    path: ownPath,
    label: entry.label(host, folderPath),
    icon: entry.icon,
    endpoint: endpointLabel(host),
    ...(folderPath === undefined ? ownState(host, kind) : folderState(host, folderPath)),
    canPin: entry.canPin,
    canPersist: entry.canPersist
  };
  return { ...target, actions: entry.actions(target) };
}
