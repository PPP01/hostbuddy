import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isValidHost, isValidCredField, isValidShare } from './smb.js';

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

export const SMB_DEFAULT_GROUP = 'Samba';

/** Schlüssel eines SMB-Servers in hostGroup und order (wie ein SSH-Alias). */
export function smbKey(host) {
  return `smb:${host.toLowerCase()}`;
}

export const DEFAULT_SETTINGS = Object.freeze({ view: 'columns', buttons: 'both', theme: 'system', codeOpen: 'replace', mountedView: 'compact' });

const SETTING_VALUES = {
  view: ['columns', 'list'],
  buttons: ['both', 'icon', 'text'],
  theme: ['system', 'light', 'dark'],
  codeOpen: ['replace', 'add', 'new'],
  mountedView: ['compact', 'single']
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

/**
 * Normalisiert Favoriten: je Alias nur gültige, nicht leere, absolute Pfade, ohne Doppelte, sortiert.
 */
export function normalizeFavorites(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const [alias, list] of Object.entries(raw)) {
    if (alias === '__proto__' || !Array.isArray(list)) continue;
    const paths = new Set();
    for (const entry of list) {
      const normalized = normalizeRemotePath(entry);
      if (typeof normalized === 'string' && normalized !== '') paths.add(normalized);
    }
    if (paths.size > 0) out[alias] = [...paths].sort((a, b) => a.localeCompare(b, 'de'));
  }
  return out;
}

/**
 * Normalisiert die Reihenfolge: je Gruppe (Schlüssel '' = Ohne Gruppe) nur nicht leere Strings,
 * ohne Doppelte (ohne Beachtung der Schreibweise); leere Gruppen und __proto__ fallen weg.
 */
export function normalizeOrder(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const [group, list] of Object.entries(raw)) {
    if (group === '__proto__' || !Array.isArray(list)) continue;
    const seen = new Set();
    const aliases = [];
    for (const entry of list) {
      if (typeof entry !== 'string' || entry === '' || seen.has(entry.toLowerCase())) continue;
      seen.add(entry.toLowerCase());
      aliases.push(entry);
    }
    if (aliases.length > 0) out[group] = aliases;
  }
  return out;
}

// Favorisierte Freigaben: nur gültige Namen, ohne Doppelte (ohne Beachtung der Schreibweise), sortiert.
function normalizeShareFavorites(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const name of raw) {
    if (!isValidShare(name) || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
  }
  return out.sort((a, b) => a.localeCompare(b, 'de'));
}

/**
 * Normalisiert SMB-Server: nur gültige Hosts, ohne Doppelte (ohne Beachtung der Schreibweise),
 * Benutzer und Domain mit Voreinstellung '', Favoriten bereinigt; die Reihenfolge bleibt erhalten. Passwörter gehören nie in den Zustand.
 */
export function normalizeSmbServers(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    if (!isPlainObject(entry) || !isValidHost(entry.host) || seen.has(entry.host.toLowerCase())) continue;
    seen.add(entry.host.toLowerCase());
    out.push({
      host: entry.host,
      user: isValidCredField(entry.user) ? entry.user : '',
      domain: isValidCredField(entry.domain) ? entry.domain : '',
      favorites: normalizeShareFavorites(entry.favorites)
    });
  }
  return out;
}

// Passwort-Merkzeichen: eindeutige, kleingeschriebene Schlüssel der Form `smb:<host>` oder `<alias>`.
function normalizePasswords(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((k) => typeof k === 'string' && k.length > 0).map((k) => k.toLowerCase()))];
}

/** Erstellt den Passwort-Schlüssel für einen SSH-Alias (`kind === 'ssh'`) oder SMB-Server (`kind === 'smb'`). */
export function passwordKey(kind, hostOrAlias) {
  if (kind === 'smb') return `smb:${hostOrAlias.toLowerCase()}`;
  return hostOrAlias.toLowerCase();
}

/** Setzt oder entfernt das Passwort-Merkzeichen für einen Schlüssel; gibt einen neuen Zustand zurück. */
export function setPasswordFlag(state, key, flag) {
  const existing = normalizePasswords(state.passwords);
  const keyLower = key.toLowerCase();
  const passwords = flag
    ? existing.includes(keyLower) ? existing : [...existing, keyLower]
    : existing.filter((k) => k !== keyLower);
  return { ...state, passwords };
}

/** Prüft, ob das Passwort-Merkzeichen für einen Schlüssel gesetzt ist. */
export function hasPasswordFlag(state, key) {
  const passwords = Array.isArray(state.passwords) ? state.passwords : [];
  return passwords.includes(key.toLowerCase());
}

// Einstellungen, Favoriten, Klappzustand und Reihenfolge als Kopien übernehmen; fehlende Teile wie Voreinstellungen behandeln.
function carry(state) {
  return {
    favorites: normalizeFavorites(state.favorites),
    settings: normalizeSettings(state.settings),
    collapsed: normalizeCollapsed(state.collapsed),
    order: normalizeOrder(state.order),
    smb: normalizeSmbServers(state.smb),
    smbGrouped: state.smbGrouped === true,
    passwords: normalizePasswords(state.passwords)
  };
}

function emptyState() {
  return { seeded: false, groups: [], hostGroup: {}, favorites: {}, settings: { ...DEFAULT_SETTINGS }, collapsed: [], order: {}, smb: [], smbGrouped: false, passwords: [] };
}

function makeStateError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function isValidGroupName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 40 && !CONTROL_CHARS_RE.test(name) && name !== '__proto__';
}

function validateGroupName(name) {
  if (!isValidGroupName(name)) {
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
  if (CONTROL_CHARS_RE.test(p) || p.includes('\\')) return null;
  if (!p.startsWith('/')) return null;
  const parts = p.split('/');
  if (parts.includes('..')) return null;
  const normalized = path.posix.normalize(p);
  if (normalized.length > 1 && normalized.endsWith('/')) {
    return normalized.slice(0, -1);
  }
  return normalized;
}

// Übernimmt gültige, nicht leere defaultPath-Einträge (Alt-Format) als Favoriten.
function mergeLegacyDefaultPaths(rawFavorites, rawDefaultPath) {
  const merged = normalizeFavorites(rawFavorites);
  if (isPlainObject(rawDefaultPath)) {
    for (const [alias, p] of Object.entries(rawDefaultPath)) {
      if (alias === '__proto__') continue;
      const normalized = normalizeRemotePath(p);
      if (typeof normalized !== 'string' || normalized === '') continue;
      const key = findKeyInsensitive(merged, alias) ?? alias;
      merged[key] = [...(Object.hasOwn(merged, key) ? merged[key] : []), normalized];
    }
  }
  return normalizeFavorites(merged);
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
      groups: Array.isArray(parsed.groups) ? parsed.groups.filter((g) => typeof g === 'string' && g !== '' && g !== '__proto__') : [],
      hostGroup: parsed.hostGroup && typeof parsed.hostGroup === 'object' ? { ...parsed.hostGroup } : {},
      favorites: mergeLegacyDefaultPaths(parsed.favorites, parsed.defaultPath),
      settings: normalizeSettings(parsed.settings),
      collapsed: normalizeCollapsed(parsed.collapsed),
      order: normalizeOrder(parsed.order),
      smb: normalizeSmbServers(parsed.smb),
      smbGrouped: parsed.smbGrouped === true,
      passwords: normalizePasswords(parsed.passwords)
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
    ...carry(state)
  };
}

function pruneOrder(order, allowedLower, groups) {
  const out = {};
  for (const [group, list] of Object.entries(order)) {
    if (group !== '' && !groups.includes(group)) continue;
    const kept = list.filter((a) => allowedLower.has(a.toLowerCase()));
    if (kept.length > 0) out[group] = kept;
  }
  return out;
}

/**
 * Entfernt Einträge für Aliase, die nicht mehr in der SSH-Konfiguration stehen; Schlüssel `smb:<host>` bleiben nur für gespeicherte SMB-Server erhalten.
 */
export function pruneState(state, aliases) {
  const carriedSmb = normalizeSmbServers(state.smb);
  // smb:-Schlüssel gelten nur für gespeicherte SMB-Server, alle übrigen Schlüssel für SSH-Aliase.
  const allowed = new Set([
    ...aliases.map((a) => a.toLowerCase()).filter((a) => !a.startsWith('smb:')),
    ...carriedSmb.map((s) => smbKey(s.host))
  ]);
  const hostGroup = {};
  for (const [k, v] of Object.entries(state.hostGroup)) {
    if (allowed.has(k.toLowerCase())) hostGroup[k] = v;
  }
  const carried = carry(state);
  const favorites = {};
  for (const [k, v] of Object.entries(carried.favorites)) {
    if (allowed.has(k.toLowerCase())) favorites[k] = v;
  }
  return {
    seeded: state.seeded,
    groups: [...state.groups],
    hostGroup,
    favorites,
    settings: carried.settings,
    collapsed: carried.collapsed.filter((n) => n === '' || state.groups.includes(n)),
    order: pruneOrder(carried.order, allowed, state.groups),
    smb: carried.smb,
    smbGrouped: carried.smbGrouped,
    passwords: normalizePasswords(state.passwords).filter((k) => allowed.has(k))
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
  const order = {};
  for (const [k, v] of Object.entries(normalizeOrder(state.order))) {
    if (k === oldName) order[newName] = v;
    else if (k !== newName) order[k] = v;
  }
  return {
    ...state,
    groups,
    hostGroup,
    ...carry(state),
    collapsed: normalizeCollapsed(state.collapsed).map((n) => (n === oldName ? newName : n)),
    order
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
    ...carry(state),
    collapsed: normalizeCollapsed(state.collapsed).filter((n) => n !== name),
    order: Object.fromEntries(Object.entries(normalizeOrder(state.order)).filter(([k]) => k !== name))
  };
}

/**
 * Übernimmt eine Anordnung (Gruppenreihenfolge, Zuordnung und Serverreihenfolge je Gruppe).
 * layout: [{ name, hosts }], name '' = Ohne Gruppe.
 */
export function applyLayout(state, layout, knownAliases) {
  const invalid = (msg) => makeStateError('INVALID', msg);
  if (!Array.isArray(layout)) throw invalid('Ungültige Anordnung.');
  const names = new Set();
  const seenAliases = new Set();
  for (const entry of layout) {
    if (!isPlainObject(entry) || typeof entry.name !== 'string' || !Array.isArray(entry.hosts)) {
      throw invalid('Ungültiger Eintrag in der Anordnung.');
    }
    // Bestehende Gruppen (auch aus Altdaten mit langem Namen) bleiben gültig; nur neue Namen werden streng geprüft.
    if (entry.name !== '' && !state.groups.includes(entry.name)) validateGroupName(entry.name);
    if (entry.name === '__proto__' || names.has(entry.name)) throw invalid('Ungültiger Gruppenname.');
    names.add(entry.name);
    for (const alias of entry.hosts) {
      if (typeof alias !== 'string' || alias === '' || alias === '__proto__' || seenAliases.has(alias.toLowerCase())) {
        throw invalid('Ungültiger Alias in der Anordnung.');
      }
      seenAliases.add(alias.toLowerCase());
    }
  }
  // Eine leere Samba (kein bekannter Alias zugeordnet) fehlt in einer aus der Ansicht erzeugten Anordnung und darf fehlen.
  const sambaOmitted =
    state.groups.includes(SMB_DEFAULT_GROUP) &&
    !names.has(SMB_DEFAULT_GROUP) &&
    !knownAliases.some((a) => {
      const key = findKeyInsensitive(state.hostGroup, a);
      return key !== undefined && state.hostGroup[key] === SMB_DEFAULT_GROUP;
    });
  const required = sambaOmitted ? state.groups.filter((g) => g !== SMB_DEFAULT_GROUP) : state.groups;
  const named = [...names].filter((n) => n !== '');
  if (named.length !== required.length || !required.every((g) => names.has(g))) {
    throw makeStateError('LAYOUT_STALE', 'Die Gruppen haben sich geändert.');
  }

  const canonical = new Map(knownAliases.map((a) => [a.toLowerCase(), a]));
  const requested = new Set();
  const order = {};
  const hostGroup = {};
  for (const [k, v] of Object.entries(state.hostGroup)) {
    if (!seenAliases.has(k.toLowerCase())) hostGroup[k] = v;
  }
  for (const entry of layout) {
    const aliases = [];
    for (const raw of entry.hosts) {
      const alias = canonical.get(raw.toLowerCase());
      if (alias === undefined) continue;
      aliases.push(alias);
      requested.add(alias.toLowerCase());
      if (entry.name !== '') hostGroup[alias] = entry.name;
    }
    if (aliases.length > 0) order[entry.name] = aliases;
  }

  // Fehlende bekannte Aliase behalten Gruppe und relative Reihenfolge und stehen hinter den übergebenen.
  const previous = normalizeOrder(state.order);
  const missingByGroup = new Map();
  for (const alias of canonical.values()) {
    if (requested.has(alias.toLowerCase())) continue;
    const key = findKeyInsensitive(state.hostGroup, alias);
    const current = key !== undefined && state.groups.includes(state.hostGroup[key]) ? state.hostGroup[key] : '';
    if (!missingByGroup.has(current)) missingByGroup.set(current, []);
    missingByGroup.get(current).push(alias);
  }
  for (const [group, missing] of missingByGroup) {
    const rank = new Map();
    if (Object.hasOwn(previous, group)) previous[group].forEach((a, i) => rank.set(a.toLowerCase(), i));
    missing.sort((a, b) => {
      const ra = rank.get(a.toLowerCase());
      const rb = rank.get(b.toLowerCase());
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return a.replace(/^smb:/i, '').localeCompare(b.replace(/^smb:/i, ''), 'de');
    });
    order[group] = [...(Object.hasOwn(order, group) ? order[group] : []), ...missing];
  }

  const groups = layout.filter((e) => e.name !== '').map((e) => e.name);
  if (sambaOmitted) groups.splice(Math.min(state.groups.indexOf(SMB_DEFAULT_GROUP), groups.length), 0, SMB_DEFAULT_GROUP);

  return {
    ...state,
    groups,
    hostGroup,
    ...carry(state),
    order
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
    ...carry(state)
  };
}

export function setFavorite(state, alias, rawPath, favorite) {
  if (typeof alias !== 'string' || alias === '' || alias === '__proto__') {
    throw makeStateError('INVALID', 'Ungültiger Alias.');
  }
  const normalized = normalizeRemotePath(rawPath);
  if (typeof normalized !== 'string' || normalized === '') {
    throw makeStateError('INVALID', 'Ungültiger Favoritenpfad.');
  }
  if (typeof favorite !== 'boolean') {
    throw makeStateError('INVALID', 'Ungültiger Favoritenwert.');
  }
  const favorites = normalizeFavorites(state.favorites);
  const key = findKeyInsensitive(favorites, alias) ?? alias;
  const list = new Set(Object.hasOwn(favorites, key) ? favorites[key] : []);
  if (favorite) list.add(normalized);
  else list.delete(normalized);
  delete favorites[key];
  if (list.size > 0) favorites[key] = [...list];
  return {
    ...state,
    groups: [...state.groups],
    hostGroup: { ...state.hostGroup },
    ...carry({ ...state, favorites })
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
    ...carry(state),
    settings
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
    ...carry(state),
    collapsed: collapsed ? [...rest, name] : rest
  };
}

export function addSmbServer(state, { host, user = '', domain = '' } = {}) {
  if (!isValidHost(host) || !isValidCredField(user) || !isValidCredField(domain)) {
    throw makeStateError('INVALID', 'Ungültige SMB-Serverdaten.');
  }
  const smb = normalizeSmbServers(state.smb);
  if (smb.some((s) => s.host.toLowerCase() === host.toLowerCase())) {
    throw makeStateError('DUPLICATE', `SMB-Server "${host}" existiert bereits.`);
  }
  const key = smbKey(host);
  const groups = [...state.groups];
  const hostGroup = { ...state.hostGroup };
  if (findKeyInsensitive(hostGroup, key) === undefined) {
    if (!groups.includes(SMB_DEFAULT_GROUP)) groups.push(SMB_DEFAULT_GROUP);
    hostGroup[key] = SMB_DEFAULT_GROUP;
  }
  return { ...state, ...carry(state), groups, hostGroup, smb: [...smb, { host, user, domain, favorites: [] }] };
}

export function updateSmbServer(state, host, { user = '', domain = '' } = {}) {
  const smb = normalizeSmbServers(state.smb);
  const index = typeof host === 'string' ? smb.findIndex((s) => s.host.toLowerCase() === host.toLowerCase()) : -1;
  if (index < 0) {
    throw makeStateError('UNKNOWN_SERVER', `Unbekannter SMB-Server "${host}".`);
  }
  if (!isValidCredField(user) || !isValidCredField(domain)) {
    throw makeStateError('INVALID', 'Ungültige SMB-Serverdaten.');
  }
  return { ...state, ...carry(state), smb: smb.map((s, i) => (i === index ? { host: s.host, user, domain, favorites: s.favorites } : s)) };
}

export function removeSmbServer(state, host) {
  const smb = normalizeSmbServers(state.smb);
  const index = typeof host === 'string' ? smb.findIndex((s) => s.host.toLowerCase() === host.toLowerCase()) : -1;
  if (index < 0) {
    throw makeStateError('UNKNOWN_SERVER', `Unbekannter SMB-Server "${host}".`);
  }
  const key = smbKey(smb[index].host);
  const hostGroup = {};
  for (const [k, v] of Object.entries(state.hostGroup)) {
    if (k.toLowerCase() !== key) hostGroup[k] = v;
  }
  const order = {};
  for (const [group, list] of Object.entries(normalizeOrder(state.order))) {
    const kept = list.filter((a) => a.toLowerCase() !== key);
    if (kept.length > 0) order[group] = kept;
  }
  const removedKey = smbKey(smb[index].host);
  const passwords = normalizePasswords(state.passwords).filter((k) => k !== removedKey);
  return { ...state, ...carry(state), hostGroup, order, smb: smb.filter((_, i) => i !== index), passwords };
}

export function setSmbFavorite(state, host, share, favorite) {
  const smb = normalizeSmbServers(state.smb);
  const index = typeof host === 'string' ? smb.findIndex((s) => s.host.toLowerCase() === host.toLowerCase()) : -1;
  if (index < 0) {
    throw makeStateError('UNKNOWN_SERVER', `Unbekannter SMB-Server "${host}".`);
  }
  if (!isValidShare(share) || typeof favorite !== 'boolean') {
    throw makeStateError('INVALID', 'Ungültiger Favorit.');
  }
  const rest = smb[index].favorites.filter((f) => f.toLowerCase() !== share.toLowerCase());
  const list = favorite ? [...rest, smb[index].favorites.find((f) => f.toLowerCase() === share.toLowerCase()) ?? share] : rest;
  // Durch die Normalisierung sofort sortiert und bereinigt.
  const [updated] = normalizeSmbServers([{ ...smb[index], favorites: list }]);
  return { ...state, ...carry(state), smb: smb.map((s, i) => (i === index ? updated : s)) };
}

/**
 * Einmalige Migration: SMB-Server ohne Gruppenzuordnung kommen in die Gruppe Samba.
 */
export function migrateSmbGroups(state) {
  if (state.smbGrouped === true) return state;
  const smb = normalizeSmbServers(state.smb);
  const groups = [...state.groups];
  const hostGroup = { ...state.hostGroup };
  for (const server of smb) {
    const key = smbKey(server.host);
    if (findKeyInsensitive(hostGroup, key) !== undefined) continue;
    if (!groups.includes(SMB_DEFAULT_GROUP)) groups.push(SMB_DEFAULT_GROUP);
    hostGroup[key] = SMB_DEFAULT_GROUP;
  }
  return { ...state, ...carry(state), groups, hostGroup, smb, smbGrouped: true };
}

/**
 * Erzeugt das gruppierte Ansichtsmodell für die Oberfläche.
 */
export function buildView(hosts, state, mounted, smbHosts = []) {
  const mountMap = new Map();
  for (const m of mounted) {
    mountMap.set(m.alias.toLowerCase(), m);
  }

  const favorites = normalizeFavorites(state.favorites);
  const passwordSet = new Set(normalizePasswords(state.passwords));
  const groupSet = new Set(state.groups);
  const buckets = new Map();
  for (const g of state.groups) {
    buckets.set(g, []);
  }
  const ungrouped = [];

  for (const host of [...hosts, ...smbHosts]) {
    const groupKey = findKeyInsensitive(state.hostGroup, host.alias);
    const groupName = groupKey !== undefined ? state.hostGroup[groupKey] : '';
    const favKey = findKeyInsensitive(favorites, host.alias);
    const mount = mountMap.get(host.alias.toLowerCase());

    const inGroup = Boolean(groupName) && groupSet.has(groupName);
    // SMB-Server bringen mounted und favorites selbst mit.
    const viewEntry = host.kind === 'smb-server'
      ? { ...host, group: inGroup ? groupName : '', hasPassword: passwordSet.has(passwordKey('smb', host.host)) }
      : {
          ...host,
          group: inGroup ? groupName : '',
          mounted: Boolean(mount),
          ...(mount ? { mountpoint: mount.mountpoint } : {}),
          favorites: favKey !== undefined ? [...favorites[favKey]] : [],
          hasPassword: passwordSet.has(passwordKey('ssh', host.alias))
        };

    if (inGroup) {
      buckets.get(groupName).push(viewEntry);
    } else {
      ungrouped.push(viewEntry);
    }
  }

  const order = normalizeOrder(state.order);
  // SMB-Server sortieren nach Hostnamen, nicht nach dem Schlüssel »smb:host«.
  const sortName = (h) => (h.kind === 'smb-server' ? h.host : h.alias);
  const sortHosts = (arr, groupName) => {
    const rank = new Map();
    if (Object.hasOwn(order, groupName)) {
      order[groupName].forEach((alias, i) => rank.set(alias.toLowerCase(), i));
    }
    return arr.sort((a, b) => {
      const ra = rank.get(a.alias.toLowerCase());
      const rb = rank.get(b.alias.toLowerCase());
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return sortName(a).localeCompare(sortName(b), 'de');
    });
  };
  const collapsedSet = new Set(normalizeCollapsed(state.collapsed));
  // Eine leere Gruppe Samba wird nicht angezeigt.
  const groups = state.groups
    .map((name) => ({
      name,
      collapsed: collapsedSet.has(name),
      hosts: sortHosts(buckets.get(name), name)
    }))
    .filter((g) => g.name !== SMB_DEFAULT_GROUP || g.hosts.length > 0);

  if (ungrouped.length > 0) {
    groups.push({
      name: '',
      collapsed: collapsedSet.has(''),
      hosts: sortHosts(ungrouped, '')
    });
  }

  return { groups, settings: normalizeSettings(state.settings) };
}

/**
 * Schreibt eine Zustandsdatei im Alt-Format (defaultPath, ohne favorites/codeOpen) einmalig neu.
 * Fehlende oder ungültige Dateien bleiben unberührt (loadState behandelt ungültige weiterhin).
 */
export function migrateStateFile(statePath) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch {
    return false;
  }
  if (!isPlainObject(parsed)) return false;
  const needsMigration =
    Object.hasOwn(parsed, 'defaultPath') ||
    !Object.hasOwn(parsed, 'favorites') ||
    !isPlainObject(parsed.settings) ||
    !Object.hasOwn(parsed.settings, 'codeOpen');
  if (!needsMigration) return false;
  saveState(statePath, loadState(statePath));
  return true;
}
