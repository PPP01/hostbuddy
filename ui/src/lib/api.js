export class ApiError extends Error {
  // unit: Name der fstab-Unit bei code FSTAB (#15); field: Eingabefeld, zu dem der Fehler gehört; option: Index der
  // abgelehnten SSH-Option eines Hosts. Der Dialog zeigt den Fehler unter dem passenden Feld.
  constructor(message, code, { unit, field, option } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    if (unit !== undefined) this.unit = unit;
    if (field !== undefined) this.field = field;
    if (option !== undefined) this.option = option;
  }
}

// Benutzer, Domain, Passwort und save aus Zugangsdaten extrahieren.
// Leer mitsenden (leer überschreibt den gespeicherten Wert);
// ein leeres Passwort wird weggelassen. save nur, wenn definiert (als Boolean).
function credsBody(creds = {}) {
  const out = {};
  for (const key of ['user', 'domain']) {
    if (creds[key] !== undefined) out[key] = creds[key];
  }
  if (creds.password) out.password = creds.password;
  if (creds.save !== undefined) out.save = Boolean(creds.save);
  return out;
}

/** Ergänzt ein body-Objekt um lazy: true, wenn gewünscht. */
const withLazy = (body, lazy) => lazy ? { ...body, lazy: true } : body;

export function createApi(fetchImpl = fetch) {
  async function request(url, method = 'GET', body) {
    const init = { method };
    if (method === 'POST') {
      init.headers = {
        'X-SSM': '1',
        'Content-Type': 'application/json'
      };
      init.body = JSON.stringify(body ?? {});
    }
    const res = await fetchImpl(url, init);
    const data = await res.json().catch(() => ({}));
    if (res.status >= 400) {
      throw new ApiError(data.error || `Fehler ${res.status}`, data.code, { unit: data.unit, field: data.field, option: data.option });
    }
    return data;
  }

  return {
    hosts: () => request('/api/hosts'),
    keys: () => request('/api/keys'),
    // path: nur ein Ordner des Hosts (Teilmount); ohne path der ganze Host.
    mount: (alias, creds, path) => request('/api/mount', 'POST', { alias, ...credsBody(creds), ...(path ? { path } : {}) }),
    unmount: (alias, lazy = false, path) => request('/api/unmount', 'POST', { ...withLazy({ alias }, lazy), ...(path ? { path } : {}) }),
    addHost: (input) => request('/api/hosts', 'POST', input),
    updateHost: (input) => request('/api/hosts/update', 'POST', input),
    // Nur-Konfiguration (#18): kennzeichnet einen SSH-Host als »kein Server« bzw. hebt es auf (auch für fremde Hosts).
    setConfigOnly: (alias, configOnly) => request('/api/hosts/config-only', 'POST', { alias, configOnly }),
    adoptHost: (alias) => request('/api/hosts/adopt', 'POST', { alias }),
    // Unterordner im Home für die Ordnerauswahl im Ziel-Dialog (path relativ, '' = Home).
    localDirs: (path) => request('/api/local-dirs', 'POST', { path }),
    deleteHost: (alias) => request('/api/hosts/delete', 'POST', { alias }),
    createGroup: (name) => request('/api/groups', 'POST', { name }),
    renameGroup: (name, newName) => request('/api/groups/rename', 'POST', { name, newName }),
    deleteGroup: (name) => request('/api/groups/delete', 'POST', { name }),
    setLayout: (groups) => request('/api/layout', 'POST', { groups }),
    setSettings: (patch) => request('/api/settings', 'POST', patch),
    setGroupCollapsed: (name, collapsed) => request('/api/groups/collapse', 'POST', { name, collapsed }),
    setFavoriteLevel: (entry, level) => request('/api/favorites', 'POST', { entry, level }),
    setFavoritesOrder: (entries) => request('/api/favorites/order', 'POST', { entries }),
    setPersistent: (entry, persistent) => request('/api/persistent', 'POST', { entry, persistent }),
    // Eigenes Mount-Ziel (#9): target null entfernt es; shared = Haken »für andere freigeben« (nur SSH);
    // onAccess = { idleMinutes, followSymlinks } schaltet Einhängen bei Zugriff (#15) ein, null (oder fehlend) aus.
    setTarget: (entry, target, shared, onAccess = null) => request('/api/targets', 'POST', { entry, target, shared, onAccess }),
    // Basisverzeichnis wechseln bzw. offenen Umzug erneut versuchen (#8).
    setMountBase: (mountBase) => request('/api/mount-base', 'POST', { mountBase }),
    retryMountBase: () => request('/api/mount-base/retry', 'POST', {}),
    deleteRecent: (entry) => request('/api/recent/delete', 'POST', { entry }),
    clearRecent: () => request('/api/recent/delete', 'POST', { all: true }),
    browse: (alias, path) => request('/api/browse', 'POST', path === undefined ? { alias } : { alias, path }),
    open: (alias, kind, opts = {}) =>
      request('/api/open', 'POST', {
        alias,
        kind,
        ...(opts.path !== undefined ? { path: opts.path } : {}),
        ...(opts.mode !== undefined ? { mode: opts.mode } : {})
      }),
    smb: () => request('/api/smb'),
    addSmbServer: ({ host, user, domain, group, newGroup }) =>
      request('/api/smb/servers', 'POST', { host, user, domain, group, newGroup }),
    updateSmbServer: (input) => request('/api/smb/servers/update', 'POST', input),
    removeSmbServer: (host) => request('/api/smb/servers/delete', 'POST', { host }),
    smbShares: (host, creds) => request('/api/smb/shares', 'POST', { host, ...credsBody(creds) }),
    smbMount: (host, share, creds) => request('/api/smb/mount', 'POST', { host, share, ...credsBody(creds) }),
    smbUnmount: (host, share, { lazy } = {}) =>
      request('/api/smb/unmount', 'POST', withLazy({ host, share }, lazy)),
    setSmbPassword: ({ host, password, user, domain }) =>
      request('/api/smb/password', 'POST', { host, password, user, domain }),
    deleteSmbPassword: (host) => request('/api/smb/password/delete', 'POST', { host }),
    setHostPassword: (alias, password) => request('/api/hosts/password', 'POST', { alias, password }),
    deleteHostPassword: (alias) => request('/api/hosts/password/delete', 'POST', { alias }),
    smbOpen: (host, share, opts = {}) =>
      request('/api/smb/open', 'POST', {
        host,
        share,
        ...(opts.kind ? { kind: opts.kind } : {}),
        ...(opts.mode !== undefined ? { mode: opts.mode } : {})
      })
  };
}
