import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CONTROL_CHARS_RE, parseFolderPath } from './paths.js';
import { makeCodedError } from './errors.js';
import { isValidHost, isValidCredField, isValidShare } from './smb.js';
import { entryLabel, expandTarget, validateTarget } from './targets.js';

export const SMB_DEFAULT_GROUP = 'Samba';

/** Schlüssel eines SMB-Servers in hostGroup und order (wie ein SSH-Alias). */
export function smbKey(host) {
  return `smb:${host.toLowerCase()}`;
}

const TRAY_SECTION_IDS = ['mounted', 'pinned', 'all'];

export const DEFAULT_TRAY = Object.freeze(TRAY_SECTION_IDS.map((id) => Object.freeze({ kind: 'section', id, visible: true })));

export const DEFAULT_SETTINGS = Object.freeze({ view: 'columns', buttons: 'both', theme: 'system', codeOpen: 'replace', recentLimit: 10, tray: DEFAULT_TRAY });

const SETTING_VALUES = {
  view: ['columns', 'list'],
  buttons: ['both', 'icon', 'text'],
  theme: ['system', 'light', 'dark'],
  codeOpen: ['replace', 'add', 'new'],
  recentLimit: [5, 10, 15, 20]
};

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Normalisiert die Tray-Menü-Liste (geordnet). Vorwärtsverträglich für einen späteren Editor: Einträge mit
 * unbekannter `kind` oder ID bleiben samt allen Feldern an ihrer Stelle erhalten. Bekannte Abschnitte: `visible`
 * ist ein Boolean (Standard `true`), Duplikate entfallen, fehlende werden sichtbar angehängt.
 */
export function normalizeTray(raw) {
  if (!Array.isArray(raw)) return DEFAULT_TRAY.map((e) => ({ ...e }));
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    if (!isPlainObject(entry)) continue;
    if (entry.kind === 'section' && TRAY_SECTION_IDS.includes(entry.id)) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      out.push({ ...entry, visible: typeof entry.visible === 'boolean' ? entry.visible : true });
    } else {
      out.push({ ...entry });
    }
  }
  for (const id of TRAY_SECTION_IDS) {
    if (!seen.has(id)) out.push({ kind: 'section', id, visible: true });
  }
  return out;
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
  out.tray = normalizeTray(src.tray);
  return out;
}

function normalizeCollapsed(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((n) => typeof n === 'string'))];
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
  if (entry.kind === 'smb') {
    return entry.share === undefined ? `smb:${entry.host.toLowerCase()}` : `smb:${entry.host.toLowerCase()}/${entry.share.toLowerCase()}`;
  }
  return entry.path === undefined ? `ssh:${entry.alias.toLowerCase()}` : `ssh:${entry.alias.toLowerCase()}:${entry.path}`;
}

/** Erlaubte Stufen eines Favoriten: Hosts und Server nur 1 (angeheftet), Ordner und Freigaben 1 und 2 (Stufe 2 = nur beim Server). */
function allowedLevels(entry) {
  return entry.path !== undefined || entry.share !== undefined ? [1, 2] : [1];
}

/**
 * Normalisiert einen Favoriten: Eintrag wie `normalizeEntry`, zusätzlich der SMB-Server `{ kind: 'smb', host }`,
 * plus `level` (muss für die Art erlaubt sein). Liefert null bei ungültigen Eingaben.
 */
export function normalizeFavoriteEntry(raw) {
  if (!isPlainObject(raw)) return null;
  const entry = raw.kind === 'smb' && raw.share === undefined
    ? (isValidHost(raw.host) ? { kind: 'smb', host: raw.host } : null)
    : normalizeEntry(raw);
  if (!entry || !allowedLevels(entry).includes(raw.level)) return null;
  return { ...entry, level: raw.level };
}

/** Normalisiert die Favoritenliste: Ungültiges und Doppelte (nach entryKey, erster gewinnt) fallen weg, die Reihenfolge bleibt. */
export function normalizeFavorites(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const entry = normalizeFavoriteEntry(item);
    if (!entry || seen.has(entryKey(entry))) continue;
    seen.add(entryKey(entry));
    out.push(entry);
  }
  return out;
}

/** Normalisiert eine Liste von Einträgen (dauerhaft, Verlauf-Basis): Ungültiges und Doppelte (erster gewinnt) fallen weg, die Reihenfolge bleibt. */
// Für Vergleiche ohne echtes Home: beide Seiten mit demselben Platzhalter auflösen.
const PLACEHOLDER_HOME = '/~';
const sameTarget = (a, b) => expandTarget(a, PLACEHOLDER_HOME) === expandTarget(b, PLACEHOLDER_HOME);
// Liegt eines der beiden Ziele im anderen (gleiche Ziele zählt der Aufrufer separat)?
const overlapsTarget = (a, b) => {
  const [x, y] = [expandTarget(a, PLACEHOLDER_HOME), expandTarget(b, PLACEHOLDER_HOME)];
  return x !== null && y !== null && (x.startsWith(`${y}/`) || y.startsWith(`${x}/`));
};

/**
 * Normalisiert »Einhängen bei Zugriff« (#15): `idleMinutes` ganzzahlig 1–1440, `followSymlinks` nur bei genau `true`
 * gespeichert (Standard aus). Ungültiges ergibt undefined.
 */
function normalizeOnAccess(raw) {
  if (!isPlainObject(raw) || !Number.isInteger(raw.idleMinutes) || raw.idleMinutes < 1 || raw.idleMinutes > 1440) return undefined;
  return { idleMinutes: raw.idleMinutes, ...(raw.followSymlinks === true ? { followSymlinks: true } : {}) };
}

/**
 * Normalisiert die eigenen Mount-Ziele (#9): Eintrag wie `normalizeEntry` plus `target` (gespeicherte Form, muss sich
 * auflösen lassen) und `shared: true` nur bei SSH. Doppelte nach entryKey fallen weg, der erste bleibt. Ob ein Ziel
 * im Home liegt, prüft erst die Route (die Normalisierung kennt das Home nicht). `onAccess` (#15) gilt nur bei SSH mit
 * `shared: true`.
 */
export function normalizeTargets(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const entry = normalizeEntry(item);
    if (!entry || seen.has(entryKey(entry))) continue;
    if (expandTarget(item.target, PLACEHOLDER_HOME) === null) continue;
    seen.add(entryKey(entry));
    const shared = entry.kind === 'ssh' && item.shared === true;
    const onAccess = shared ? normalizeOnAccess(item.onAccess) : undefined;
    out.push({ ...entry, target: item.target, ...(shared ? { shared: true } : {}), ...(onAccess ? { onAccess } : {}) });
  }
  return out;
}

/**
 * Setzt (`stored` als bereits geprüfte, gespeicherte Form) oder entfernt (`null`) das eigene Ziel eines Eintrags.
 * Ein Ziel, das ein anderer Eintrag schon hat, ergibt CONFLICT; der Haken `shared` ist nur bei SSH erlaubt.
 * Mit `onAccess` (#15, Einhängen bei Zugriff) wird `shared` immer gesetzt und ein ⚓ desselben Eintrags entfällt.
 */
export function setTarget(state, entry, stored, { shared = false, onAccess = null } = {}) {
  if ((shared || onAccess) && entry.kind !== 'ssh') {
    throw makeCodedError('INVALID', 'Freigabe für andere gibt es nur bei SSH.');
  }
  const access = onAccess ? normalizeOnAccess(onAccess) : undefined;
  if (onAccess && (!access || stored === null)) {
    throw makeCodedError('INVALID', 'Einhängen bei Zugriff braucht ein Ziel und 1–1440 Minuten.');
  }
  const key = entryKey(entry);
  const rest = normalizeTargets(state.targets).filter((t) => entryKey(t) !== key);
  if (stored === null) return { ...state, ...carry(state), targets: rest };
  const other = rest.find((t) => sameTarget(t.target, stored));
  if (other) {
    // field: der Dialog »Ziel ändern« zeigt den Fehler unter dem Pfadfeld.
    throw Object.assign(makeCodedError('CONFLICT', `Ziel ist schon vergeben an ${entryLabel(other)}.`), { field: 'target' });
  }
  // Verschachtelte Ziele (eines enthält das andere) würden Ordner und Links in einen fremden Mount legen.
  const overlapping = rest.find((t) => overlapsTarget(t.target, stored));
  if (overlapping) {
    throw Object.assign(makeCodedError('INVALID', `Ziel überschneidet sich mit dem Ziel von ${entryLabel(overlapping)}.`), { field: 'target' });
  }
  const next = { ...entry, target: stored, ...(shared || access ? { shared: true } : {}), ...(access ? { onAccess: access } : {}) };
  const updated = { ...state, ...carry(state), targets: [...rest, next] };
  // Bei Zugriff und beim Login einhängen schließen sich aus.
  return access ? setEntryMembership(updated, 'persistent', normalizeEntry(entry), false, { allowFolder: true }) : updated;
}

/** Eigenes Ziel eines Eintrags (Schreibweise des Alias egal) oder undefined. */
export function findTarget(state, entry) {
  const normalized = normalizeEntry(entry);
  if (!normalized) return undefined;
  const key = entryKey(normalized);
  const found = normalizeTargets(state.targets).find((t) => entryKey(t) === key);
  return found ? { target: found.target, shared: found.shared === true, ...(found.onAccess ? { onAccess: found.onAccess } : {}) } : undefined;
}

// Einhängen bei Zugriff nach außen: followSymlinks immer als Boolean.
const onAccessOut = (o) => ({ idleMinutes: o.idleMinutes, followSymlinks: o.followSymlinks === true });

/** Einhängen bei Zugriff (#15) eines Eintrags (`{ idleMinutes, followSymlinks }`) oder null. */
export function findOnAccess(state, entry) {
  const found = findTarget(state, entry);
  return found?.onAccess ? onAccessOut(found.onAccess) : null;
}

/** Alle Einträge mit Einhängen bei Zugriff, die der Automount-Dienst wirklich bedient (ohne Nur-Konfiguration-Hosts). */
export function onAccessTargets(state) {
  return normalizeTargets(state?.targets)
    .filter((t) => t.onAccess && !(t.kind === 'ssh' && isConfigOnly(state, t.alias)))
    .map(({ target, onAccess, shared: _shared, ...entry }) => ({ entry, target, ...onAccessOut(onAccess) }));
}

/** Eigenes Ziel als absoluter Pfad für das Einhängen (`{ path, shared, onAccess? }`) oder undefined. */
export function resolveMountTarget(state, entry, home) {
  const found = findTarget(state, entry);
  if (!found || !targetUsable(state, found.target, home)) return undefined;
  return { path: expandTarget(found.target, home), shared: found.shared, ...(found.onAccess ? { onAccess: onAccessOut(found.onAccess) } : {}) };
}

/** Standard-Basisverzeichnis (#8), gespeicherte Form. */
export const DEFAULT_MOUNT_BASE = '~/mnt';

/** Absoluter (lexikalischer) Pfad des Basisverzeichnisses; ungültig oder außerhalb des Home → <home>/mnt. */
export function mountBasePath(state, home) {
  const abs = expandTarget(state?.mountBase ?? DEFAULT_MOUNT_BASE, home);
  const homeDir = path.posix.normalize(home);
  return abs !== null && abs.startsWith(`${homeDir}/`) ? abs : path.posix.join(homeDir, 'mnt');
}

export function setMountBase(state, stored) {
  return { ...state, ...carry(state), mountBase: stored };
}

/** Setzt die alten Basisverzeichnisse eines offenen Umzugs; eine leere Liste entfernt das Feld. */
export function setMountBaseMigration(state, from) {
  const { mountBaseMigration: _old, ...rest } = { ...state, ...carry(state) };
  const list = normalizeMountBaseMigration({ from });
  return list ? { ...rest, mountBaseMigration: list } : rest;
}

// Ein Ziel gilt beim Verwenden nur, wenn es (noch) im Home und nicht im Basisverzeichnis liegt (Review M-3 zu #9).
export function targetUsable(state, stored, home) {
  return validateTarget(stored, { home, base: mountBasePath(state, home) }).ok;
}

/** Ziele für die Oberfläche: wie gespeichert, ungültige mit `invalid: true` (werden beim Verwenden ignoriert). */
export function targetsView(state, home) {
  return normalizeTargets(state.targets).map((t) => {
    const view = { ...t, onAccess: t.onAccess ? onAccessOut(t.onAccess) : null };
    return targetUsable(state, t.target, home) ? view : { ...view, invalid: true };
  });
}

function normalizeMountBase(raw) {
  return typeof raw === 'string' && expandTarget(raw, PLACEHOLDER_HOME) !== null ? raw : undefined;
}

function normalizeMountBaseMigration(raw) {
  if (!isPlainObject(raw) || !Array.isArray(raw.from)) return undefined;
  const from = [...new Set(raw.from.filter((f) => normalizeMountBase(f) !== undefined))];
  return from.length > 0 ? { from } : undefined;
}

/** Eigene SMB-Ziele für createSmb (linkTargets): Map »host/share« (klein) → absoluter Linkpfad. */
export function smbLinkTargets(state, home) {
  const out = new Map();
  for (const t of normalizeTargets(state.targets)) {
    if (t.kind !== 'smb' || !targetUsable(state, t.target, home)) continue;
    const abs = expandTarget(t.target, home);
    if (abs !== null) out.set(`${t.host.toLowerCase()}/${t.share.toLowerCase()}`, abs);
  }
  return out;
}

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

// Eindeutige, kleingeschriebene, nichtleere String-Schlüssel, die `accept` bestehen.
function normalizeKeyList(raw, accept = () => true) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((k) => typeof k === 'string' && k.length > 0 && accept(k)).map((k) => k.toLowerCase()))];
}

// Passwort-Merkzeichen: Schlüssel der Form `smb:<host>` oder `<alias>`.
const normalizePasswords = (raw) => normalizeKeyList(raw);

// Aliase, bei denen VS Code Remote aus ist; fehlt ein Alias, ist es an. Nur SSH-Aliase, nie `smb:`-Schlüssel.
const normalizeNoRemote = (raw) => normalizeKeyList(raw, (k) => !k.startsWith('smb:'));

/** Ist VS Code Remote für den SSH-Alias an (Standard)? Schreibweise egal. */
export function isRemoteEnabled(state, alias) {
  return !normalizeNoRemote(state?.noRemote).includes(alias.toLowerCase());
}

/** Schaltet VS Code Remote für einen SSH-Alias ein oder aus; gibt einen neuen Zustand zurück. */
export function setRemoteEnabled(state, alias, enabled) {
  const others = normalizeNoRemote(state.noRemote).filter((k) => k !== alias.toLowerCase());
  return { ...state, noRemote: normalizeNoRemote(enabled ? others : [...others, alias]) };
}

// Aliase, die als »Nur Konfiguration« gekennzeichnet sind, und Aliase, für die die Vorbelegung schon lief. Nur SSH-Aliase.
const normalizeConfigOnly = (raw) => normalizeKeyList(raw, (k) => !k.startsWith('smb:'));
const normalizePresetChecked = normalizeConfigOnly;

/** Ist der SSH-Alias als »Nur Konfiguration« gekennzeichnet? Schreibweise egal. */
export function isConfigOnly(state, alias) {
  return normalizeConfigOnly(state?.configOnly).includes(alias.toLowerCase());
}

/** Anzahl der Login-Einträge, die der Automount-Dienst wirklich einhängt (ohne Nur-Konfiguration-Hosts, #18). */
export function activePersistentCount(state) {
  return (state?.persistent ?? []).filter((e) => !(e.kind === 'ssh' && isConfigOnly(state, e.alias))).length;
}

/** Anzahl der Einträge, die der Automount-Dienst beim Login bedient: Login-Einhängen plus Einhängen bei Zugriff (#15). */
export function loginRunCount(state) {
  return activePersistentCount(state) + onAccessTargets(state).length;
}

/** Kennzeichnet einen SSH-Alias als »Nur Konfiguration« oder hebt es auf; trägt ihn immer in presetChecked ein. */
export function setConfigOnly(state, alias, flag) {
  const lower = alias.toLowerCase();
  const others = normalizeConfigOnly(state.configOnly).filter((k) => k !== lower);
  return {
    ...state,
    configOnly: normalizeConfigOnly(flag ? [...others, lower] : others),
    presetChecked: normalizePresetChecked([...normalizePresetChecked(state.presetChecked), lower])
  };
}

const CONFIG_ONLY_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org']);

/** Sieht der Host nach einem reinen Konfigurationseintrag aus (Git-Dienst als Alias oder HostName, oder User »git«)? */
export function isConfigOnlyCandidate(host) {
  const target = String(host.hostName ?? host.alias ?? '').toLowerCase();
  if (CONFIG_ONLY_HOSTS.has(String(host.alias ?? '').toLowerCase()) || CONFIG_ONLY_HOSTS.has(target)) return true;
  return typeof host.user === 'string' && host.user.toLowerCase() === 'git';
}

/**
 * Einmalige Vorbelegung: Hosts, die noch nicht in presetChecked stehen (und für die `skip(alias)` falsch ist),
 * kommen dort hinein; Kandidaten werden zusätzlich gekennzeichnet. Rein; gibt einen neuen Zustand zurück.
 */
export function presetConfigOnly(state, hosts, { skip = () => false } = {}) {
  const checked = new Set(normalizePresetChecked(state.presetChecked));
  const configOnly = new Set(normalizeConfigOnly(state.configOnly));
  for (const host of hosts) {
    const lower = host.alias.toLowerCase();
    if (checked.has(lower) || skip(host.alias)) continue;
    checked.add(lower);
    if (isConfigOnlyCandidate(host)) configOnly.add(lower);
  }
  return { ...state, configOnly: normalizeConfigOnly([...configOnly]), presetChecked: normalizePresetChecked([...checked]) };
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
  persistent: normalizePinned,
  targets: normalizeTargets,
  mountBase: normalizeMountBase,
  mountBaseMigration: normalizeMountBaseMigration,
  recent: (raw, ctx) => normalizeRecent(raw, ctx.settings.recentLimit),
  settings: (_raw, ctx) => ctx.settings,
  collapsed: normalizeCollapsed,
  order: normalizeOrder,
  smb: normalizeSmbServers,
  smbGrouped: (raw) => raw === true,
  passwords: normalizePasswords,
  noRemote: normalizeNoRemote,
  configOnly: normalizeConfigOnly,
  presetChecked: normalizePresetChecked
};

// Felder, die Mutationen nicht neu berechnen, sondern selbst setzen.
const GROUP_FIELDS = ['seeded', 'groups', 'hostGroup'];

// Normalisiert die Felder aus STATE_FIELDS außer `skip`; Fehlendes wird zur Voreinstellung.
function normalizeFields(raw, skip = []) {
  const src = isPlainObject(raw) ? raw : {};
  const ctx = { settings: normalizeSettings(src.settings) };
  const out = {};
  for (const [field, normalize] of Object.entries(STATE_FIELDS)) {
    if (skip.includes(field)) continue;
    // Optionale Felder (z. B. mountBase) entfallen, wenn sie nichts enthalten.
    const value = normalize(src[field], ctx);
    if (value !== undefined) out[field] = value;
  }
  return out;
}

/** Normalisiert einen Rohzustand (z. B. aus state.json) feldweise über STATE_FIELDS; Fehlendes wird zur Voreinstellung. */
export function normalizeState(raw) {
  return normalizeFields(raw);
}

// Übernimmt alle Felder außer Gruppenfeldern als normalisierte Kopien; fehlende Teile wie Voreinstellungen behandeln.
function carry(state) {
  return normalizeFields(state, GROUP_FIELDS);
}

export function emptyState() {
  return normalizeState({});
}

/** Die Eintragslisten des Zustands (Gleichheit nach entryKey). */
const ENTRY_LISTS = ['favorites', 'persistent', 'recent', 'targets'];

/** Behält in allen Eintragslisten nur Einträge, für die das Prädikat wahr ist; gibt einen neuen Zustand zurück. */
function filterEntries(state, predicate) {
  const out = { ...state };
  for (const list of ENTRY_LISTS) out[list] = state[list].filter(predicate);
  return out;
}

/**
 * Nimmt einen bereits normalisierten Eintrag in eine Liste (persistent) auf oder entfernt ihn (neu ans Ende).
 * Ordner-Einträge (path gesetzt) lehnt die Funktion ab, außer allowFolder ist wahr.
 */
function setEntryMembership(state, list, entry, on, { allowFolder = false } = {}) {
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
    // Altdaten (pinned, favorites als Objekt, smb[].favorites, defaultPath) fallen bei der Normalisierung einfach weg.
    return normalizeState(parsed);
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
  // Einträge gehören nur zu bekannten SSH-Aliasen und gespeicherten SMB-Servern.
  const known = (e) => (e.kind === 'ssh' ? allowed.has(e.alias.toLowerCase()) : allowed.has(smbKey(e.host)));
  return {
    seeded: state.seeded,
    groups: [...state.groups],
    hostGroup,
    ...filterEntries(carried, known),
    collapsed: carried.collapsed.filter((n) => n === '' || state.groups.includes(n)),
    order: pruneOrder(carried.order, allowed, state.groups),
    passwords: carried.passwords.filter((k) => allowed.has(k)),
    noRemote: carried.noRemote.filter((k) => allowed.has(k)),
    configOnly: carried.configOnly.filter((k) => allowed.has(k)),
    presetChecked: carried.presetChecked.filter((k) => allowed.has(k))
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

// Wie createGroup, aber eine vorhandene Gruppe ist kein Fehler.
export function ensureGroup(state, name) {
  validateGroupName(name);
  return state.groups.includes(name) ? state : createGroup(state, name);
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

/**
 * Setzt die Stufe eines Favoriten: 0 entfernt, 1 heftet an, 2 merkt nur beim Server vor (je nach Art erlaubt, sonst INVALID).
 * Ein neuer Eintrag kommt ans Ende, Pinnen (2 → 1) verschiebt ihn ans Ende, Pin lösen (1 → 2) behält die Position.
 */
export function setFavoriteLevel(state, entry, level) {
  if (![0, 1, 2].includes(level)) throw makeCodedError('INVALID', 'Ungültige Favoritenstufe.');
  const normalized = normalizeFavoriteEntry({ ...entry, level: 1 });
  if (!normalized || (level !== 0 && !allowedLevels(normalized).includes(level))) {
    throw makeCodedError('INVALID', 'Ungültiger Favorit.');
  }
  const key = entryKey(normalized);
  const list = normalizeFavorites(state.favorites);
  const index = list.findIndex((e) => entryKey(e) === key);
  let favorites;
  if (level === 0) {
    favorites = list.filter((e) => entryKey(e) !== key);
  } else if (index < 0) {
    favorites = [...list, { ...normalized, level }];
  } else if (level === 1 && list[index].level === 2) {
    favorites = [...list.filter((e) => entryKey(e) !== key), { ...list[index], level }];
  } else {
    favorites = list.map((e, i) => (i === index ? { ...e, level } : e));
  }
  return { ...state, ...carry(state), favorites };
}

/**
 * Übernimmt eine neue Reihenfolge der Stufe-1-Favoriten (Gleichheit nach entryKey);
 * Stufe-2-Einträge behalten ihre Listenplätze. Weicht die Menge ab, gilt FAVORITES_STALE.
 */
export function setFavoritesOrder(state, entries) {
  if (!Array.isArray(entries)) throw makeCodedError('INVALID', 'Ungültige Reihenfolge.');
  const current = normalizeFavorites(state.favorites);
  const pinned = new Map(current.filter((e) => e.level === 1).map((e) => [entryKey(e), e]));
  const ordered = [];
  const seen = new Set();
  for (const raw of entries) {
    const normalized = normalizeFavoriteEntry({ ...raw, level: 1 });
    if (!normalized) throw makeCodedError('INVALID', 'Ungültiger Eintrag in der Reihenfolge.');
    const key = entryKey(normalized);
    if (!pinned.has(key) || seen.has(key)) throw makeCodedError('FAVORITES_STALE', 'Die gepinnten Einträge haben sich geändert.');
    seen.add(key);
    ordered.push(pinned.get(key));
  }
  if (ordered.length !== pinned.size) throw makeCodedError('FAVORITES_STALE', 'Die gepinnten Einträge haben sich geändert.');
  const queue = [...ordered];
  const favorites = current.map((e) => (e.level === 1 ? queue.shift() : e));
  return { ...state, ...carry(state), favorites };
}

export function setSettings(state, patch) {
  if (!isPlainObject(patch)) {
    throw makeCodedError('INVALID', 'Ungültige Einstellungen.');
  }
  const settings = normalizeSettings(state.settings);
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'tray') {
      if (!Array.isArray(value)) throw makeCodedError('INVALID', 'Ungültige Einstellung "tray".');
      settings.tray = normalizeTray(value);
      continue;
    }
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

// Prüft die SMB-Serverdaten; der Fehler nennt das erste ungültige Feld, damit der Dialog ihn dort zeigt (#15).
function checkSmbServer(host, user, domain) {
  const field = !isValidHost(host) ? 'host' : !isValidCredField(user) ? 'user' : !isValidCredField(domain) ? 'domain' : null;
  if (field) throw Object.assign(makeCodedError('INVALID', 'Ungültige SMB-Serverdaten.'), { field });
}

const smbDuplicate = (host) =>
  Object.assign(makeCodedError('DUPLICATE', `SMB-Server "${host}" existiert bereits.`), { field: 'host' });

export function addSmbServer(state, { host, user = '', domain = '', group = '' } = {}) {
  checkSmbServer(host, user, domain);
  const smb = normalizeSmbServers(state.smb);
  if (findSmbServer(smb, host)) throw smbDuplicate(host);
  const key = smbKey(host);
  if (group !== '') {
    const grouped = setHostGroup(ensureGroup(state, group), key, group);
    return { ...grouped, smb: [...smb, { host, user, domain }] };
  }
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
  const current = findSmbServer(smb, host);
  if (!current) {
    throw makeCodedError('UNKNOWN_SERVER', `Unbekannter SMB-Server "${host}".`);
  }
  if (!isValidCredField(user) || !isValidCredField(domain)) {
    throw makeCodedError('INVALID', 'Ungültige SMB-Serverdaten.');
  }
  return { ...state, ...carry(state), smb: smb.map((s) => (s === current ? { host: s.host, user, domain } : s)) };
}

export function removeSmbServer(state, host) {
  const smb = normalizeSmbServers(state.smb);
  const current = findSmbServer(smb, host);
  if (!current) {
    throw makeCodedError('UNKNOWN_SERVER', `Unbekannter SMB-Server "${host}".`);
  }
  const key = smbKey(current.host);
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
    smb: smb.filter((s) => s !== current),
    passwords
  };
}

/**
 * Schreibt alles um, was der Zustand unter einem Schlüssel gemerkt hat: Einträge in allen Listen (`isOld` erkennt sie,
 * `renamed` liefert die neue Fassung mit allen Zusatzfeldern), Gruppenzuordnung, Reihenfolge und Passwort-Merkzeichen
 * (`oldKey` und `newKey` ohne Beachtung der Schreibweise). Gibt einen neuen Zustand zurück.
 */
function rekey(state, { isOld, renamed, oldKey, newKey }) {
  const carried = carry(state);
  const out = { ...state, groups: [...state.groups], ...carried };
  for (const list of ENTRY_LISTS) out[list] = carried[list].map((e) => (isOld(e) ? renamed(e) : e));
  const oldLower = oldKey.toLowerCase();
  const hostGroup = {};
  for (const [k, v] of Object.entries(state.hostGroup)) {
    if (k.toLowerCase() === oldLower) hostGroup[newKey] = v;
    else hostGroup[k] = v;
  }
  const order = {};
  for (const [group, list] of Object.entries(normalizeOrder(state.order))) {
    order[group] = list.map((k) => (k.toLowerCase() === oldLower ? newKey : k));
  }
  const passwords = normalizePasswords(normalizePasswords(state.passwords).map((k) => (k === oldLower ? newKey : k)));
  const noRemote = normalizeNoRemote(carried.noRemote.map((k) => (k === oldLower ? newKey : k)));
  const configOnly = normalizeConfigOnly(carried.configOnly.map((k) => (k === oldLower ? newKey : k)));
  const presetChecked = normalizePresetChecked(carried.presetChecked.map((k) => (k === oldLower ? newKey : k)));
  return { ...out, hostGroup, order, passwords, noRemote, configOnly, presetChecked };
}

/** Benennt einen SSH-Alias im Zustand um (Schreibweise egal); SMB-Einträge und `smb:`-Schlüssel bleiben unberührt. */
export function renameSshAlias(state, oldAlias, newAlias) {
  const oldLower = oldAlias.toLowerCase();
  return rekey(state, {
    isOld: (e) => e.kind === 'ssh' && e.alias.toLowerCase() === oldLower,
    renamed: (e) => ({ ...e, alias: newAlias }),
    oldKey: passwordKey('ssh', oldAlias),
    newKey: newAlias
  });
}

/**
 * Ändert Host, Benutzer und Domain eines SMB-Servers (`host` ohne Beachtung der Schreibweise). Ein neuer Host zieht
 * Gruppe, Reihenfolge, Favoriten, Dauerhaft-, Verlaufs- und Zieleinträge sowie das Passwort-Merkzeichen mit.
 */
export function editSmbServer(state, host, { host: newHost, user = '', domain = '' } = {}) {
  const smb = normalizeSmbServers(state.smb);
  const current = findSmbServer(smb, host);
  if (!current) {
    throw makeCodedError('UNKNOWN_SERVER', `Unbekannter SMB-Server "${host}".`);
  }
  checkSmbServer(newHost, user, domain);
  const clash = findSmbServer(smb, newHost);
  if (clash && clash !== current) throw smbDuplicate(newHost);
  const oldKey = smbKey(current.host);
  const moved = rekey(state, {
    isOld: (e) => e.kind === 'smb' && smbKey(e.host) === oldKey,
    renamed: (e) => ({ ...e, host: newHost }),
    oldKey,
    newKey: smbKey(newHost)
  });
  return { ...moved, smb: smb.map((s) => (s === current ? { host: newHost, user, domain } : s)) };
}

/** Markiert einen Eintrag als dauerhaft (beim Login automatisch eingehängt) oder hebt das auf; neu ans Ende, Gleichheit nach entryKey. */
export function setPersistent(state, entry, persistent) {
  const normalized = normalizeEntry(entry);
  if (!normalized || typeof persistent !== 'boolean') {
    throw makeCodedError('INVALID', 'Ungültiger Eintrag.');
  }
  if (persistent && findOnAccess(state, normalized)) {
    throw makeCodedError('CONFLICT', 'Wird bei Zugriff eingehängt.');
  }
  return setEntryMembership(state, 'persistent', normalized, persistent, { allowFolder: true });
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

// Felder eines Nur-Konfiguration-Hosts: ausgeblendet, daher ohne Favoriten, Pins, Login- und Zugriffs-Einhängen.
const emptyAccessFields = () => ({
  favorites: [], pinnedPaths: [], persistentPaths: [], onAccessPaths: [], waitingPaths: [], pinned: false, persistent: false, onAccess: false, waiting: false
});

/**
 * Erzeugt das gruppierte Ansichtsmodell für die Oberfläche.
 */
export function buildView(hosts, state, mounted, smbHosts = [], { access = () => 'off' } = {}) {
  // Ganz-Host-Mount je Alias; Teilmounts (partial) zählen nicht als »eingehängt«, sondern stehen in `mounts`.
  const mountMap = new Map();
  const partialMap = new Map();
  for (const m of mounted) {
    const key = m.alias.toLowerCase();
    if (m.partial) {
      partialMap.set(key, [...(partialMap.get(key) ?? []), { path: m.remotePath, mountpoint: m.mountpoint }]);
    } else if (!mountMap.has(key)) {
      // Bei doppeltem Ganz-Host-Mount gilt wie in findMount der erste.
      mountMap.set(key, m);
    }
  }

  const favorites = normalizeFavorites(state.favorites);
  const sshFolders = favorites.filter((e) => e.kind === 'ssh' && e.path !== undefined);
  const pinnedKeys = new Set(favorites.filter((e) => e.level === 1).map(entryKey));
  const persistentEntries = normalizePinned(state.persistent).filter((e) => e.kind === 'ssh');
  const persistentSshKeys = new Set(persistentEntries.filter((e) => e.path === undefined).map(entryKey));
  const onAccessEntries = onAccessTargets(state).map((t) => t.entry);
  const onAccessSshKeys = new Set(onAccessEntries.filter((e) => e.path === undefined).map(entryKey));
  const passwordSet = new Set(normalizePasswords(state.passwords));
  const noRemoteSet = new Set(normalizeNoRemote(state.noRemote));
  const configOnlySet = new Set(normalizeConfigOnly(state.configOnly));
  const groupSet = new Set(state.groups);
  const buckets = new Map();
  for (const g of state.groups) {
    buckets.set(g, []);
  }
  const ungrouped = [];
  const configOnlyHosts = [];

  for (const host of [...hosts, ...smbHosts]) {
    const groupKey = findKeyInsensitive(state.hostGroup, host.alias);
    const groupName = groupKey !== undefined ? state.hostGroup[groupKey] : '';
    const lower = host.alias.toLowerCase();
    const sshKey = entryKey({ kind: 'ssh', alias: host.alias });
    const hostOnAccess = onAccessSshKeys.has(sshKey);
    const ownFolders = sshFolders.filter((e) => e.alias.toLowerCase() === lower);
    const mount = mountMap.get(lower);
    const ownOnAccess = onAccessEntries.filter((e) => e.path !== undefined && e.alias.toLowerCase() === lower);

    const isCfgOnly = host.kind !== 'smb-server' && configOnlySet.has(lower);
    const inGroup = Boolean(groupName) && groupSet.has(groupName);
    // SMB-Server bringen mounted selbst mit.
    const viewEntry = host.kind === 'smb-server'
      ? {
          ...host,
          group: inGroup ? groupName : '',
          pinned: pinnedKeys.has(entryKey({ kind: 'smb', host: host.host })),
          hasPassword: passwordSet.has(passwordKey('smb', host.host))
        }
      : {
          ...host,
          kind: 'ssh',
          group: inGroup ? groupName : '',
          mounted: Boolean(mount),
          ...(mount ? { mountpoint: mount.mountpoint } : {}),
          mounts: (partialMap.get(lower) ?? []).sort((a, b) => a.path.localeCompare(b.path)),
          persistentPaths: persistentEntries
            .filter((e) => e.path !== undefined && e.alias.toLowerCase() === lower)
            .map((e) => e.path),
          onAccessPaths: ownOnAccess.map((e) => e.path),
          waitingPaths: ownOnAccess.filter((e) => access(e) === 'waiting').map((e) => e.path),
          favorites: ownFolders.map((e) => e.path).sort((a, b) => a.localeCompare(b, 'de')),
          pinnedPaths: ownFolders.filter((e) => e.level === 1).map((e) => e.path),
          pinned: pinnedKeys.has(sshKey),
          persistent: persistentSshKeys.has(sshKey),
          onAccess: hostOnAccess,
          waiting: hostOnAccess && access({ kind: 'ssh', alias: host.alias }) === 'waiting',
          configOnly: isCfgOnly,
          hasPassword: passwordSet.has(passwordKey('ssh', host.alias)),
          remote: !noRemoteSet.has(lower)
        };

    if (isCfgOnly) {
      // Ausgeblendet, nicht gelöscht: Favoriten, Pins und Login-Einhängen bleiben im Zustand.
      configOnlyHosts.push({ ...viewEntry, ...emptyAccessFields() });
    } else if (inGroup) {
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

  configOnlyHosts.sort((a, b) => a.alias.localeCompare(b.alias, 'de'));
  return { groups, configOnly: configOnlyHosts, settings: normalizeSettings(state.settings) };
}

/**
 * Schreibt eine Zustandsdatei im Alt-Format (defaultPath, pinned, favorites als Objekt, ohne codeOpen) einmalig neu.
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
    Object.hasOwn(parsed, 'pinned') ||
    !Array.isArray(parsed.favorites) ||
    !isPlainObject(parsed.settings) ||
    !Object.hasOwn(parsed.settings, 'codeOpen');
  if (!needsMigration) return false;
  saveState(statePath, loadState(statePath));
  return true;
}
