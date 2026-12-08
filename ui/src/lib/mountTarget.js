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

// Remote-SSH nur, wo der Host es erlaubt (Standard: ja).
const remoteKey = (t) => (t.remote === false ? [] : ['remote']);

const kindEntry = (entry) => Object.freeze(entry);

// Alias des SMB-Servers einer Freigabe, wie ihn der Server in die Ansicht legt (buildSmbHosts).
export const SMB_SERVER_PREFIX = 'smb:';
export const smbServerAlias = (host) => `${SMB_SERVER_PREFIX}${String(host).toLowerCase()}`;

// Eingehängte Teile (Ordner, Freigabe) heißen »server: /pfad«; der Server ist ihr parent.
const mountLabel = (parent, subPath) => `${parent.label}: ${subPath}`;
const folderParent = (host) => ({ alias: host.alias, label: host.alias });
const shareParent = (host) => ({ alias: smbServerAlias(host.host), label: host.host });
const shareSubPath = (host) => `/${host.share}`;

// Je Art: Aktionen zum Zustand, Stern (canFavorite), Pin (canPin) und Anker erlaubt, Symbol (icons.js), Anzeigename ohne Umgebung,
// statusIcon – Symbol vor der Zeile (zeigt Art und Zustand, StatusIcon.svelte), kindLabel – Art in Worten (Beschriftung des Symbols).
// needsCompleteConfig: Stern, Pin und Anker ändern den Zustand über Routen, die bei unvollständig gelesener
// SSH-Konfiguration ablehnen (/api/favorites, /api/persistent für SSH).
// Optional, nur wo eine Art abweicht (Standard in mountTarget): server – Schlüssel der Server-Familie für die
// verknüpfte Markierung (Standard: aliasKey des Alias); partial – nicht selbst, aber etwas darunter eingehängt
// (Standard: nein); parent/subPath – Server und Pfad eines eingehängten Teils (Server-Knopf der Detailansicht).
export const KIND_TABLE = Object.freeze({
  [KIND.SSH]: kindEntry({
    actions: (t) =>
      [...(t.mounted ? ['code', 'files'] : []), ...remoteKey(t), 'terminal', t.mounted ? 'unmount' : 'mount', 'password'],
    canFavorite: false,
    canPin: true,
    canPersist: true,
    needsCompleteConfig: true,
    icon: 'host',
    statusIcon: 'host',
    kindLabel: 'SSH-Server',
    label: (host) => host.alias,
    partial: (host) => !host.mounted && (host.mounts ?? []).length > 0
  }),
  [KIND.SSH_FOLDER]: kindEntry({
    actions: (t) => [...(t.mounted || t.covered ? ['code', 'files'] : []), ...remoteKey(t), 'terminal', t.mounted ? 'unmount' : 'mount'],
    canFavorite: true,
    canPin: true,
    canPersist: true,
    needsCompleteConfig: true,
    icon: 'folder',
    statusIcon: 'folder',
    kindLabel: 'Ordner',
    label: (host, path) => mountLabel(folderParent(host), path),
    parent: folderParent,
    subPath: (host, path) => path
  }),
  [KIND.SMB_SHARE]: kindEntry({
    actions: (t) => (t.mounted ? ['code', 'files', 'unmount'] : ['mount']),
    canFavorite: true,
    canPin: true,
    canPersist: true,
    needsCompleteConfig: false,
    icon: 'smb',
    statusIcon: 'folder',
    kindLabel: 'Freigabe',
    label: (host) => mountLabel(shareParent(host), shareSubPath(host)),
    server: (host) => smbServerAlias(host.host),
    parent: shareParent,
    subPath: shareSubPath
  }),
  [KIND.SMB_SERVER]: kindEntry({
    actions: () => ['password'],
    canFavorite: false,
    canPin: true,
    canPersist: false,
    needsCompleteConfig: false,
    icon: 'smb',
    statusIcon: 'smb',
    kindLabel: 'SMB-Server',
    label: (host) => host.host,
    // Ein Server ist selbst nie eingehängt, nur seine Freigaben.
    partial: (host) => (host.mountedCount ?? 0) > 0
  })
});

// Ordner `path` eines SSH-Hosts: eigener Teilmount, abgedeckt (Ganz-Host oder Teilmount eines Vorfahren), Anker, Stern, Pin.
// »/« hat den Zustand des ganzen Hosts, ist aber selbst weder Favorit noch gepinnt (der Host trägt den Pin).
function folderState(host, path) {
  if (path === '/') return { ...ownState(host), favorite: false, pinned: false };
  const mounts = host.mounts ?? [];
  const own = mounts.find((m) => m.path === path);
  return {
    mounted: own !== undefined,
    // Einhängen bei Zugriff (#15): Ordner ist scharf (onAccess) und wartet auf den ersten Zugriff (waiting).
    onAccess: (host.onAccessPaths ?? []).includes(path),
    waiting: (host.waitingPaths ?? []).includes(path),
    covered: Boolean(host.mounted) || mounts.some((m) => path.startsWith(`${m.path}/`)),
    persistent: (host.persistentPaths ?? []).includes(path),
    favorite: isFavoritePath(host, path),
    pinned: (host.pinnedPaths ?? []).includes(path),
    mountLocation: own?.mountpoint
  };
}

// Ein ganzes Objekt (Host, Freigabe oder Server) bringt seinen Zustand selbst mit.
function ownState(host) {
  const mounted = Boolean(host.mounted);
  return {
    mounted,
    covered: mounted,
    onAccess: Boolean(host.onAccess),
    waiting: Boolean(host.waiting),
    persistent: Boolean(host.persistent),
    favorite: Boolean(host.favorite),
    pinned: Boolean(host.pinned),
    mountLocation: mounted ? (host.linkPath ?? host.mountpoint) : undefined
  };
}

// Ordner `path` gibt es nur bei SSH-Hosts (nicht bei Nur-Konfiguration), auch »/«. Ein-/Aushängen und Dauerhaft
// von »/« meinen den ganzen Host; das bildet allein actions.run ab (withoutRootPath).
function folderPathOf(host, path) {
  return kindOf(host) === KIND.SSH && !host.configOnly ? path : undefined;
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
  // Nur Konfiguration (#18): kein Server, daher keine Aktionen, kein Pin und kein Anker.
  const configOnly = Boolean(host.configOnly);
  const target = {
    configOnly,
    key: folderPath === undefined ? aliasKey(host.alias) : `${aliasKey(host.alias)}:${folderPath}`,
    kind,
    alias: host.alias,
    path: folderPath,
    label: entry.label(host, folderPath),
    icon: entry.icon,
    endpoint: endpointLabel(host),
    ...(folderPath === undefined ? ownState(host) : folderState(host, folderPath)),
    partial: entry.partial?.(host) ?? false,
    server: entry.server?.(host) ?? aliasKey(host.alias),
    parent: entry.parent?.(host, folderPath),
    subPath: entry.subPath?.(host, folderPath),
    // »/« meint den ganzen Host: Stern und Pin trägt dort der Host-Eintrag, nicht der Ordner.
    canFavorite: entry.canFavorite && folderPath !== '/',
    canPin: entry.canPin && folderPath !== '/' && !configOnly,
    canPersist: entry.canPersist && !configOnly,
    needsCompleteConfig: entry.needsCompleteConfig,
    // Nur SSH-Hosts und ihre Ordner können es ausschalten; SMB-Einträge ignorieren es.
    remote: host.remote !== false
  };
  const actions = configOnly ? [] : entry.actions(target);
  // toggle: Ein- oder Aushängen, wo die Art es kennt (der SMB-Server nicht).
  return { ...target, actions, toggle: actions.find((key) => key === 'mount' || key === 'unmount') };
}

// Zustand eines Ziels; Vorrang: partial (nicht selbst, aber etwas darunter eingehängt) > mounted > waiting (scharf,
// wartet auf Zugriff) > nicht eingehängt.
export function mountState(target) {
  if (target.partial) return 'partial';
  if (target.mounted) return 'mounted';
  return target.waiting ? 'waiting' : 'unmounted';
}

const STATE_TEXT = {
  partial: 'Teilweise eingehängt',
  mounted: 'Eingehängt',
  waiting: 'Wartet auf Zugriff',
  unmounted: 'Nicht eingehängt'
};

// Zustand in Worten.
export function statusText(target) {
  return STATE_TEXT[mountState(target)];
}

// Art-Symbol mit Zustand für die Zeile; Nur-Konfiguration (#18) hat keins und behält den Statuspunkt (null).
// Dauerhafte Eingriffe ersetzen in Listen das Art-Symbol (markIcon): Blitz bei Einhängen bei Zugriff (#15), Anker bei
// Beim Login einhängen; beides zugleich gibt es nicht. Die Detailseite behält Host bzw. Ordner (markIcon: false) und
// zeigt daneben Kennzeichen bzw. Schalter. Die Beschriftung ergänzt es. kindIcon ersetzt das Art-Symbol, wo ein
// anderes eingeführt ist (Kacheln: Freigabe als SMB), aber nie Blitz oder Anker. outline: ⏻ ist eine offene Form und
// würde gefüllt zum Klecks; es bleibt daher auch eingehängt ein (grüner) Umriss.
export function statusIconOf(target, { markIcon = true, kindIcon = undefined } = {}) {
  if (target.configOnly) return null;
  const entry = KIND_TABLE[target.kind];
  const state = mountState(target);
  const label = `${entry.kindLabel}: ${statusText(target)}`;
  const kind = kindIcon ?? entry.statusIcon;
  if (target.onAccess) {
    // »Wartet auf Zugriff« sagt es schon.
    const access = { waiting: '', unmounted: ' · Einhängen bei Zugriff pausiert' }[state] ?? ' · Einhängen bei Zugriff';
    return { icon: markIcon ? 'onAccess' : kind, state, label: `${label}${access}` };
  }
  if (target.persistent) {
    const loginLabel = `${label} · Wird beim Login eingehängt`;
    return markIcon ? { icon: 'login', state, outline: true, label: loginLabel } : { icon: kind, state, label: loginLabel };
  }
  return { icon: kind, state, label };
}

// Kennzeichen »Einhängen bei Zugriff« (#15) neben dem Anker; weder scharf noch eingehängt heißt pausiert (nach dem
// Aushängen). Ohne Einstellung oder bei Nur-Konfiguration null.
export function accessMarkOf(target) {
  if (!target.onAccess || target.configOnly) return null;
  if (mountState(target) !== 'unmounted') return { paused: false, text: 'bei Zugriff', title: 'Wird bei Zugriff eingehängt' };
  return {
    paused: true,
    text: 'bei Zugriff pausiert',
    title: 'Einhängen bei Zugriff pausiert – »Einhängen« oder die nächste Anmeldung schaltet es wieder scharf'
  };
}

// Beschriftung in zwei Teilen: Name des Servers und gedämpfter Rest (»ha« + »/opt/fhem«, »nas« + »Filme«).
// Ein ganzes Objekt (Host, SMB-Server) hat keinen Rest; Freigaben stehen ohne führenden Schrägstrich.
export function labelParts(target) {
  if (!target.parent) return { name: target.label, sub: '' };
  const sub = target.kind === KIND.SMB_SHARE ? target.subPath.replace(/^\//, '') : target.subPath;
  return { name: target.parent.label, sub };
}

// Feste Aktionsplätze eines Ziels (Zeile der Oberfläche); anders als target.actions immer in derselben Reihenfolge.
// code und files brauchen einen eingehängten Stand (eigener Mount oder Abdeckung); remote und terminal nicht.
// remote ist deaktiviert, wenn der Host es ausgeschaltet hat (target.remote). SMB-Freigaben haben nur code und files, der SMB-Server keine Plätze.
export function openSlots(target) {
  const kind = kindOf(target);
  if (kind === KIND.SMB_SERVER || target.configOnly) return [];
  const reachable = Boolean(target.mounted || target.covered);
  const files = [
    { key: 'code', disabled: !reachable },
    { key: 'files', disabled: !reachable }
  ];
  return kind === KIND.SMB_SHARE ? files : [...files, { key: 'remote', disabled: target.remote === false }, { key: 'terminal', disabled: false }];
}
