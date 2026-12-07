import fs from 'node:fs';
import path from 'node:path';
import { makeCodedError } from './errors.js';
import { run as defaultRun } from './run.js';
import {
  ALIAS_RE,
  createBackup,
  expandPattern,
  findHost,
  isValidToken,
  parseSshConfig,
  splitTokens,
  verifyHost,
  writeTemp
} from './sshconfig.js';

const KEY_RE = /^[A-Za-z][A-Za-z0-9]{0,39}$/;
const FORBIDDEN_KEYS = new Set(['host', 'match', 'include']);
const SINGLE_KEYS = new Map([['hostname', 'HostName'], ['user', 'User'], ['port', 'Port']]);
const CONTROL_RE = /[\x00-\x1f\x7f]/;
const MAX_OPTIONS = 64;
const MAX_VALUE_LENGTH = 1024;

export const HOST_FILE_HEADER =
  '# Von HostDock verwaltet. Werte dürfen von Hand geändert werden; Kommentare schreibt HostDock bei jeder Änderung neu.';

const fail = (error) => ({ ok: false, error });

/**
 * Prüft die Eingabe für einen Host der eigenen Host-Datei. Verändert die
 * Eingabe nicht, sondern liefert neue Objekte.
 */
export function validateHostInput(input, { existingAliases = [], previousAlias } = {}) {
  if (!input || typeof input !== 'object') return fail('Ungültige Eingabe.');
  const { alias, options } = input;
  if (typeof alias !== 'string' || !ALIAS_RE.test(alias)) return fail('Ungültiger Alias.');
  const lowerAlias = alias.toLowerCase();
  const previousLower = typeof previousAlias === 'string' ? previousAlias.toLowerCase() : null;
  if (existingAliases.some((a) => {
    const lower = a.toLowerCase();
    return lower === lowerAlias && lower !== previousLower;
  })) {
    return fail('Alias existiert bereits.');
  }
  if (!Array.isArray(options) || options.length > MAX_OPTIONS) return fail('Ungültige Optionen.');

  const seen = new Set();
  const clean = [];
  for (const option of options) {
    if (!option || typeof option !== 'object') return fail('Ungültige Optionen.');
    const { key } = option;
    if (typeof key !== 'string' || !KEY_RE.test(key)) return fail('Ungültiger Optionsname.');
    const lowerKey = key.toLowerCase();
    if (FORBIDDEN_KEYS.has(lowerKey)) return fail(`Option ${key} ist hier nicht erlaubt.`);

    const raw = lowerKey === 'port' && typeof option.value === 'number' ? String(option.value) : option.value;
    if (typeof raw !== 'string') return fail(`Ungültiger Wert für ${key}.`);
    const value = raw.trim();
    if (value.length < 1 || value.length > MAX_VALUE_LENGTH || CONTROL_RE.test(value) || value.includes('#')) {
      return fail(`Ungültiger Wert für ${key}.`);
    }

    if (lowerKey === 'hostname' && !isValidToken(value)) return fail('Ungültiger HostName.');
    if (lowerKey === 'user' && !isValidToken(value)) return fail('Ungültiger Benutzername.');
    if (lowerKey === 'identityfile' && !isValidToken(value)) return fail('Ungültiger Schlüsselname.');
    if (lowerKey === 'port') {
      const num = /^\d{1,5}$/.test(value) ? Number(value) : NaN;
      if (!Number.isInteger(num) || num < 1 || num > 65535) return fail('Ungültiger Port.');
    }

    if (SINGLE_KEYS.has(lowerKey)) {
      if (seen.has(lowerKey)) return fail(`Option ${SINGLE_KEYS.get(lowerKey)} doppelt.`);
      seen.add(lowerKey);
    }
    clean.push({ key, value });
  }
  return { ok: true, value: { alias, options: clean } };
}

function renderBlock(host) {
  const lines = [`Host ${host.alias}`];
  for (const { key, value } of host.options) lines.push(`    ${key} ${value}`);
  return lines.join('\n');
}

/**
 * Rendert die komplette eigene Host-Datei: erst Hosts ohne Gruppe, dann je
 * Gruppe (in der Reihenfolge von `groups`) ein Gruppenhinweis mit ihren Hosts.
 */
export function renderHostFile(hosts, { groups = [], hostGroup = {} } = {}) {
  const lowerHostGroup = new Map(Object.entries(hostGroup).map(([a, g]) => [a.toLowerCase(), g]));
  const known = new Set(groups);
  const byGroup = new Map(groups.map((g) => [g, []]));
  const ungrouped = [];
  for (const host of hosts) {
    const group = lowerHostGroup.get(host.alias.toLowerCase());
    if (group !== undefined && known.has(group)) byGroup.get(group).push(host);
    else ungrouped.push(host);
  }

  const parts = [HOST_FILE_HEADER];
  for (const host of ungrouped) parts.push('', renderBlock(host));
  for (const group of groups) {
    const members = byGroup.get(group);
    if (members.length === 0) continue;
    parts.push('', `# ── ${group} ──`);
    for (const host of members) parts.push('', renderBlock(host));
  }
  return parts.join('\n') + '\n';
}

const INCLUDE_RE = /^\s*include(?:\s*=\s*|\s+)(.*)$/i;
const HOST_OR_MATCH_RE = /^\s*(?:host|match)(?:\s*=|\s)/i;

// Gemeinsame Warteschlange aller Schreibaufträge an der SSH-Konfiguration.
let writeQueue = Promise.resolve();

function enqueue(fn) {
  const job = writeQueue.then(fn);
  writeQueue = job.catch(() => {});
  return job;
}

// Liest eine Datei über einen etwaigen Symlink hinweg; fehlt sie, gilt sie als leer mit Modus 0600.
function readTarget(filePath) {
  try {
    const target = fs.realpathSync(filePath);
    return { exists: true, target, mode: fs.statSync(target).mode & 0o777, content: fs.readFileSync(target, 'utf8') };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { exists: false, target: filePath, mode: 0o600, content: '' };
    throw err;
  }
}

/**
 * Ersetzt filePath atomar durch content: Temp-Datei mit dem Modus der bisherigen Datei, optional
 * prüfen, dann mit dem gemerkten Stand `before` vergleichen (sonst CONFIG_CHANGED), sichern, rename.
 */
async function replaceFile(filePath, before, content, { verify, backup = true, now }) {
  const tempPath = writeTemp(before.target, content, before.mode);
  try {
    if (verify) await verify(tempPath);
    const current = readTarget(filePath);
    if (current.exists !== before.exists || current.target !== before.target || current.content !== before.content) {
      throw makeCodedError('CONFIG_CHANGED', 'Die SSH-Konfiguration wurde zwischenzeitlich geändert.');
    }
    const backupPath = before.exists && backup ? createBackup(filePath, now) : null;
    fs.renameSync(tempPath, before.target);
    return backupPath;
  } catch (err) {
    fs.rmSync(tempPath, { force: true });
    throw err;
  }
}

const UNSUPPORTED_MESSAGE =
  '~/.ssh/hostdock.config enthält Einträge, die HostDock nicht verwaltet (z. B. Host *, Match). ' +
  'Bitte nach ~/.ssh/config verschieben.';

/**
 * Wirft CONFIG_UNSUPPORTED, wenn das Neuschreiben Werte aus content verlieren oder umdeuten würde:
 * Direktiven vor dem ersten Host, Host-Zeilen mit Mustern, Negation, »-«-Präfix oder Leerzeichen
 * im Alias, ein Alias in zwei Blöcken, Match, Include, unlesbare Zeilen sowie »#« hinter einer
 * Direktive (ssh liest es als Kommentar, der Parser als Teil des Werts). Kommentarzeilen und
 * Leerzeilen sind erlaubt.
 */
function assertSupported(content) {
  const seen = new Set();
  let inBlock = false;
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const kv = /^([^\s=]+)\s*(?:=\s*|\s+)(.*)$/.exec(line);
    const key = kv?.[1].toLowerCase();
    let ok;
    if (!kv || line.includes('#') || key === 'match' || key === 'include') {
      ok = false;
    } else if (key === 'host') {
      const aliases = splitTokens(kv[2]);
      ok = aliases.length > 0 && aliases.every((a) => {
        const lower = a.toLowerCase();
        const simple = a !== '' && !/[*?!\s]/.test(a) && !a.startsWith('-') && !seen.has(lower);
        seen.add(lower);
        return simple;
      });
      inBlock = true;
    } else {
      ok = inBlock;
    }
    if (!ok) throw makeCodedError('CONFIG_UNSUPPORTED', UNSUPPORTED_MESSAGE);
  }
}

// Pfad für die Include-Zeile: unter home als ~/…, damit Leerzeichen im Home-Pfad nicht stören.
function includeTarget(managedPath, home) {
  const rel = path.relative(home, managedPath);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `~/${rel}` : managedPath;
}

/**
 * Schreibt die eigene Host-Datei managedPath, die per Include ganz oben in configPath steht.
 * Jeder Auftrag rendert die Datei komplett neu, prüft sie mit `ssh -G`, sichert die alte
 * Fassung und ersetzt sie atomar. Aufträge laufen nacheinander.
 */
export function createHostFile({
  configPath,
  managedPath,
  home,
  run = defaultRun,
  now = () => new Date(),
  groupsOf = () => ({ groups: [], hostGroup: {} })
}) {
  const wanted = path.resolve(managedPath);

  // Sorgt für die Include-Zeile in configPath und legt die eigene Datei an; true, wenn sie neu ist.
  async function ensureInclude() {
    fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.dirname(managedPath), { recursive: true, mode: 0o700 });

    const config = readTarget(configPath);
    // Wirksam für alle Hosts ist nur ein Include auf oberster Ebene vor dem ersten Host/Match.
    let included = false;
    for (const line of config.content.split(/\r?\n/)) {
      if (HOST_OR_MATCH_RE.test(line)) break;
      const m = INCLUDE_RE.exec(line);
      if (m !== null && splitTokens(m[1]).some((p) => expandPattern(p, home) === wanted)) {
        included = true;
        break;
      }
    }
    if (!included) {
      const line = `Include ${includeTarget(managedPath, home)}\n`;
      await replaceFile(configPath, config, config.content ? `${line}\n${config.content}` : line, { now });
    }

    let fd;
    try {
      fd = fs.openSync(managedPath, 'wx', 0o600);
    } catch (err) {
      if (err && err.code === 'EEXIST') return false;
      throw err;
    }
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, renderHostFile([]), 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    return true;
  }

  function loadComplete() {
    const parsed = parseSshConfig(configPath, { home, managedPath });
    if (!parsed.complete) {
      throw makeCodedError('CONFIG_INCOMPLETE', 'SSH-Konfiguration konnte nicht vollständig gelesen werden.');
    }
    return parsed;
  }

  // Hosts der eigenen Datei in Dateireihenfolge, unabhängig davon, ob ein Alias anderswo früher steht.
  function ownHosts() {
    return parseSshConfig(managedPath, { home, managedPath }).hosts
      .filter((h) => h.managed)
      .map((h) => ({ alias: h.alias, options: h.options }));
  }

  function requireManaged(hosts, alias) {
    const host = findHost(hosts, alias);
    if (!host) throw makeCodedError('UNKNOWN_HOST', `Unbekannter Host »${alias}«.`);
    if (!host.managed) throw makeCodedError('NOT_MANAGED', `Host »${alias}« wird nicht von HostDock verwaltet.`);
    return host;
  }

  // Gruppen für das Rendern: `group` (auch '') gilt für den Host; ohne `group` behält er beim
  // Umbenennen seine bisherige Gruppe. Eine neue Gruppe kommt ans Ende.
  function groupsWith(alias, previousAlias, group) {
    const current = groupsOf();
    const hostGroup = {};
    for (const [a, g] of Object.entries(current.hostGroup ?? {})) hostGroup[a.toLowerCase()] = g;
    const key = alias.toLowerCase();
    const previousKey = (previousAlias ?? alias).toLowerCase();
    const chosen = group !== undefined ? group : hostGroup[previousKey];
    delete hostGroup[previousKey];
    delete hostGroup[key];
    if (chosen) hostGroup[key] = chosen;
    const groups = current.groups ?? [];
    return { groups: chosen && !groups.includes(chosen) ? [...groups, chosen] : groups, hostGroup };
  }

  async function upsertNow({ previousAlias, alias, options, group }) {
    const created = await ensureInclude();
    const before = readTarget(managedPath);
    assertSupported(before.content);
    const { hosts } = loadComplete();

    const key = alias.toLowerCase();
    const previousKey = previousAlias === undefined ? null : previousAlias.toLowerCase();
    if (hosts.some((h) => h.alias.toLowerCase() === key && h.alias.toLowerCase() !== previousKey)) {
      throw makeCodedError('CONFIG_DUPLICATE', `Alias »${alias}« existiert bereits.`);
    }

    const own = ownHosts();
    let list;
    if (previousKey === null) {
      list = [...own, { alias, options }];
    } else {
      requireManaged(hosts, previousAlias);
      const index = own.findIndex((h) => h.alias.toLowerCase() === previousKey);
      if (index === -1) {
        throw makeCodedError('CONFIG_CHANGED', 'Die SSH-Konfiguration wurde zwischenzeitlich geändert.');
      }
      list = own.map((h, i) => (i === index ? { alias, options } : h));
    }

    const content = renderHostFile(list, groupsWith(alias, previousAlias, group));
    const backupPath = await replaceFile(managedPath, before, content, {
      verify: (tempPath) => verifyHost(tempPath, alias, options, { run, home }),
      // Eine eben angelegte Datei enthält nur den Kopfkommentar; ihre Sicherung wäre wertlos.
      backup: !created,
      now
    });
    return { backupPath };
  }

  async function removeNow(alias) {
    await ensureInclude();
    const before = readTarget(managedPath);
    assertSupported(before.content);
    const host = requireManaged(loadComplete().hosts, alias);
    const key = host.alias.toLowerCase();
    const own = ownHosts();
    const list = own.filter((h) => h.alias.toLowerCase() !== key);
    if (list.length === own.length) {
      throw makeCodedError('CONFIG_CHANGED', 'Die SSH-Konfiguration wurde zwischenzeitlich geändert.');
    }
    const backupPath = await replaceFile(managedPath, before, renderHostFile(list, groupsOf()), { now });
    return { backupPath };
  }

  return {
    managedPath,
    upsert: (input) => enqueue(() => upsertNow(input)),
    remove: (alias) => enqueue(() => removeNow(alias))
  };
}
