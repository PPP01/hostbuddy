// Reine Ansichtslogik ohne Svelte und Runes (lädt auch unter node --test).

export const NARROW_QUERY = '(max-width: 799px)';

export const ACTIONS = {
  code: { icon: '⌨', label: 'Code', title: 'In VS Code öffnen' },
  files: { icon: '📁', label: 'Dateien', title: 'Im Dateimanager öffnen' },
  remote: { icon: '⇄', label: 'Remote', title: 'Per Remote-SSH öffnen' },
  unmount: { icon: '⏏', label: 'Aushängen', title: 'Aushängen' },
  mount: { icon: '⏻', label: 'Einhängen', title: 'Einhängen' }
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

export function hostActions(host) {
  return host.mounted ? ['code', 'files', 'remote', 'unmount'] : ['remote', 'mount'];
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
