import fs from 'node:fs';
import path from 'node:path';
import { parseProcMounts, toSshfsMounts } from './mounts.js';
import { procMountEntries } from './procmounts.js';
import { syncLinks } from './smb.js';
import { normalizeTargets } from './state.js';
import { entryLabel, expandTarget, validateBase } from './targets.js';

// Basisverzeichnis wechseln (#8): Prüfen des neuen Verzeichnisses und Umzug der Mounts aus einem alten.

const isInside = (child, parent) => child === parent || child.startsWith(`${parent}/`);

// Echter Pfad: der nächste vorhandene Vorfahr aufgelöst, der Rest angehängt. Wirft bei anderen Fehlern als ENOENT.
async function realPathOf(p, realpath) {
  const rest = [];
  let current = p;
  for (;;) {
    try {
      return path.join(await realpath(current), ...rest);
    } catch (err) {
      const parent = path.dirname(current);
      if (err.code !== 'ENOENT' || parent === current) throw err;
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Prüft ein neues Basisverzeichnis und legt es an. Reihenfolge: Grundprüfung (im Home) → kein eigenes Ziel darin oder
 * darum → echter Pfad bleibt im Home → nicht in einem eingehängten Laufwerk (nur Mountpunkte im Home zählen, sonst
 * wäre bei /home als eigener Partition alles »eingehängt«) → leer oder fehlend → anlegen. Ändert keinen Zustand.
 * Liefert { ok: true, stored, path } mit dem echten Pfad oder { ok: false, message }.
 */
export async function checkMountBase(raw, { home, state, readProcMounts, realpath, readdir, mkdir }) {
  const base = validateBase(raw, { home });
  if (!base.ok) return base;
  const fail = (message) => ({ ok: false, message });

  for (const t of normalizeTargets(state.targets)) {
    const target = expandTarget(t.target, home);
    if (target && (isInside(target, base.path) || isInside(base.path, target))) {
      return fail(`Im neuen Basisverzeichnis liegt das Ziel von ${entryLabel(t)}.`);
    }
  }

  let real;
  try {
    real = await realPathOf(base.path, realpath);
  } catch {
    return fail(`Basisverzeichnis kann nicht angelegt werden: ${base.path}`);
  }
  const realHome = await realpath(home).catch(() => home);
  if (!real.startsWith(`${realHome}/`) && !real.startsWith(`${home}/`)) {
    return fail(`Basisverzeichnis führt über einen symbolischen Link aus dem Home-Verzeichnis heraus: ${raw} → ${real}`);
  }

  const homeMounts = procMountEntries(readProcMounts())
    .map((e) => e.mountpoint)
    .filter((m) => m.startsWith(`${home}/`) || m.startsWith(`${realHome}/`));
  const occupied = homeMounts.find((m) => isInside(real, m) || isInside(base.path, m));
  if (occupied) return fail(`Das neue Basisverzeichnis liegt in einem eingehängten Laufwerk: ${occupied}`);

  try {
    if ((await readdir(real)).length > 0) return fail(`Das neue Basisverzeichnis ist nicht leer: ${base.path}`);
  } catch (err) {
    if (err.code !== 'ENOENT') return fail(`Basisverzeichnis kann nicht angelegt werden: ${base.path}`);
  }
  try {
    await mkdir(real);
  } catch {
    return fail(`Basisverzeichnis kann nicht angelegt werden: ${base.path}`);
  }
  return { ok: true, stored: base.stored, path: real };
}

const BUSY_CODES = new Set(['BUSY', 'TIMEOUT']);
const AUTH_CODES = new Set(['AUTH_REQUIRED', 'AUTH_FAILED']);

/**
 * Zieht die Mounts aus dem alten Basisverzeichnis `fromPath` (echter Pfad) ins aktuelle um.
 * SSH je Mount: Host bekannt? Quelle wieder herstellbar? → aushängen → alten Ordner entfernen → einhängen (Zugangsdaten
 * wie im Automount). SMB: eigene Links im alten Verzeichnis entfernen; die aktuelle Liste legt sie im neuen an.
 * deps: { readProcMounts, mounts, smb, mountRoot, findHost(alias), resolveCreds(host), rmdir(p), fsImpl?, linkTargets? }.
 * Liefert { results: [{ key, label, status, message?, mountpoint? }], pending } – pending, solange etwas belegt ist
 * oder sich nicht aushängen ließ.
 */
export async function migrateFrom(fromPath, deps) {
  const results = [];
  for (const m of toSshfsMounts(parseProcMounts(deps.readProcMounts(), fromPath))) {
    results.push(await migrateSsh(m, deps));
  }
  results.push(...migrateSmbLinks(fromPath, deps));
  return { results, pending: results.some((r) => r.status === 'busy' || r.status === 'failed') };
}

async function migrateSsh(m, deps) {
  const folder = m.partial ? m.remotePath : undefined;
  const entry = { kind: 'ssh', alias: m.alias, ...(folder ? { path: folder } : {}) };
  const base = { key: folder ? `${m.alias}:${folder}` : m.alias, label: entryLabel(entry) };
  if (!m.partial && m.remotePath !== '' && m.remotePath !== '/') {
    return { ...base, status: 'skipped', message: `von Hand eingehängt (Quelle ${m.alias}:${m.remotePath}), wird nicht umgezogen` };
  }
  const host = deps.findHost(m.alias);
  if (!host) return { ...base, status: 'skipped', message: 'Host nicht in der SSH-Konfiguration' };

  try {
    await deps.mounts.unmount(m.alias, { path: folder });
  } catch (err) {
    return { ...base, status: BUSY_CODES.has(err.code) ? 'busy' : 'failed', message: err.message };
  }
  await deps.rmdir(m.mountpoint).catch(() => {});

  try {
    const creds = await deps.resolveCreds(host);
    const opts = { ...(creds?.password ? { password: creds.password } : {}), ...(folder ? { path: folder } : {}) };
    const info = await deps.mounts.mount(host.alias, Object.keys(opts).length > 0 ? opts : undefined);
    return { ...base, status: 'moved', mountpoint: info?.mountpoint };
  } catch (err) {
    const message = AUTH_CODES.has(err.code) ? 'Anmeldung nötig – bitte normal einhängen.' : err.message;
    return { ...base, status: 'remount_failed', message };
  }
}

function migrateSmbLinks(fromPath, deps) {
  syncLinks(fromPath, deps.mountRoot, [], deps.fsImpl ?? fs);
  const custom = deps.linkTargets ?? new Map();
  const results = [];
  for (const share of deps.smb.list()) {
    if (custom.has(`${share.host.toLowerCase()}/${share.share.toLowerCase()}`)) continue;
    const base = { key: `${share.host}/${share.share}`, label: entryLabel({ kind: 'smb', host: share.host, share: share.share }) };
    results.push(share.linkPath ? { ...base, status: 'moved', mountpoint: share.linkPath } : { ...base, status: 'link_blocked' });
  }
  return results;
}
