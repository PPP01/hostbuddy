export class ApiError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
  }
}

// Benutzer und Domain auch leer mitsenden (leer überschreibt den gespeicherten Wert);
// ein leeres Passwort wird weggelassen.
function smbCreds(creds = {}) {
  const out = {};
  for (const key of ['user', 'domain']) {
    if (creds[key] !== undefined) out[key] = creds[key];
  }
  if (creds.password) out.password = creds.password;
  return out;
}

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
      throw new ApiError(data.error || `Fehler ${res.status}`, data.code);
    }
    return data;
  }

  return {
    hosts: () => request('/api/hosts'),
    keys: () => request('/api/keys'),
    mount: (alias) => request('/api/mount', 'POST', { alias }),
    unmount: (alias, lazy = false) => request('/api/unmount', 'POST', lazy ? { alias, lazy: true } : { alias }),
    addHost: (input) => request('/api/hosts', 'POST', input),
    createGroup: (name) => request('/api/groups', 'POST', { name }),
    renameGroup: (name, newName) => request('/api/groups/rename', 'POST', { name, newName }),
    deleteGroup: (name) => request('/api/groups/delete', 'POST', { name }),
    setLayout: (groups) => request('/api/layout', 'POST', { groups }),
    setSettings: (patch) => request('/api/settings', 'POST', patch),
    setGroupCollapsed: (name, collapsed) => request('/api/groups/collapse', 'POST', { name, collapsed }),
    setFavorite: (alias, path, favorite) => request('/api/favorites', 'POST', { alias, path, favorite }),
    browse: (alias, path) => request('/api/browse', 'POST', path === undefined ? { alias } : { alias, path }),
    open: (alias, kind, opts = {}) =>
      request('/api/open', 'POST', {
        alias,
        kind,
        ...(opts.path !== undefined ? { path: opts.path } : {}),
        ...(opts.mode !== undefined ? { mode: opts.mode } : {})
      }),
    smb: () => request('/api/smb'),
    addSmbServer: ({ host, user, domain }) => request('/api/smb/servers', 'POST', { host, user, domain }),
    removeSmbServer: (host) => request('/api/smb/servers/delete', 'POST', { host }),
    smbShares: (host, creds) => request('/api/smb/shares', 'POST', { host, ...smbCreds(creds) }),
    smbMount: (host, share, creds) => request('/api/smb/mount', 'POST', { host, share, ...smbCreds(creds) }),
    smbUnmount: (host, share) => request('/api/smb/unmount', 'POST', { host, share }),
    smbFavorite: (host, share, favorite) => request('/api/smb/favorites', 'POST', { host, share, favorite }),
    smbOpen: (host, share, opts = {}) =>
      request('/api/smb/open', 'POST', {
        host,
        share,
        ...(opts.kind ? { kind: opts.kind } : {}),
        ...(opts.mode !== undefined ? { mode: opts.mode } : {})
      })
  };
}
