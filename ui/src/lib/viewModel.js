// Reine Ansichtslogik ohne Svelte und Runes (lädt auch unter node --test).

export const NARROW_QUERY = '(max-width: 799px)';

export const DEFAULT_SETTINGS = { view: 'columns', buttons: 'both', theme: 'system', codeOpen: 'replace' };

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
  return host.mounted ? ['code', 'files', 'remote', 'terminal', 'unmount'] : ['remote', 'terminal', 'mount'];
}

export function pathActions(host) {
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
