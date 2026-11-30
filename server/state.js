import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeRemotePath, parseFolderPath } from './paths.js';
import { makeCodedError } from './errors.js';
import { isValidHost, isValidCredField, isValidShare } from './smb.js';

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

export const SMB_DEFAULT_GROUP = 'Samba';

/** Schlüssel eines SMB-Servers in hostGroup und order (wie ein SSH-Alias). */
export function smbKey(host) {
  return `smb:${host.toLowerCase()}`;
}

export const DEFAULT_SETTINGS = Object.freeze({ view: 'columns', buttons: 'both', theme: 'system', codeOpen: 'replace', mountedView: 'compact', recentLimit: 10 });

const SETTING_VALUES = {
  view: ['columns', 'list'],
  buttons: ['both', 'icon', 'text'],
  theme: ['system', 'light', 'dark'],
  codeOpen: ['replace', 'add', 'new'],
  mountedView: ['compact', 'single'],
  recentLimit: [5, 10, 15, 20]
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

/**
 * Normalisiert einen Favoriten- oder Verlaufseintrag: `{ kind: 'ssh', alias }` oder `{ kind: 'smb', host, share }`.
 * Liefert null bei ungültigen Eingaben; `at` wird hier nicht berücksichtigt.
 */
export function normalizeEntry(raw) {
  if (!isPlainObject(raw)) return null;
  if (raw.kind === 'ssh') {
    const a = raw.alias;
    if (typeof a !== 'string' || a.length < 1 || a.length > 255 || CONTROL_CHARS_RE.test(a) || a.includes('/') || a === '__proto__') return null;
    // Ordner-Eintrag (Teilmount): nur gültige Pfade ungleich »/«.
    const folder = parseFolderPath(raw.path);
    if (!folder.ok) return null;
    if (raw.path === undefined) return { kind: 'ssh', alias: a };
    if (folder.path === undefined) return null;
    return { kind: 'ssh', alias: a, path: folder.path };
  }
  if (raw.kind === 'smb') {
    if (!isValidHost(raw.host) || !isValidShare(raw.share)) return null;
    return { kind: 'smb', host: raw.host, share: raw.share };
  }
  return null;
}

/** Vergleichsschlüssel eines Eintrags ohne Beachtung der Schreibweise. */
export function entryKey(entry) {
  if (entry.kind === 'smb') return `smb:${entry.host.toLowerCase()}/${entry.share.toLowerCase()}`;
  return entry.path === undefined ? `ssh:${entry.alias.toLowerCase()}` : `ssh:${entry.alias.toLowerCase()}:${entry.path}`;
}

/** Normalisiert die Favoritenliste: Ungültiges und Doppelte (erster gewinnt) fallen weg, die Reihenfolge bleibt. */
export function normalizePinned(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const entry = normalizeEntry(item);
    if (!entry || seen.has(entryKey(entry))) continue;
    seen.add(entryKey(entry));
    out.push(entry);
  }
  return out;
}

/** Normalisiert den Verlauf: wie die Favoritenliste, zusätzlich mit gültigem `at` und höchstens `limit` Einträgen. */
export function normalizeRecent(raw, limit) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const entry = normalizeEntry(item);
    if (!entry || typeof item.at !== 'string' || !Number.isFinite(Date.parse(item.at)) || seen.has(entryKey(entry))) continue;
    seen.add(entryKey(entry));
    out.push({ ...entry, at: item.at });
    if (out.length >= limit) break;
  }
  return out;
}

// Gespeicherte Freigaben-Favoriten der Altdaten (smb[].favorites) je Server alphabetisch als Favoritenliste.
function legacySmbPinned(rawSmb) {
  if (!Array.isArray(rawSmb)) return [];
  const out = [];
  for (const server of rawSmb) {
    if (!isPlainObject(server) || !Array.isArray(server.favorites)) continue;
    const shares = server.favorites.filter((n) => typeof n === 'string').sort((a, b) => a.localeCompare(b, 'de'));
    for (const share of shares) out.push({ kind: 'smb', host: server.host, share });
  }
  return out;
}

/**
 * Normalisiert SMB-Server: nur gültige Hosts, ohne Doppelte (ohne Beachtung der Schreibweise),
 * Benutzer und Domain mit Voreinstellung ''; die Reihenfolge bleibt erhalten. Passwörter gehören nie in den Zustand.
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
      domain: isValidCredField(entry.domain) ? entry.domain : ''
    });
  }
  return out;
}

/** Sucht den gemerkten SMB-Server zu einem Host (ohne Beachtung der Schreibweise). */
export function findSmbServer(list, host) {
  if (typeof host !== 'string' || !host) return undefined;
  const lower = host.toLowerCase();
  return list.find((s) => s.host.toLowerCase() === lower);
}

// Passwort-Merkzeichen: eindeutige, kleingeschriebene Schlüssel der Form `smb:<host>` oder `<alias>`.
function normalizePasswords(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((k) => typeof k === 'string' && k.length > 0).map((k) => k.toLowerCase()))];
}

/** Erstellt den Passwort-Schlüssel für einen SSH-Alias (`kind === 'ssh'`) oder SMB-Server (`kind === 'smb'`). */
export function passwordKey(kind, hostOrAlias) {
  if (kind === 'smb') return smbKey(hostOrAlias);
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

/**
 * Feldtabelle des gespeicherten Zustands: je Feld eine Funktion (Rohwert, Kontext) → normalisierter Wert.
 * Ein neues Feld wird nur hier eingetragen und erscheint dann in emptyState, loadState und nach jeder Mutation.
 * Der Kontext enthält die bereits normalisierten Einstellungen (der Verlauf braucht `recentLimit`).
 */
export const STATE_FIELDS = {
  seeded: (raw) => Boolean(raw),
  groups: (raw) => (Array.isArray(raw) ? raw.filter((g) => typeof g === 'string' && g !== '' && g !== '__proto__') : []),
  hostGroup: (raw) => (raw && typeof raw === 'object' ? { ...raw } : {}),
  favorites: normalizeFavorites,
  pinned: normalizePinned,
  persistent: normalizePinned,
  recent: (raw, ctx) => normalizeRecent(raw, ctx.settings.recentLimit),
  settings: (_raw, ctx) => ctx.settings,
  collapsed: normalizeCollapsed,
  order: normalizeOrder,
  smb: normalizeSmbServers,
  smbGrouped: (raw) => raw === true,
  passwords: normalizePasswords
};

// Felder, die Mutationen nicht neu berechnen, sondern selbst setzen.
const GROUP_FIELDS = ['seeded', 'groups', 'hostGroup'];

/** Normalisiert einen Rohzustand (z. B. aus state.json) feldweise über STATE_FIELDS; Fehlendes wird zur Voreinstellung. */
export function normalizeState(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const ctx = { settings: normalizeSettings(src.settings) };
  const out = {};
  for (const [field, normalize] of Object.entries(STATE_FIELDS)) {
    out[field] = normalize(src[field], ctx);
  }
  return out;
}

// Übernimmt alle Felder außer Gruppenfeldern als normalisierte Kopien; fehlende Teile wie Voreinstellungen behandeln.
function carry(state) {
  const out = normalizeState(state);
  for (const field of GROUP_FIELDS) delete out[field];
  return out;
}

export function emptyState() {
  return normalizeState({});
}

/** Die drei Eintragslisten des Zustands (Gleichheit nach entryKey). */
export const ENTRY_LISTS = ['pinned', 'persistent', 'recent'];

/** Behält in allen Eintragslisten nur Einträge, für die das Prädikat wahr ist; gibt einen neuen Zustand zurück. */
export function filterEntries(state, predicate) {
  const out = { ...state };
  for (const list of ENTRY_LISTS) out[list] = state[list].filter(predicate);
  return out;
}

/**
 * Nimmt einen bereits normalisierten Eintrag in eine Liste (pinned/persistent) auf oder entfernt ihn (neu ans Ende).
 * Ordner-Einträge (path gesetzt) lehnt die Funktion ab, außer allowFolder ist wahr.
 */
export function setEntryMembership(state, list, entry, on, { allowFolder = false } = {}) {
  if (!allowFolder && entry.path !== undefined) {
    throw makeCodedError('INVALID', 'Ordner lassen sich nicht anheften.');
  }
  const key = entryKey(entry);
  const rest = normalizePinned(state[list]).filter((e) => entryKey(e) !== key);
  return { ...state, ...carry(state), [list]: on ? [...rest, entry] : rest };
}

function isValidGroupName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 40 && !CONTROL_CHARS_RE.test(name) && name !== '__proto__';
}

function validateGroupName(name) {
  if (!isValidGroupName(name)) {
    throw makeCodedError('INVALID', 'Ungültiger Gruppenname.');
  }
}

function findKeyInsensitive(obj, alias) {
  const lower = alias.toLowerCase();
  return Object.keys(obj).find((k) => k.toLowerCase() === lower);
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
    // Migrationen der Altdaten bereiten die Rohdaten vor; die Feldtabelle normalisiert danach alles einheitlich.
    return normalizeState({
      ...parsed,
      // Ohne pinned: Freigaben-Favoriten der Altdaten einmalig übernehmen (Serverreihenfolge, je Server alphabetisch).
      pinned: Object.hasOwn(parsed, 'pinned') ? parsed.pinned : legacySmbPinned(parsed.smb),
      favorites: mergeLegacyDefaultPaths(parsed.favorites, parsed.defaultPath)
    });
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
  // Einträge gehören nur zu bekannten SSH-Aliasen und gespeicherten SMB-Servern.
  const known = (e) => (e.kind === 'ssh' ? allowed.has(e.alias.toLowerCase()) : allowed.has(smbKey(e.host)));
  return {
    seeded: state.seeded,
    groups: [...state.groups],
    hostGroup,
    ...filterEntries(carried, known),
    favorites,
    collapsed: carried.collapsed.filter((n) => n === '' || state.groups.includes(n)),
    order: pruneOrder(carried.order, allowed, state.groups),
    passwords: carried.passwords.filter((k) => allowed.has(k))
  };
}

export function createGroup(state, name) {
  validateGroupName(name);
  if (state.groups.includes(name)) {
    throw makeCodedError('DUPLICATE', `Gruppe "${name}" existiert bereits.`);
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
    throw makeCodedError('UNKNOWN_GROUP', `Unbekannte Gruppe "${oldName}".`);
  }
  validateGroupName(newName);
  if (newName !== oldName && state.groups.includes(newName)) {
    throw makeCodedError('DUPLICATE', `Gruppe "${newName}" existiert bereits.`);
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
    throw makeCodedError('UNKNOWN_GROUP', `Unbekannte Gruppe "${name}".`);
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
  const invalid = (msg) => makeCodedError('INVALID', msg);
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
    throw makeCodedError('LAYOUT_STALE', 'Die Gruppen haben sich geändert.');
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
    throw makeCodedError('UNKNOWN_GROUP', `Unbekannte Gruppe "${group}".`);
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
    throw makeCodedError('INVALID', 'Ungültiger Alias.');
  }
  const normalized = normalizeRemotePath(rawPath);
  if (typeof normalized !== 'string' || normalized === '') {
    throw makeCodedError('INVALID', 'Ungültiger Favoritenpfad.');
  }
  if (typeof favorite !== 'boolean') {
    throw makeCodedError('INVALID', 'Ungültiger Favoritenwert.');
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
    throw makeCodedError('INVALID', 'Ungültige Einstellungen.');
  }
  const settings = normalizeSettings(state.settings);
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(SETTING_VALUES, key) || !SETTING_VALUES[key].includes(value)) {
      throw makeCodedError('INVALID', `Ungültige Einstellung "${key}".`);
    }
    settings[key] = value;
  }
  return {
    ...state,
    groups: [...state.groups],
    hostGroup: { ...state.hostGroup },
    ...carry(state),
    recent: normalizeRecent(state.recent, settings.recentLimit),
    settings
  };
}

export function setGroupCollapsed(state, name, collapsed) {
  if (typeof name !== 'string') {
    throw makeCodedError('INVALID', 'Ungültiger Gruppenname.');
  }
  if (name !== '' && !state.groups.includes(name)) {
    throw makeCodedError('UNKNOWN_GROUP', `Unbekannte Gruppe "${name}".`);
  }
  if (typeof collapsed !== 'boolean') {
    throw makeCodedError('INVALID', 'Ungültiger Klappzustand.');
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
    throw makeCodedError('INVALID', 'Ungültige SMB-Serverdaten.');
  }
  const smb = normalizeSmbServers(state.smb);
  if (smb.some((s) => s.host.toLowerCase() === host.toLowerCase())) {
    throw makeCodedError('DUPLICATE', `SMB-Server "${host}" existiert bereits.`);
  }
  const key = smbKey(host);
  const groups = [...state.groups];
  const hostGroup = { ...state.hostGroup };
  if (findKeyInsensitive(hostGroup, key) === undefined) {
    if (!groups.includes(SMB_DEFAULT_GROUP)) groups.push(SMB_DEFAULT_GROUP);
    hostGroup[key] = SMB_DEFAULT_GROUP;
  }
  return { ...state, ...carry(state), groups, hostGroup, smb: [...smb, { host, user, domain }] };
}

export function updateSmbServer(state, host, { user = '', domain = '' } = {}) {
  const smb = normalizeSmbServers(state.smb);
  const index = typeof host === 'string' ? smb.findIndex((s) => s.host.toLowerCase() === host.toLowerCase()) : -1;
  if (index < 0) {
    throw makeCodedError('UNKNOWN_SERVER', `Unbekannter SMB-Server "${host}".`);
  }
  if (!isValidCredField(user) || !isValidCredField(domain)) {
    throw makeCodedError('INVALID', 'Ungültige SMB-Serverdaten.');
  }
  return { ...state, ...carry(state), smb: smb.map((s, i) => (i === index ? { host: s.host, user, domain } : s)) };
}

export function removeSmbServer(state, host) {
  const smb = normalizeSmbServers(state.smb);
  const index = typeof host === 'string' ? smb.findIndex((s) => s.host.toLowerCase() === host.toLowerCase()) : -1;
  if (index < 0) {
    throw makeCodedError('UNKNOWN_SERVER', `Unbekannter SMB-Server "${host}".`);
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
  const passwords = normalizePasswords(state.passwords).filter((k) => k !== key);
  const ofServer = (e) => e.kind === 'smb' && smbKey(e.host) === key;
  const carried = carry(state);
  return {
    ...state,
    ...filterEntries(carried, (e) => !ofServer(e)),
    hostGroup,
    order,
    smb: smb.filter((_, i) => i !== index),
    passwords
  };
}

/** Setzt oder entfernt einen Favoriten (neu ans Ende, Gleichheit nach entryKey); gibt einen neuen Zustand zurück. */
export function setPinned(state, entry, pinned) {
  const normalized = normalizeEntry(entry);
  if (!normalized || typeof pinned !== 'boolean') {
    throw makeCodedError('INVALID', 'Ungültiger Favorit.');
  }
  return setEntryMembership(state, 'pinned', normalized, pinned);
}

/** Markiert einen Eintrag als dauerhaft (beim Login automatisch eingehängt) oder hebt das auf; neu ans Ende, Gleichheit nach entryKey. */
export function setPersistent(state, entry, persistent) {
  const normalized = normalizeEntry(entry);
  if (!normalized || typeof persistent !== 'boolean') {
    throw makeCodedError('INVALID', 'Ungültiger Eintrag.');
  }
  return setEntryMembership(state, 'persistent', normalized, persistent, { allowFolder: true });
}

/** Übernimmt eine neue Reihenfolge der Favoriten; die Menge muss (nach entryKey) die aktuelle sein. */
export function setPinnedOrder(state, entries) {
  if (!Array.isArray(entries)) throw makeCodedError('INVALID', 'Ungültige Reihenfolge.');
  const current = normalizePinned(state.pinned);
  const byKey = new Map(current.map((e) => [entryKey(e), e]));
  const ordered = [];
  const seen = new Set();
  for (const raw of entries) {
    const normalized = normalizeEntry(raw);
    if (!normalized) throw makeCodedError('INVALID', 'Ungültiger Eintrag in der Reihenfolge.');
    const key = entryKey(normalized);
    if (!byKey.has(key) || seen.has(key)) throw makeCodedError('PINNED_STALE', 'Die Favoriten haben sich geändert.');
    seen.add(key);
    ordered.push(byKey.get(key));
  }
  if (ordered.length !== current.length) throw makeCodedError('PINNED_STALE', 'Die Favoriten haben sich geändert.');
  return { ...state, ...carry(state), pinned: ordered };
}

/** Stellt einen Eintrag an den Anfang des Verlaufs (Doppelte entfernt) und kürzt auf recentLimit. */
export function recordRecent(state, entry, at) {
  const normalized = normalizeEntry(entry);
  if (!normalized || !Number.isFinite(Date.parse(at))) {
    throw makeCodedError('INVALID', 'Ungültiger Verlaufseintrag.');
  }
  const carried = carry(state);
  const key = entryKey(normalized);
  const rest = carried.recent.filter((e) => entryKey(e) !== key);
  const recent = [{ ...normalized, at }, ...rest].slice(0, carried.settings.recentLimit);
  return { ...state, ...carried, recent };
}

/** Entfernt einen Eintrag aus dem Verlauf. */
export function removeRecent(state, entry) {
  const normalized = normalizeEntry(entry);
  if (!normalized) throw makeCodedError('INVALID', 'Ungültiger Verlaufseintrag.');
  const carried = carry(state);
  const key = entryKey(normalized);
  return { ...state, ...carried, recent: carried.recent.filter((e) => entryKey(e) !== key) };
}

/** Leert den Verlauf. */
export function clearRecent(state) {
  return { ...state, ...carry(state), recent: [] };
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
  // Ganz-Host-Mount je Alias; Teilmounts (partial) zählen nicht als »eingehängt«, sondern stehen in `mounts`.
  const mountMap = new Map();
  const partialMap = new Map();
  for (const m of mounted) {
    const key = m.alias.toLowerCase();
    if (m.partial) {
      partialMap.set(key, [...(partialMap.get(key) ?? []), { path: m.remotePath, mountpoint: m.mountpoint }]);
    } else {
      mountMap.set(key, m);
    }
  }

  const favorites = normalizeFavorites(state.favorites);
  const pinnedSshKeys = new Set(normalizePinned(state.pinned).filter((e) => e.kind === 'ssh').map(entryKey));
  const persistentEntries = normalizePinned(state.persistent).filter((e) => e.kind === 'ssh');
  const persistentSshKeys = new Set(persistentEntries.filter((e) => e.path === undefined).map(entryKey));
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
    // SMB-Server bringen mounted selbst mit.
    const viewEntry = host.kind === 'smb-server'
      ? { ...host, group: inGroup ? groupName : '', hasPassword: passwordSet.has(passwordKey('smb', host.host)) }
      : {
          ...host,
          kind: 'ssh',
          group: inGroup ? groupName : '',
          mounted: Boolean(mount),
          ...(mount ? { mountpoint: mount.mountpoint } : {}),
          mounts: (partialMap.get(host.alias.toLowerCase()) ?? []).sort((a, b) => a.path.localeCompare(b.path)),
          persistentPaths: persistentEntries
            .filter((e) => e.path !== undefined && e.alias.toLowerCase() === host.alias.toLowerCase())
            .map((e) => e.path),
          favorites: favKey !== undefined ? [...favorites[favKey]] : [],
          pinned: pinnedSshKeys.has(entryKey({ kind: 'ssh', alias: host.alias })),
          persistent: persistentSshKeys.has(entryKey({ kind: 'ssh', alias: host.alias })),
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
 * Schreibt eine Zustandsdatei im Alt-Format (defaultPath, ohne favorites/pinned/codeOpen) einmalig neu.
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
    !Object.hasOwn(parsed, 'pinned') ||
    !isPlainObject(parsed.settings) ||
    !Object.hasOwn(parsed.settings, 'codeOpen');
  if (!needsMigration) return false;
  saveState(statePath, loadState(statePath));
  return true;
}
