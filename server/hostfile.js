import fs from 'node:fs';
import path from 'node:path';
import { APP_ID, APP_NAME } from './appId.js';
import { makeCodedError } from './errors.js';
import { run as defaultRun } from './run.js';
import {
  ALIAS_RE,
  createBackup,
  expandPattern,
  findHost,
  isValidToken,
  parseSshConfig,
  hostAliasTokens,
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
const CONTROL_RE_GLOBAL = new RegExp(CONTROL_RE.source, 'g');
const DIRECTIVE_RE = /^([^\s=]+)\s*(?:=\s*|\s+)(.*)$/;

export const HOST_FILE_HEADER =
  `# Von ${APP_NAME} verwaltet. Werte dürfen von Hand geändert werden; Kommentare schreibt ${APP_NAME} bei jeder Änderung neu.`;

// where: { field: 'alias' } oder { option: <Index in options> }, damit der Dialog den Fehler am Feld zeigt.
const fail = (error, where = {}) => ({ ok: false, error, ...where });
const configChanged = () => makeCodedError('CONFIG_CHANGED', 'Die SSH-Konfiguration wurde zwischenzeitlich geändert.');

/**
 * Prüft die Eingabe für einen Host der eigenen Host-Datei. Verändert die
 * Eingabe nicht, sondern liefert neue Objekte.
 */
export function validateHostInput(input, { existingAliases = [], previousAlias } = {}) {
  if (!input || typeof input !== 'object') return fail('Ungültige Eingabe.');
  const { alias, options } = input;
  if (typeof alias !== 'string' || !ALIAS_RE.test(alias)) return fail('Ungültiger Alias.', { field: 'alias' });
  const lowerAlias = alias.toLowerCase();
  const previousLower = typeof previousAlias === 'string' ? previousAlias.toLowerCase() : null;
  if (existingAliases.some((a) => {
    const lower = a.toLowerCase();
    return lower === lowerAlias && lower !== previousLower;
  })) {
    return fail('Alias existiert bereits.', { field: 'alias' });
  }
  if (!Array.isArray(options) || options.length > MAX_OPTIONS) return fail('Ungültige Optionen.');

  const seen = new Set();
  const clean = [];
  for (const [index, option] of options.entries()) {
    const at = { option: index };
    if (!option || typeof option !== 'object') return fail('Ungültige Optionen.', at);
    const { key } = option;
    if (typeof key !== 'string' || !KEY_RE.test(key)) return fail('Ungültiger Optionsname.', at);
    const lowerKey = key.toLowerCase();
    if (FORBIDDEN_KEYS.has(lowerKey)) return fail(`Option ${key} ist hier nicht erlaubt.`, at);

    const raw = lowerKey === 'port' && typeof option.value === 'number' ? String(option.value) : option.value;
    if (typeof raw !== 'string') return fail(`Ungültiger Wert für ${key}.`, at);
    const value = raw.trim();
    if (value.length < 1 || value.length > MAX_VALUE_LENGTH || CONTROL_RE.test(value) || value.includes('#')) {
      return fail(`Ungültiger Wert für ${key}.`, at);
    }

    if (lowerKey === 'hostname' && !isValidToken(value)) return fail('Ungültiger HostName.', at);
    if (lowerKey === 'user' && !isValidToken(value)) return fail('Ungültiger Benutzername.', at);
    if (lowerKey === 'identityfile' && !isValidToken(value)) return fail('Ungültiger Schlüsselname.', at);
    if (lowerKey === 'port') {
      const num = /^\d{1,5}$/.test(value) ? Number(value) : NaN;
      if (!Number.isInteger(num) || num < 1 || num > 65535) return fail('Ungültiger Port.', at);
    }

    if (SINGLE_KEYS.has(lowerKey)) {
      if (seen.has(lowerKey)) return fail(`Option ${SINGLE_KEYS.get(lowerKey)} doppelt.`, at);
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
    if (group !== undefined && known.has(group) && !CONTROL_RE.test(group)) byGroup.get(group).push(host);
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
    if (err && err.code === 'ENOENT') {
      assertNoDanglingLink(filePath);
      return { exists: false, target: filePath, mode: 0o600, content: '' };
    }
    throw err;
  }
}

// Ein Symlink ins Leere würde beim Schreiben durch eine reguläre Datei ersetzt; stattdessen abbrechen.
function assertNoDanglingLink(filePath) {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return;
    throw err;
  }
  if (stat.isSymbolicLink()) {
    throw makeCodedError(
      'CONFIG_INVALID',
      `${filePath} ist ein Symlink, der ins Leere zeigt (${fs.readlinkSync(filePath)}). ` +
        'Bitte Ziel anlegen oder Link entfernen.'
    );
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
      throw configChanged();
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
  `~/.ssh/${APP_ID}.config enthält Einträge, die ${APP_NAME} nicht verwaltet (z. B. Host *, Match). ` +
  'Bitte nach ~/.ssh/config verschieben.';

// Zeile für Meldungen: ohne Steuerzeichen, auf etwa 60 Zeichen gekürzt.
function shortLine(line) {
  const clean = line.replace(CONTROL_RE_GLOBAL, ' ');
  return `»${clean.length > 60 ? `${clean.slice(0, 60)}…` : clean}«`;
}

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
  const rawLines = content.split(/\r?\n/);
  for (const [index, raw] of rawLines.entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const kv = directive(line);
    const key = kv?.key.toLowerCase();
    let ok;
    if (!kv || line.includes('#') || key === 'match' || key === 'include') {
      ok = false;
    } else if (key === 'host') {
      const aliases = splitTokens(kv.value);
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
    if (!ok) {
      throw makeCodedError(
        'CONFIG_UNSUPPORTED',
        `${UNSUPPORTED_MESSAGE} Erste betroffene Zeile ${index + 1}: ${shortLine(line)}`
      );
    }
  }
}

// Zeilen samt Zeilenende (auch \r\n), damit beim Entfernen eines Blocks alles andere byte-genau bleibt.
// Die Indizes entsprechen denen von parseSshConfig (split an /\r?\n/).
function splitLines(content) {
  return content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

// Schlüssel und Wert einer Direktivzeile wie in parseSshConfig; Leer- und Kommentarzeilen → null.
function directive(line) {
  const text = line.trim();
  if (!text || text.startsWith('#')) return null;
  const kv = DIRECTIVE_RE.exec(text);
  return kv ? { key: kv[1], value: kv[2].trim() } : null;
}

const sameOptions = (a, b) =>
  a.length === b.length && a.every((o, i) => o.key === b[i].key && o.value === b[i].value);

// Pfad für die Include-Zeile: unter home als ~/…, damit Leerzeichen im Home-Pfad nicht stören.
function includeTarget(managedPath, home) {
  const rel = path.relative(home, managedPath);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `~/${rel}` : managedPath;
}

// Ein Argument einer Include-Zeile, wie es splitTokens zerlegt: in "…", in '…' oder bis zum Leerraum.
const INCLUDE_ARG_RE = /"([^"]*)"|'([^']*)'|(\S+)/g;

/**
 * Biegt in configPath jedes Include-Muster, das auf `from` zeigt, auf `to` um. Andere Muster, der Rest
 * der Zeile und alle übrigen Zeilen bleiben unverändert. Schreibt atomar mit Sicherung, aber nur, wenn
 * ein Muster passt; liefert dann true. Fehlt configPath, false. Wirft bei Schreibfehlern und (CONFIG_INVALID),
 * wenn die Datei kein gültiges UTF-8 ist, weil das Zurückschreiben fremde Bytes verfälschen würde.
 */
export function renameInclude({ configPath, from, to, home, now = () => new Date() }) {
  return enqueue(async () => {
    const config = readTarget(configPath);
    if (!config.exists) return false;
    if (!Buffer.from(config.content, 'utf8').equals(fs.readFileSync(config.target))) {
      throw makeCodedError(
        'CONFIG_INVALID',
        `${includeTarget(configPath, home)} ist kein gültiges UTF-8 – Include bitte von Hand von ${includeTarget(from, home)} auf ${includeTarget(to, home)} ändern.`
      );
    }
    const wanted = path.resolve(from);
    const target = includeTarget(to, home);
    const replacement = /\s/.test(target) ? `"${target}"` : target;
    let changed = false;
    const lines = config.content.split('\n').map((line) => {
      const eol = line.endsWith('\r') ? '\r' : '';
      const text = eol ? line.slice(0, -1) : line;
      const m = INCLUDE_RE.exec(text);
      if (m === null) return line;
      const args = m[1].replace(INCLUDE_ARG_RE, (raw, dq, sq, bare) => {
        if (expandPattern(dq ?? sq ?? bare, home) !== wanted) return raw;
        changed = true;
        return replacement;
      });
      return text.slice(0, text.length - m[1].length) + args + eol;
    });
    if (!changed) return false;
    await replaceFile(configPath, config, lines.join('\n'), { now });
    return true;
  });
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
    if (!host.managed) throw makeCodedError('NOT_MANAGED', `Host »${alias}« wird nicht von ${APP_NAME} verwaltet.`);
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

  async function upsertNow(input) {
    const created = await ensureInclude();
    return writeOwn(input, { created });
  }

  // Schreibt einen Host in die eigene Datei. `adopting`: Er steht bisher in einer fremden Datei.
  async function writeOwn({ previousAlias, alias, options, group }, { created, adopting = false }) {
    const before = readTarget(managedPath);
    assertSupported(before.content);
    const { hosts } = loadComplete();

    const key = alias.toLowerCase();
    const previousKey = previousAlias === undefined ? null : previousAlias.toLowerCase();
    const clash = findHost(hosts, alias);
    if (clash && key !== previousKey && !(adopting && !clash.managed)) {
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
        throw configChanged();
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
      throw configChanged();
    }
    const backupPath = await replaceFile(managedPath, before, renderHostFile(list, groupsOf()), { now });
    return { backupPath };
  }

  /**
   * Verortet den Block eines fremden Hosts im aktuellen Inhalt seiner Datei. Die Zeilen kommen aus
   * einem frischen Parsen; geprüft wird aber am gelesenen Inhalt selbst, der später ersetzt wird:
   * Host-Zeile nur mit dem Alias, Direktiven wie beim Aufrufer (sonst CONFIG_CHANGED). replaceFile
   * stellt danach sicher, dass sich dieser Inhalt bis zum Schreiben nicht mehr ändert.
   */
  function locateForeign(host, verb) {
    const file = host.block.file;
    const before = readTarget(file);
    const fresh = findHost(loadComplete().hosts, host.alias);
    if (!fresh || fresh.managed || fresh.block.file !== file || !sameOptions(fresh.options, host.options)) {
      throw configChanged();
    }
    const lines = splitLines(before.content);
    const { start, end } = fresh.block;
    const hostLine = directive(lines[start] ?? '');
    const aliases = hostLine?.key.toLowerCase() === 'host' ? hostAliasTokens(hostLine.value) : [];
    if (!aliases.includes(fresh.alias)) {
      throw configChanged();
    }
    if (fresh.sharedBlock) {
      throw makeCodedError(
        'SHARED_BLOCK',
        `Dieser Eintrag teilt sich seinen Block mit anderen Aliasen (${(lines[start] ?? '').trim()}) ` +
          `und lässt sich deshalb nicht ${verb}. Bitte von Hand trennen.`
      );
    }
    const found = [];
    for (let i = start + 1; i < lines.length; i++) {
      const kv = directive(lines[i]);
      if (!kv) continue;
      const key = kv.key.toLowerCase();
      if (key === 'host' || key === 'match') break;
      // Ein Include im Block gilt nur für diesen Host. Mit entfernt ginge es verloren; stehen gelassen
      // (auch hinter der letzten Option) gälte es danach für den Block davor.
      if (key === 'include') {
        throw makeCodedError(
          'CONFIG_UNSUPPORTED',
          `Der Block von »${host.alias}« in ${file} enthält ein Include. Bitte von Hand ändern.`
        );
      }
      found.push(kv);
    }
    if (aliases.length !== 1 || !sameOptions(found, host.options)) {
      throw configChanged();
    }
    return { file, before, lines, start, end };
  }

  // Entfernt den verorteten Block; stehen davor und danach Leerzeilen, fällt eine davon mit weg.
  async function removeBlock({ file, before, lines, start, end }) {
    let from = start;
    let to = end;
    const blank = (i) => i >= 0 && i < lines.length && lines[i].trim() === '';
    if (blank(start - 1)) {
      if (blank(end)) to += 1;
      // Am Dateiende folgt keine Leerzeile; sonst bliebe die davor als letzte Zeile stehen.
      else if (end >= lines.length) from -= 1;
    }
    const content = lines.slice(0, from).join('') + lines.slice(to).join('');
    return replaceFile(file, before, content, { now });
  }

  async function removeForeignNow(host) {
    const backupPath = await removeBlock(locateForeign(host, 'löschen'));
    return { backupPath };
  }

  async function adoptNow(host) {
    locateForeign(host, 'übernehmen');
    const checked = validateHostInput({ alias: host.alias, options: host.options });
    if (!checked.ok) {
      throw makeCodedError('CONFIG_UNSUPPORTED', `Host »${host.alias}« lässt sich nicht übernehmen: ${checked.error}`);
    }
    const created = await ensureInclude();
    // ensureInclude kann der Fremddatei (~/.ssh/config) das Include voranstellen; danach neu verorten.
    const located = locateForeign(host, 'übernehmen');
    await writeOwn(checked.value, { created, adopting: true });
    try {
      return { backupPath: await removeBlock(located) };
    } catch (err) {
      // Der Host steht nun in beiden Dateien; die eigene ist zuerst eingebunden und gewinnt.
      throw makeCodedError(
        err.code ?? 'CONFIG_CHANGED',
        `Host »${host.alias}« steht jetzt in der eigenen Host-Datei; der alte Eintrag in ${located.file} ` +
          `ließ sich aber nicht entfernen: ${err.message}`
      );
    }
  }

  return {
    managedPath,
    upsert: (input) => enqueue(() => upsertNow(input)),
    remove: (alias) => enqueue(() => removeNow(alias)),
    adopt: (host) => enqueue(() => adoptNow(host)),
    removeForeign: (host) => enqueue(() => removeForeignNow(host))
  };
}
