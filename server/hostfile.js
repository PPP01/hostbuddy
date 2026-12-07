import { ALIAS_RE, isValidToken } from './sshconfig.js';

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
