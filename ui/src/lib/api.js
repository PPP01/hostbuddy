export class ApiError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
  }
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
    moveGroup: (name, delta) => request('/api/groups/move', 'POST', { name, delta }),
    setHostGroup: (alias, group) => request('/api/hosts/group', 'POST', { alias, group }),
    setDefaultPath: (alias, path) => request('/api/hosts/default-path', 'POST', { alias, path }),
    setSettings: (patch) => request('/api/settings', 'POST', patch),
    setGroupCollapsed: (name, collapsed) => request('/api/groups/collapse', 'POST', { name, collapsed }),
    open: (alias, kind) => request('/api/open', 'POST', { alias, kind })
  };
}
