import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

export const DEFAULT_SETTINGS = Object.freeze({ view: 'columns', buttons: 'both', theme: 'system' });

const SETTING_VALUES = {
  view: ['columns', 'list'],
  buttons: ['both', 'icon', 'text'],
  theme: ['system', 'light', 'dark']
};

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Normalisiert Einstellungen: jeder Schlüssel einzeln, ungültig oder fehlend ergibt die Voreinstellung.
 */
export function normalizeSettings(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const out = {};
  for (const [key, allowed] of Object.entries(SETTING_VALUES)) {
    out[key] = allowed.includes(src[key]) ? src[key] : DEFAULT_SETTINGS[key];
  }
  return out;
}

function normalizeCollapsed(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((n) => typeof n === 'string'))];
}

// Einstellungen und Klappzustand als Kopien übernehmen; fehlende Teile wie Voreinstellungen behandeln.
function carry(state) {
  return {
    settings: normalizeSettings(state.settings),
    collapsed: normalizeCollapsed(state.collapsed)
  };
}

function emptyState() {
  return { seeded: false, groups: [], hostGroup: {}, defaultPath: {}, settings: { ...DEFAULT_SETTINGS }, collapsed: [] };
}

function makeStateError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function validateGroupName(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 40 || CONTROL_CHARS_RE.test(name)) {
    throw makeStateError('INVALID', 'Ungültiger Gruppenname.');
  }
}

function findKeyInsensitive(obj, alias) {
  const lower = alias.toLowerCase();
  return Object.keys(obj).find((k) => k.toLowerCase() === lower);
}

/**
 * Normalisiert einen absoluten Remote-Pfad oder liefert null bei ungültigen Pfaden.
 */
export function normalizeRemotePath(p) {
  if (typeof p !== 'string') return null;
  if (p === '') return '';
  if (CONTROL_CHARS_RE.test(p)) return null;
  if (!p.startsWith('/')) return null;
  const parts = p.split('/');
  if (parts.includes('..')) return null;
  const normalized = path.posix.normalize(p);
  if (normalized.length > 1 && normalized.endsWith('/')) {
    return normalized.slice(0, -1);
  }
  return normalized;
}

/**
 * Lädt state.json oder benennt eine ungültige Datei um und startet leer.
 */
export function loadState(statePath, now = () => new Date()) {
  if (!fs.existsSync(statePath)) {
    return emptyState();
  }
  try {
    const raw = fs.readFileSync(statePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Ungültige Struktur');
    }
    return {
      seeded: Boolean(parsed.seeded),
      groups: Array.isArray(parsed.groups) ? parsed.groups.filter((g) => typeof g === 'string') : [],
      hostGroup: parsed.hostGroup && typeof parsed.hostGroup === 'object' ? { ...parsed.hostGroup } : {},
      defaultPath: parsed.defaultPath && typeof parsed.defaultPath === 'object' ? { ...parsed.defaultPath } : {},
      settings: normalizeSettings(parsed.settings),
      collapsed: normalizeCollapsed(parsed.collapsed)
    };
  } catch {
    const stamp = now().toISOString().replace(/[:.]/g, '-');
    const corruptPath = `${statePath}.corrupt-${stamp}`;
    try {
      fs.renameSync(statePath, corruptPath);
    } catch {
      // Ignorieren, falls Umbenennen scheitert
    }
    return emptyState();
  }
}

/**
 * Speichert den Zustand atomar.
 */
export function saveState(statePath, state) {
  const dir = path.dirname(statePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tempPath = path.join(dir, `.${path.basename(statePath)}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  fs.writeFileSync(tempPath, JSON.stringify(state, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tempPath, statePath);
}

/**
 * Übernimmt Gruppenhinweise einmalig, solange state.seeded false ist.
 */
export function seedFromHints(state, hints, aliases) {
  if (state.seeded) return state;
  const groups = [...state.groups];
  const hostGroup = { ...state.hostGroup };

  for (const alias of aliases) {
    const hint = hints[alias];
    if (typeof hint === 'string' && hint.length > 0) {
      if (!groups.includes(hint)) {
        groups.push(hint);
      }
      hostGroup[alias] = hint;
    }
  }

  return {
    seeded: true,
    groups,
    hostGroup,
    defaultPath: { ...state.defaultPath },
    ...carry(state)
  };
}

/**
 * Entfernt Einträge für Aliase, die nicht mehr in der SSH-Konfiguration stehen.
 */
export function pruneState(state, aliases) {
  const allowed = new Set(aliases.map((a) => a.toLowerCase()));
  const hostGroup = {};
  for (const [k, v] of Object.entries(state.hostGroup)) {
    if (allowed.has(k.toLowerCase())) hostGroup[k] = v;
  }
  const defaultPath = {};
  for (const [k, v] of Object.entries(state.defaultPath)) {
    if (allowed.has(k.toLowerCase())) defaultPath[k] = v;
  }
  return {
    seeded: state.seeded,
    groups: [...state.groups],
    hostGroup,
    defaultPath,
    settings: carry(state).settings,
    collapsed: carry(state).collapsed.filter((n) => n === '' || state.groups.includes(n))
  };
}

export function createGroup(state, name) {
  validateGroupName(name);
  if (state.groups.includes(name)) {
    throw makeStateError('DUPLICATE', `Gruppe "${name}" existiert bereits.`);
  }
  return {
    ...state,
    groups: [...state.groups, name],
    hostGroup: { ...state.hostGroup },
    defaultPath: { ...state.defaultPath },
    ...carry(state)
  };
}

export function renameGroup(state, oldName, newName) {
  if (!state.groups.includes(oldName)) {
    throw makeStateError('UNKNOWN_GROUP', `Unbekannte Gruppe "${oldName}".`);
  }
  validateGroupName(newName);
  if (newName !== oldName && state.groups.includes(newName)) {
    throw makeStateError('DUPLICATE', `Gruppe "${newName}" existiert bereits.`);
  }
  const groups = state.groups.map((g) => (g === oldName ? newName : g));
  const hostGroup = {};
  for (const [k, v] of Object.entries(state.hostGroup)) {
    hostGroup[k] = v === oldName ? newName : v;
  }
  return {
    ...state,
    groups,
    hostGroup,
    defaultPath: { ...state.defaultPath },
    ...carry(state),
    collapsed: normalizeCollapsed(state.collapsed).map((n) => (n === oldName ? newName : n))
  };
}

export function deleteGroup(state, name) {
  if (!state.groups.includes(name)) {
    throw makeStateError('UNKNOWN_GROUP', `Unbekannte Gruppe "${name}".`);
  }
  const groups = state.groups.filter((g) => g !== name);
  const hostGroup = {};
  for (const [k, v] of Object.entries(state.hostGroup)) {
    if (v !== name) hostGroup[k] = v;
  }
  return {
    ...state,
    groups,
    hostGroup,
    defaultPath: { ...state.defaultPath },
    ...carry(state),
    collapsed: normalizeCollapsed(state.collapsed).filter((n) => n !== name)
  };
}

export function moveGroup(state, name, delta) {
  const idx = state.groups.indexOf(name);
  if (idx === -1) {
    throw makeStateError('UNKNOWN_GROUP', `Unbekannte Gruppe "${name}".`);
  }
  const target = idx + delta;
  if (target < 0 || target >= state.groups.length || delta === 0) {
    return {
      ...state,
      groups: [...state.groups],
      hostGroup: { ...state.hostGroup },
      defaultPath: { ...state.defaultPath },
      ...carry(state)
    };
  }
  const groups = [...state.groups];
  [groups[idx], groups[target]] = [groups[target], groups[idx]];
  return {
    ...state,
    groups,
    hostGroup: { ...state.hostGroup },
    defaultPath: { ...state.defaultPath },
    ...carry(state)
  };
}

export function setHostGroup(state, alias, group) {
  if (group !== '' && !state.groups.includes(group)) {
    throw makeStateError('UNKNOWN_GROUP', `Unbekannte Gruppe "${group}".`);
  }
  const hostGroup = { ...state.hostGroup };
  const oldKey = findKeyInsensitive(hostGroup, alias);
  if (oldKey !== undefined) {
    delete hostGroup[oldKey];
  }
  if (group !== '') {
    hostGroup[alias] = group;
  }
  return {
    ...state,
    groups: [...state.groups],
    hostGroup,
    defaultPath: { ...state.defaultPath },
    ...carry(state)
  };
}

export function setDefaultPath(state, alias, rawPath) {
  const normalized = normalizeRemotePath(rawPath);
  if (normalized === null) {
    throw makeStateError('INVALID', 'Ungültiger Standardpfad.');
  }
  const defaultPath = { ...state.defaultPath };
  const oldKey = findKeyInsensitive(defaultPath, alias);
  if (oldKey !== undefined) {
    delete defaultPath[oldKey];
  }
  if (normalized !== '') {
    defaultPath[alias] = normalized;
  }
  return {
    ...state,
    groups: [...state.groups],
    hostGroup: { ...state.hostGroup },
    defaultPath,
    ...carry(state)
  };
}

export function setSettings(state, patch) {
  if (!isPlainObject(patch)) {
    throw makeStateError('INVALID', 'Ungültige Einstellungen.');
  }
  const settings = normalizeSettings(state.settings);
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(SETTING_VALUES, key) || !SETTING_VALUES[key].includes(value)) {
      throw makeStateError('INVALID', `Ungültige Einstellung "${key}".`);
    }
    settings[key] = value;
  }
  return {
    ...state,
    groups: [...state.groups],
    hostGroup: { ...state.hostGroup },
    defaultPath: { ...state.defaultPath },
    settings,
    collapsed: normalizeCollapsed(state.collapsed)
  };
}

export function setGroupCollapsed(state, name, collapsed) {
  if (typeof name !== 'string') {
    throw makeStateError('INVALID', 'Ungültiger Gruppenname.');
  }
  if (name !== '' && !state.groups.includes(name)) {
    throw makeStateError('UNKNOWN_GROUP', `Unbekannte Gruppe "${name}".`);
  }
  if (typeof collapsed !== 'boolean') {
    throw makeStateError('INVALID', 'Ungültiger Klappzustand.');
  }
  const rest = normalizeCollapsed(state.collapsed).filter((n) => n !== name);
  return {
    ...state,
    groups: [...state.groups],
    hostGroup: { ...state.hostGroup },
    defaultPath: { ...state.defaultPath },
    settings: normalizeSettings(state.settings),
    collapsed: collapsed ? [...rest, name] : rest
  };
}

/**
 * Erzeugt das gruppierte Ansichtsmodell für die Oberfläche.
 */
export function buildView(hosts, state, mounted) {
  const mountMap = new Map();
  for (const m of mounted) {
    mountMap.set(m.alias.toLowerCase(), m);
  }

  const groupSet = new Set(state.groups);
  const buckets = new Map();
  for (const g of state.groups) {
    buckets.set(g, []);
  }
  const ungrouped = [];

  for (const host of hosts) {
    const groupKey = findKeyInsensitive(state.hostGroup, host.alias);
    const groupName = groupKey !== undefined ? state.hostGroup[groupKey] : '';
    const pathKey = findKeyInsensitive(state.defaultPath, host.alias);
    const defPath = pathKey !== undefined ? state.defaultPath[pathKey] : '';
    const mount = mountMap.get(host.alias.toLowerCase());

    const inGroup = Boolean(groupName) && groupSet.has(groupName);
    const viewEntry = {
      ...host,
      group: inGroup ? groupName : '',
      mounted: Boolean(mount),
      ...(mount ? { mountpoint: mount.mountpoint } : {}),
      defaultPath: defPath
    };

    if (inGroup) {
      buckets.get(groupName).push(viewEntry);
    } else {
      ungrouped.push(viewEntry);
    }
  }

  const sortHosts = (arr) => arr.sort((a, b) => a.alias.localeCompare(b.alias, 'de'));
  const collapsedSet = new Set(normalizeCollapsed(state.collapsed));
  const groups = state.groups.map((name) => ({
    name,
    collapsed: collapsedSet.has(name),
    hosts: sortHosts(buckets.get(name))
  }));

  if (ungrouped.length > 0) {
    groups.push({
      name: '',
      collapsed: collapsedSet.has(''),
      hosts: sortHosts(ungrouped)
    });
  }

  return { groups, settings: normalizeSettings(state.settings) };
}
