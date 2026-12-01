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

// Alias des SMB-Servers einer Freigabe, wie ihn der Server in die Ansicht legt (buildSmbHosts).
const smbServerAlias = (host) => `smb:${String(host).toLowerCase()}`;

// Eingehängte Teile (Ordner, Freigabe) heißen »server: /pfad«; der Server ist ihr parent.
const mountLabel = (parent, subPath) => `${parent.label}: ${subPath}`;
const folderParent = (host) => ({ alias: host.alias, label: host.alias });
const shareParent = (host) => ({ alias: smbServerAlias(host.host), label: host.host });
const shareSubPath = (host) => `/${host.share}`;
const none = () => undefined;

// Je Art: Aktionen zum Zustand, Favorit (Anheften) und Anker erlaubt, Icon, Anzeigename ohne Umgebung.
// needsCompleteConfig: Stern und Anker ändern den Zustand über Routen, die bei unvollständig gelesener
// SSH-Konfiguration ablehnen (/api/pinned, /api/persistent, /api/favorites für SSH).
// server: Schlüssel der Server-Familie (verknüpfte Markierung); partial: nicht selbst, aber etwas darunter
// eingehängt; parent/subPath: Server und Pfad eines eingehängten Teils (Server-Knopf der Detailansicht).
export const KIND_TABLE = Object.freeze({
  [KIND.SSH]: kindEntry({
    actions: (t) =>
      t.mounted ? ['code', 'files', 'remote', 'terminal', 'unmount', 'password'] : ['remote', 'terminal', 'mount', 'password'],
    canPin: true,
    canPersist: true,
    needsCompleteConfig: true,
    icon: null,
    label: (host) => host.alias,
    server: (host) => aliasKey(host.alias),
    partial: (host) => !host.mounted && (host.mounts ?? []).length > 0,
    parent: none,
    subPath: none
  }),
  [KIND.SSH_FOLDER]: kindEntry({
    actions: (t) => [...(t.mounted || t.covered ? ['code', 'files'] : []), 'remote', 'terminal', t.mounted ? 'unmount' : 'mount'],
    canPin: false,
    canPersist: true,
    needsCompleteConfig: true,
    icon: null,
    label: (host, path) => mountLabel(folderParent(host), path),
    server: (host) => aliasKey(host.alias),
    partial: () => false,
    parent: folderParent,
    subPath: (host, path) => path
  }),
  [KIND.SMB_SHARE]: kindEntry({
    actions: (t) => (t.mounted ? ['code', 'files', 'unmount'] : ['mount']),
    canPin: true,
    canPersist: true,
    needsCompleteConfig: false,
    icon: 'smb',
    label: (host) => mountLabel(shareParent(host), shareSubPath(host)),
    server: (host) => smbServerAlias(host.host),
    partial: () => false,
    parent: shareParent,
    subPath: shareSubPath
  }),
  [KIND.SMB_SERVER]: kindEntry({
    actions: () => ['password'],
    canPin: false,
    canPersist: false,
    needsCompleteConfig: false,
    icon: 'smb',
    label: (host) => host.host,
    server: (host) => aliasKey(host.alias),
    // Ein Server ist selbst nie eingehängt, nur seine Freigaben.
    partial: (host) => (host.mountedCount ?? 0) > 0,
    parent: none,
    subPath: none
  })
});

// Ordner `path` eines SSH-Hosts: eigener Teilmount, abgedeckt (Ganz-Host oder Teilmount eines Vorfahren), Anker, Favorit.
// »/« hat den Zustand des ganzen Hosts; nur sein Stern ist der Ordner-Favorit (Ruling 19).
function folderState(host, path) {
  if (path === '/') return { ...ownState(host), favorite: isFavoritePath(host, path) };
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

// Ein ganzes Objekt (Host, Freigabe oder Server) bringt seinen Zustand selbst mit.
function ownState(host) {
  const mounted = Boolean(host.mounted);
  return {
    mounted,
    covered: mounted,
    persistent: Boolean(host.persistent),
    favorite: Boolean(host.pinned),
    mountLocation: mounted ? (host.linkPath ?? host.mountpoint) : undefined
  };
}

// Ordner `path` gibt es nur bei SSH-Hosts, auch »/«. Ein-/Aushängen und Dauerhaft von »/« meinen den ganzen
// Host; das bildet allein actions.run ab (withoutRootPath).
function folderPathOf(host, path) {
  return kindOf(host) === KIND.SSH ? path : undefined;
}

// Nur die Beschriftung eines Ziels, ohne Zustand (Bedienhilfen, Sortieren).
export function targetLabel(host, path) {
  const folderPath = folderPathOf(host, path);
  return KIND_TABLE[folderPath === undefined ? kindOf(host) : KIND.SSH_FOLDER].label(host, folderPath);
}

// Ziel einer Aktion: der Eintrag selbst oder (nur bei SSH-Hosts) sein Ordner `path`.
export function mountTarget(host, path) {
  const folderPath = folderPathOf(host, path);
  const kind = folderPath === undefined ? kindOf(host) : KIND.SSH_FOLDER;
  const entry = KIND_TABLE[kind];
  const target = {
    key: folderPath === undefined ? aliasKey(host.alias) : `${aliasKey(host.alias)}:${folderPath}`,
    kind,
    alias: host.alias,
    path: folderPath,
    label: entry.label(host, folderPath),
    icon: entry.icon,
    endpoint: endpointLabel(host),
    ...(folderPath === undefined ? ownState(host) : folderState(host, folderPath)),
    partial: entry.partial(host),
    server: entry.server(host),
    parent: entry.parent(host, folderPath),
    subPath: entry.subPath(host, folderPath),
    canPin: entry.canPin,
    canPersist: entry.canPersist,
    needsCompleteConfig: entry.needsCompleteConfig
  };
  const actions = entry.actions(target);
  // toggle: Ein- oder Aushängen, wo die Art es kennt (der SMB-Server nicht).
  return { ...target, actions, toggle: actions.find((key) => key === 'mount' || key === 'unmount') };
}
