import fs from 'node:fs';
import path from 'node:path';
import { findCoveringMount, resolveOpenPath } from './mounts.js';
import { normalizeRemotePath, parseFolderPath, realParentPath } from './paths.js';
import { MODES as OPEN_MODES } from './workspace.js';
import { ALIAS_RE, findHost } from './sshconfig.js';
import { APP_NAME } from './appId.js';
import { validateHostInput } from './hostfile.js';
import { checkMountBase, migrateFrom } from './mountBase.js';
import { listLocalDirs } from './localDirs.js';
import { procMountEntries } from './procmounts.js';
import { resolveSmbCreds } from './credentials.js';
import { KIND, MOUNT_KINDS } from './kinds.js';
import { makeCodedError } from './errors.js';
import { HELPER_MISSING, onAccessName, remotePathAllowed } from './onAccess.js';
import {
  seedFromHints,
  pruneState,
  createGroup,
  ensureGroup,
  renameGroup,
  deleteGroup,
  applyLayout,
  setHostGroup,
  renameSshAlias,
  setRemoteEnabled,
  isRemoteEnabled,
  setConfigOnly,
  isConfigOnly,
  loginRunCount,
  presetConfigOnly,
  setFavoriteLevel,
  setFavoritesOrder,
  setSettings,
  setGroupCollapsed,
  buildView,
  addSmbServer,
  editSmbServer,
  updateSmbServer,
  removeSmbServer,
  findSmbServer,
  setPersistent,
  recordRecent,
  removeRecent,
  clearRecent,
  normalizeEntry,
  normalizeFavoriteEntry,
  migrateSmbGroups,
  smbKey,
  passwordKey,
  setPasswordFlag,
  hasPasswordFlag,
  normalizeFavorites,
  normalizePinned,
  setTarget,
  findTarget,
  findOnAccess,
  onAccessTargets,
  resolveMountTarget,
  mountBasePath,
  setMountBase,
  setMountBaseMigration,
  smbLinkTargets,
  targetsView,
  DEFAULT_MOUNT_BASE
} from './state.js';
import { entryLabel, expandTarget, isFilledFolder, validateBase, validateTarget } from './targets.js';
import { buildTrayMenu } from './trayMenu.js';
import { buildSmbView, buildSmbHosts, findShare, isValidPassword, isValidCredField } from './smb.js';

const AUTH_MAX_BYTES = 4 * 1024;
const JSON_MAX_BYTES = 64 * 1024;

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png'
};

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

function readBodyText(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        done = true;
        const err = new Error('Anfrage zu groß.');
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

const STATUS_BY_CODE = {
  INVALID: 400,
  INVALID_ALIAS: 400,
  UNKNOWN_HOST: 404,
  UNKNOWN_SERVER: 404,
  AUTH_REQUIRED: 401,
  AUTH_FAILED: 401,
  NOT_MOUNTED: 409,
  BUSY: 409,
  NOT_INSTALLED: 503,
  NO_KEYRING: 503,
  KEYRING_FAILED: 502,
  TIMEOUT: 504
};

// Fehler mit Code (Mount-Backends, Schlüsselbund, Adapter) als JSON; unbekannte Codes sind 502.
// field: Eingabefeld, zu dem der Fehler gehört (der Dialog zeigt ihn dort), sonst keins.
const withField = (body, field) => (field ? { ...body, field } : body);
// Abgelehnte Prüfung ({ ok: false, error, field?, option? }) als Antwort: Feld bzw. Optionsindex zeigt der Dialog
// am Eingabefeld (#15).
const rejection = ({ ok: _ok, ...problem }) => problem;

function sendCodedError(res, err, field = err.field) {
  sendJson(res, STATUS_BY_CODE[err.code] ?? 502, withField({ error: err.message, code: err.code }, field));
}

function mapBrowseErrorStatus(code) {
  if (code === 'INVALID_PATH') return 400;
  if (code === 'NOT_FOUND') return 404;
  if (code === 'TIMEOUT') return 504;
  return 502;
}

// Bekannte Fehlercodes der Host-Datei (und des Mount-Schutzes); sie sind 400, 404 oder Konflikte (409).
// Alles andere (Dateisystemfehler wie EACCES, Fehler ohne code) ist ein Schreibfehler und 500.
const CONFIG_ERROR_CODES = new Set([
  'CONFIG_CHANGED', 'CONFIG_DUPLICATE', 'CONFIG_INCOMPLETE', 'CONFIG_UNSUPPORTED', 'CONFIG_INVALID',
  'CONFIG_OVERRIDDEN', 'NOT_MANAGED', 'UNKNOWN_HOST', 'SHARED_BLOCK', 'MOUNTED'
]);

function mapConfigErrorStatus(code) {
  if (code === 'CONFIG_INVALID') return 400;
  if (code === 'UNKNOWN_HOST') return 404;
  return 409;
}

const WRITE_FAILURE_REASONS = {
  EACCES: 'keine Berechtigung',
  EPERM: 'keine Berechtigung',
  EROFS: 'Dateisystem ist schreibgeschützt',
  ENOSPC: 'kein Speicherplatz frei'
};

// Deutsche Meldung für einen unerwarteten Fehler beim Schreiben der SSH-Konfiguration.
function writeFailureMessage(err) {
  const reason = WRITE_FAILURE_REASONS[err.code] ?? err.code ?? err.message;
  return `SSH-Konfiguration konnte nicht geschrieben werden: ${reason}${err.path ? ` (${err.path})` : ''}`;
}

const STATE_ERROR_CODES = new Set(['INVALID', 'DUPLICATE', 'UNKNOWN_GROUP', 'LAYOUT_STALE', 'UNKNOWN_SERVER', 'FAVORITES_STALE', 'CONFLICT']);

function mapStateErrorStatus(code) {
  if (code === 'UNKNOWN_GROUP' || code === 'UNKNOWN_SERVER') return 404;
  if (code === 'LAYOUT_STALE' || code === 'FAVORITES_STALE') return 409;
  return 400;
}

// Nur bekannte Zustandsfehler sind 4xx; alles andere (auch Dateisystemfehler mit code) ist 500.
function sendStateError(res, err) {
  const status = STATE_ERROR_CODES.has(err.code) ? mapStateErrorStatus(err.code) : 500;
  sendJson(res, status, withField({ error: err.message, code: err.code }, err.field));
}

// Gruppenwahl beim Anlegen und Bearbeiten: `newGroup` hat Vorrang und wird vom Aufrufer bei Bedarf angelegt
// (leer → Fehler statt still »ohne Gruppe«), `group` muss '' oder eine bestehende Gruppe sein.
function parseGroupChoice(body, state) {
  const fail = (error) => ({ ok: false, error, field: 'group' });
  if (body.newGroup !== undefined && typeof body.newGroup !== 'string') {
    return fail('Name der neuen Gruppe muss Text sein.');
  }
  if (typeof body.newGroup === 'string') {
    if (body.newGroup.trim() === '') return fail('Name der neuen Gruppe fehlt.');
    try {
      ensureGroup(state, body.newGroup);
    } catch (err) {
      return fail(err.message);
    }
    return { ok: true, group: body.newGroup };
  }
  const group = body.group ?? '';
  if (typeof group !== 'string' || (group !== '' && !state.groups.includes(group))) {
    return fail('Unbekannte Gruppe.');
  }
  return { ok: true, group };
}

// Ohne `group` und `newGroup` behält ein Eintrag beim Bearbeiten seine Gruppe.
const keepsGroup = (body) => body.group === undefined && body.newGroup === undefined;

// Setzt die (bereits geprüfte) Gruppe für den Schlüssel; eine neue Gruppe wird dabei angelegt.
function applyGroupChoice(state, key, group) {
  const next = group !== '' ? ensureGroup(state, group) : state;
  return setHostGroup(next, key, group);
}

// Führt einen Host-Datei-Auftrag aus: `{ value }` bei Erfolg; sonst ist die Fehlerantwort schon gesendet (null).
async function runHostFile(res, fn) {
  try {
    return { value: await fn() };
  } catch (err) {
    if (CONFIG_ERROR_CODES.has(err.code)) {
      sendJson(res, mapConfigErrorStatus(err.code), { error: err.message, code: err.code });
    } else {
      sendJson(res, 500, { error: writeFailureMessage(err), code: 'CONFIG_WRITE_FAILED' });
    }
    return null;
  }
}

// Hinweise mehrerer Schritte als ein `note`-Feld (leer → kein Feld).
function notes(...list) {
  const text = list.filter(Boolean).join(' ');
  return text ? { note: text } : {};
}

// »Bei Zugriff einhängen« im Body (#15): fehlt oder null = aus; sonst ein Objekt, followSymlinks nur als Boolean.
// Minuten und Art prüft setTarget im Trockenlauf.
function onAccessInputOk(raw) {
  if (raw === undefined || raw === null) return true;
  return typeof raw === 'object' && !Array.isArray(raw) && (raw.followSymlinks === undefined || typeof raw.followSymlinks === 'boolean');
}

// Eingehängt ist ein Host auch dann, wenn nur ein Ordner von ihm eingehängt ist.
function isAliasMounted(mounted, alias) {
  const lower = alias.toLowerCase();
  return mounted.some((m) => m.alias.toLowerCase() === lower);
}

/**
 * Erstellt den HTTP-Request-Handler für API-Routen und statische UI-Dateien.
 */
export function createApp(deps) {
  const {
    guard,
    mounts,
    launcher,
    workspace,
    remote,
    smb,
    secrets,
    loadHosts,
    // Eigene Host-Datei (createHostFile): upsert, remove
    hostFile,
    stateStore,
    now = () => new Date(),
    listKeys,
    exists,
    uiDir,
    onClientConnected,
    onClientDisconnected,
    automountService = { sync: async () => ({}) },
    openWindow = async () => {
      throw new Error('Fenster öffnen wird nicht unterstützt.');
    },
    hasWindow = () => false,
    quit = () => {},
    // Für eigene Mount-Ziele (#9) und das Basisverzeichnis (#8): Home zum Auflösen von »~«; mountRoot (CIFS-Baum)
    // für den Umzug der SMB-Links.
    home,
    mountRoot,
    // /proc/mounts lesen (#8: Prüfen und Umziehen des Basisverzeichnisses).
    readProcMounts = () => '',
    // Einhängen bei Zugriff (#15): createOnAccess aus createBackends.
    onAccess
  } = deps;
  // Die Adapter in kinds.js erwarten die Backends als ein Objekt.
  const backends = { mounts, smb, onAccess };

  function requireComplete(res) {
    const data = loadHosts();
    if (!data.complete) {
      sendJson(res, 409, {
        error: 'SSH-Konfiguration konnte nicht vollständig gelesen werden.',
        code: 'CONFIG_INCOMPLETE'
      });
      return null;
    }
    return data;
  }

  // `extra` darf async sein und läuft nach dem Speichern; sein Ergebnis wird in die Antwort gemischt.
  async function mutateState(res, fn, extra) {
    const data = requireComplete(res);
    if (!data) return;
    try {
      const next = fn(stateStore.load(), data);
      if (next === null) return;
      stateStore.save(next);
      sendJson(res, 200, { ok: true, ...(extra ? await extra(next) : {}) });
    } catch (err) {
      sendStateError(res, err);
    }
  }

  // Einstellungen und Klappzustand hängen nicht von der SSH-Konfiguration ab.
  // Nach dem Speichern den Automount-Dienst abgleichen; dessen Hinweis (falls vorhanden) geht an die Oberfläche.
  async function syncAutomount(next) {
    const sync = await automountService.sync(loginRunCount(next));
    return sync?.note ? { note: sync.note } : {};
  }

  // Einträge mit Einhängen bei Zugriff (#15) eines Hosts, wie der Automount-Dienst sie bedient (onAccessTargets).
  const hostOnAccess = (state, alias) => onAccessTargets(state).filter((t) => t.entry.alias.toLowerCase() === alias.toLowerCase());

  // Entfernt den eigenen Link eines Automounts am Pfad; liefert den Fehlertext oder undefined.
  function dropLink(linkPath, name) {
    try {
      onAccess.syncLink(linkPath, name, false);
    } catch (err) {
      return err.message;
    }
    return undefined;
  }

  /**
   * Baut Automounts (#15) ab (`down`: disarm, Link weg) und danach auf (`up`: arm, Link; Ziel wie beim Einhängen aus
   * `state`). Läuft nach einem gespeicherten Konfigurationsschritt: Fehler brechen nichts ab, sie kommen als ein Hinweis.
   */
  async function rebuildOnAccess(down, up, state) {
    const errors = [];
    for (const { entry, target } of down) {
      const name = onAccessName(entry);
      // Der Link fällt auch weg, wenn disarm scheitert: Der Eintrag verliert danach seinen Zustand, niemand räumte ihn mehr auf.
      try {
        await onAccess.disarm(name);
      } catch (err) {
        errors.push(`${entryLabel(entry)}: ${err.message}`);
      }
      const linkPath = expandTarget(target, home);
      const linkError = linkPath === null ? undefined : dropLink(linkPath, name);
      if (linkError !== undefined) errors.push(`${entryLabel(entry)}: ${linkError}`);
    }
    for (const { entry, idleMinutes, followSymlinks } of up) {
      const name = onAccessName(entry);
      const mountTarget = resolveMountTarget(state, entry, home);
      if (!mountTarget) continue;
      try {
        await onAccess.arm({ name, alias: entry.alias, remotePath: entry.path, idleMinutes, followSymlinks });
        onAccess.syncLink(mountTarget.path, name, true);
      } catch (err) {
        errors.push(`${entryLabel(entry)}: ${err.message}`);
      }
    }
    return errors.length > 0 ? `Bei Zugriff einhängen: ${errors.join(' ')}` : undefined;
  }

  // Automount aus /etc/fstab an einem gespeicherten Ziel (#15): Name der Unit oder null.
  function fstabUnitOf(stored, texts) {
    const abs = expandTarget(stored, home);
    return abs === null ? null : (onAccess.fstabAt(realParentPath(abs), texts)?.unit ?? null);
  }

  // Eingabe von POST /api/targets prüfen und auflösen (sendet bei Fehler selbst): { resolved, stored, wanted } oder null.
  function parseTargetRequest(res, body) {
    const entry = normalizeEntry(body.entry);
    const targetOk = body.target === null || typeof body.target === 'string';
    if (!entry || !targetOk || typeof body.shared !== 'boolean' || !onAccessInputOk(body.onAccess)) {
      sendJson(res, 400, { error: 'Ungültiger Eintrag.', code: 'INVALID' });
      return null;
    }
    const adapter = MOUNT_KINDS[entry.kind];
    let data;
    if (adapter.needsCompleteConfig) {
      data = requireComplete(res);
      if (!data) return null;
    }
    const target = requireTarget(res, entry, data);
    if (!target) return null;
    const hasTarget = body.target !== null && body.target !== '';
    if (hasTarget && entry.kind === KIND.SSH && rejectConfigOnly(res, entry.alias)) return null;
    const resolved = adapter.targetEntry(target, entry);
    if (adapter.isMounted(target, resolved, backends)) {
      sendJson(res, 409, { error: 'Zum Ändern des Ziels erst aushängen.', code: 'MOUNTED' });
      return null;
    }
    let stored = null;
    if (hasTarget) {
      const checked = validateTarget(body.target, { home, base: mountBasePath(stateStore.load(), home) });
      if (!checked.ok) {
        sendJson(res, 400, { error: checked.message, code: 'INVALID', field: 'target' });
        return null;
      }
      const mountpoints = new Set(procMountEntries(onAccess.readProcMounts()).map((e) => e.mountpoint));
      if (isFilledFolder(checked.path, mountpoints)) {
        sendJson(res, 409, {
          error: `${checked.stored} ist nicht leer: Ein Mount würde den Inhalt verdecken. Einen leeren oder neuen Ordner angeben, etwa einen Unterordner davon.`,
          code: 'NOT_EMPTY',
          field: 'target'
        });
        return null;
      }
      stored = checked.stored;
    }
    const wanted = body.onAccess ? { idleMinutes: body.onAccess.idleMinutes, followSymlinks: body.onAccess.followSymlinks === true } : null;
    return { resolved, stored, wanted };
  }

  // Vorab-Prüfungen für »Bei Zugriff einhängen« in fester Reihenfolge (Verbindung zuletzt, als einzige asynchron):
  // { status, body } der Ablehnung oder null. Ein fstab-Automount gehört zum Ziel, alles andere zum Haken.
  async function onAccessRefusal(resolved, before, newPath) {
    if (!remotePathAllowed(resolved.path ?? '/')) {
      return { status: 400, body: { error: 'Dieser Ordner lässt sich nicht bei Zugriff einhängen: Der Pfad enthält Zeichen, die systemd-mount nicht verträgt.', code: 'INVALID', field: 'onAccess' } };
    }
    if (!onAccess.available()) return { status: 409, body: { error: HELPER_MISSING, code: 'UNAVAILABLE', field: 'onAccess' } };
    if (hasPasswordFlag(before, passwordKey(KIND.SSH, resolved.alias))) {
      return { status: 409, body: { error: 'Nicht mit gemerktem Passwort: Beim Zugriff kann niemand nachfragen.', code: 'PASSWORD', field: 'onAccess' } };
    }
    const fstab = onAccess.fstabAt(realParentPath(newPath));
    if (fstab) {
      return { status: 409, body: { error: 'Automount aus /etc/fstab – dort entfernen, um ihn hier zu verwalten.', code: 'FSTAB', unit: fstab.unit, field: 'target' } };
    }
    try {
      await onAccess.checkConnection(resolved.alias);
    } catch (err) {
      return { status: 409, body: { error: err.message, code: 'MOUNT_FAILED', field: 'onAccess' } };
    }
    return null;
  }

  // Einschalten bzw. Ändern: prüfen, scharf schalten, Link setzen, alten Link entfernen. { linkNote } oder null (Antwort gesendet).
  async function enableOnAccess(res, { resolved, stored, wanted, had, before, name, oldPath }) {
    const newPath = expandTarget(stored, home);
    const refusal = await onAccessRefusal(resolved, before, newPath);
    if (refusal) {
      sendJson(res, refusal.status, refusal.body);
      return null;
    }
    // Neu scharf schalten bei geänderten Einstellungen – oder wenn der Automount (noch) nicht scharf ist.
    const changed = !had || had.idleMinutes !== wanted.idleMinutes || had.followSymlinks !== wanted.followSymlinks;
    try {
      if (changed || onAccess.state(name) === 'off') {
        await onAccess.arm({ name, alias: resolved.alias, remotePath: resolved.path ?? '/', ...wanted });
      }
    } catch (err) {
      sendCodedError(res, err, 'onAccess');
      return null;
    }
    try {
      onAccess.syncLink(newPath, name, true);
    } catch (err) {
      // Neu eingeschaltet: wieder abbauen. Sonst bleiben der bisherige Link und der scharfe Automount.
      if (!had) await onAccess.disarm(name).catch(() => {});
      sendJson(res, 400, { error: err.message, code: 'INVALID', field: 'target' });
      return null;
    }
    const linkNote = had && oldPath !== null && oldPath !== newPath ? dropLink(oldPath, name) : undefined;
    return { linkNote };
  }

  // Abschalten: erst abbauen, dann den Link entfernen; scheitert das Abbauen, bleibt der Zustand. Ohne Helfer
  // und ohne scharfen Automount (Zustand »off«) gibt es nichts abzubauen – sonst ließe sich nichts mehr abschalten.
  async function disableOnAccess(res, { name, oldPath }) {
    if (onAccess.available() || onAccess.state(name) !== 'off') {
      try {
        await onAccess.disarm(name);
      } catch (err) {
        sendCodedError(res, err, 'onAccess');
        return null;
      }
    }
    return { linkNote: oldPath !== null ? dropLink(oldPath, name) : undefined };
  }

  async function mutateStateLocal(res, fn, extra) {
    try {
      const next = fn(stateStore.load());
      stateStore.save(next);
      sendJson(res, 200, { ok: true, ...(extra ? await extra(next) : {}) });
    } catch (err) {
      sendStateError(res, err);
    }
  }

  // Echter Pfad eines gespeicherten bzw. absoluten Verzeichnisses; ohne auflösbaren Pfad der Pfad selbst.
  const realOr = (p) => fs.promises.realpath(p).catch(() => p);

  // Zieht die Mounts aus den gespeicherten alten Verzeichnissen `from` um. Im offenen Umzug bleibt ein Verzeichnis,
  // solange dort etwas belegt ist oder sich nicht aushängen ließ; andere offene Verzeichnisse bleiben unberührt (#8).
  async function migrateAll(from, hosts) {
    const results = [];
    const stillPending = [];
    // Das aktuelle Basisverzeichnis ist nie ein »altes«: so ein Eintrag fällt ohne Umzug weg (Review I-1).
    const current = await realOr(mountBasePath(stateStore.load(), home));
    for (const stored of from) {
      const abs = expandTarget(stored, home);
      if (!abs || (await realOr(abs)) === current) continue;
      const state = stateStore.load();
      const run = await migrateFrom(await realOr(abs), {
        readProcMounts,
        mounts,
        smb,
        mountRoot,
        findHost: (alias) => findHost(hosts, alias) ?? null,
        resolveCreds: (host) => MOUNT_KINDS[KIND.SSH].resolveCreds(host, {}, stateStore.load(), secrets),
        rmdir: (p) => fs.promises.rmdir(p),
        linkTargets: smbLinkTargets(state, home)
      });
      results.push(...run.results.map((r) => ({ ...r, from: stored })));
      if (run.pending) stillPending.push(stored);
    }
    const latest = stateStore.load();
    const others = (latest.mountBaseMigration?.from ?? []).filter((f) => !from.includes(f));
    const next = [...others, ...stillPending];
    stateStore.save(setMountBaseMigration(latest, next));
    return { results, pending: next.length > 0 };
  }

  // Sperre gegen gleichzeitige Umzüge des Basisverzeichnisses (#16). Prüfen und Setzen geschehen ohne `await`
  // dazwischen; gilt nur im Prozess des Servers.
  let migrating = false;

  // Führt `fn` unter der Umzugssperre aus; läuft schon ein Umzug, antwortet es mit 409 BUSY. Die Sperre wird auch bei
  // Fehlern wieder frei.
  async function withMigrationLock(res, fn) {
    if (migrating) {
      sendJson(res, 409, { error: 'Umzug läuft bereits.', code: 'BUSY' });
      return;
    }
    migrating = true;
    try {
      await fn();
    } finally {
      migrating = false;
    }
  }

  // Verlauf nach erfolgreichem Einhängen; ein Speicherfehler darf das Einhängen nicht scheitern lassen.
  function rememberRecent(entry) {
    try {
      stateStore.save(recordRecent(stateStore.load(), entry, now().toISOString()));
    } catch {
      // Eingehängt ist eingehängt; der Verlauf ist nur Komfort.
    }
  }

  function invalidPassword(res) {
    sendJson(res, 400, { error: 'Ungültiges Passwort.', code: 'INVALID' });
  }

  function passwordTypeOk(res, body) {
    if (body.password === undefined || typeof body.password === 'string') return true;
    invalidPassword(res);
    return false;
  }

  /**
   * Ziel eines Eintrags: SSH-Host aus der Konfiguration bzw. gemerkter SMB-Server. Unbekannt → 404 mit Code
   * (UNKNOWN_HOST bzw. UNKNOWN_SERVER) senden und null liefern. `data` sind bereits gelesene SSH-Hosts; sonst
   * werden SSH-Konfiguration und Zustand erst gelesen, wenn die Art sie braucht.
   */
  function requireTarget(res, entry, data) {
    const adapter = MOUNT_KINDS[entry.kind];
    const target = adapter.findTarget(entry, {
      get hosts() { return (data ?? loadHosts()).hosts; },
      get state() { return stateStore.load(); }
    });
    if (!target) {
      sendCodedError(res, adapter.unknownError());
      return null;
    }
    return target;
  }

  /**
   * Ändert den Zustand für einen Eintrag in kanonischer Schreibweise (`fn(state, entry)`); unbekanntes Ziel → 404.
   * SSH-Einträge brauchen die vollständig gelesene SSH-Konfiguration (sonst 409), SMB-Einträge nicht.
   */
  async function mutateEntry(res, entry, fn, extra) {
    const adapter = MOUNT_KINDS[entry.kind];
    let data;
    if (adapter.needsCompleteConfig) {
      data = requireComplete(res);
      if (!data) return;
    }
    const target = requireTarget(res, entry, data);
    if (!target) return;
    const resolved = adapter.targetEntry(target, entry);
    await mutateStateLocal(res, (s) => fn(s, resolved), extra);
  }

  // AUTH-Fehler nach Quelle zuordnen (SMB- und SSH-Routen).
  function sendAuthError(res, err, source) {
    if ((err.code === 'AUTH_FAILED' || err.code === 'AUTH_REQUIRED') && source === 'keyring') {
      sendJson(res, 401, { error: 'Gespeichertes Passwort wurde abgelehnt.', code: 'AUTH_FAILED' });
    } else if ((err.code === 'AUTH_FAILED' || err.code === 'AUTH_REQUIRED') && source === 'none') {
      sendJson(res, 401, { error: err.message, code: 'AUTH_REQUIRED' });
    } else {
      sendCodedError(res, err);
    }
  }

  /**
   * Gemeinsamer Kern der Passwort-Speicherung: Schlüsselbund, danach Merkzeichen und `update` in einem
   * Speichervorgang. Ein Schlüsselbund-Fehler wird geworfen; ein Zustandsfehler wird zurückgegeben (sonst null),
   * denn das Passwort liegt dann schon im Schlüsselbund und die Aufrufer behandeln den Fall verschieden.
   */
  async function savePassword(kind, key, password, update = (s) => s) {
    await secrets.set({ kind, host: key, password });
    try {
      stateStore.save(update(setPasswordFlag(stateStore.load(), passwordKey(kind, key), true)));
      return null;
    } catch (err) {
      return err;
    }
  }

  /**
   * Speichert ein Passwort im Schlüsselbund und setzt das Merkzeichen.
   * Gibt eine Hinweis-Meldung zurück, wenn das Speichern scheitert.
   */
  async function rememberPassword(kind, key, password) {
    try {
      const stateError = await savePassword(kind, key, password);
      if (stateError) throw stateError;
    } catch (err) {
      return `Passwort konnte nicht gespeichert werden: ${err.message}`;
    }
  }

  /**
   * Entfernt ein Passwort aus dem Schlüsselbund und löscht das Merkzeichen.
   * Merkzeichen wird immer entfernt; Schlüsselbund-Fehler werden durchgereicht.
   */
  async function forgetPassword(kind, key) {
    try {
      stateStore.save(setPasswordFlag(stateStore.load(), passwordKey(kind, key), false));
    } catch {
      // Zustand nicht beschreibbar
    }
    await secrets.remove({ kind, host: key });
  }

  // Zustandsänderung der Art nach einer Anmeldung speichern (SMB: Benutzer und Domain am Server); ein inzwischen
  // entfernter Server ist kein Fehler.
  function rememberLoginUpdate(update) {
    try {
      stateStore.save(update(stateStore.load()));
    } catch (err) {
      if (err?.code !== 'UNKNOWN_SERVER') return 'Zugangsdaten konnten nicht gespeichert werden.';
    }
    return undefined;
  }

  /**
   * Nach einer erfolgreichen Anmeldung (Einhängen oder SMB-Auflisten): die Zustandsänderung der Art speichern (bei
   * SMB Benutzer/Domain), bei beiden Arten das Body-Passwort speichern, wenn `save: true`. Liefert den ersten
   * Hinweis, falls etwas scheiterte.
   */
  async function rememberLogin(kind, target, body, creds) {
    const adapter = MOUNT_KINDS[kind];
    const update = adapter.loginUpdate(target, body, creds);
    let note = update ? rememberLoginUpdate(update) : undefined;
    if (creds.source === 'body' && body.save === true) {
      const pwNote = await rememberPassword(kind, adapter.secretKey(target), creds.password);
      note = note ?? pwNote;
    }
    return note;
  }

  /**
   * Gemeinsamer Ablauf von /api/mount und /api/smb/mount, sobald das Ziel feststeht und die Eingaben geprüft sind:
   * Zugangsdaten → schon eingehängt? → einhängen → Zugangsdaten merken → Verlauf. Fehler beim Einhängen werden nach
   * der Quelle des Passworts beantwortet (sendAuthError).
   */
  async function handleMount(res, target, entry, body) {
    const kind = entry.kind;
    const adapter = MOUNT_KINDS[kind];
    const canonical = adapter.targetEntry(target, entry);
    const mountTarget = resolveMountTarget(stateStore.load(), canonical, home);
    // Einhängen bei Zugriff (#15): kein Passwortweg – also keine Zugangsdaten, nichts zu merken und nie 401.
    if (mountTarget?.onAccess) {
      let mount;
      try {
        mount = await adapter.mount(target, canonical, {}, backends, mountTarget);
      } catch (err) {
        sendCodedError(res, err);
        return;
      }
      const recent = adapter.recentEntry(canonical);
      if (recent) rememberRecent(recent);
      sendJson(res, 200, { ok: true, mount });
      return;
    }
    let creds;
    try {
      creds = await adapter.resolveCreds(target, body, stateStore.load(), secrets);
    } catch {
      sendJson(res, 401, { error: 'Schlüsselbund nicht erreichbar.', code: 'AUTH_REQUIRED' });
      return;
    }

    // Bereits eingehängt? Dann gab es keine Anmeldung und nichts zu merken.
    const wasMounted = adapter.isMounted(target, canonical, backends);

    let mount;
    try {
      mount = await adapter.mount(target, canonical, creds, backends, mountTarget);
    } catch (err) {
      sendAuthError(res, err, creds.source);
      return;
    }

    const note = wasMounted ? undefined : await rememberLogin(kind, target, body, creds);
    const recent = adapter.recentEntry(canonical);
    if (recent) rememberRecent(recent);
    sendJson(res, 200, { ok: true, mount, ...(note ? { note } : {}) });
  }

  /**
   * Passwort-Routen: speichert das Passwort im Schlüsselbund und setzt das Merkzeichen; `update` darf den Zustand im
   * selben Speichervorgang weiter ändern. Ein Schlüsselbund-Fehler wird beantwortet, ein Zustandsfehler nicht – das
   * Passwort liegt dann schon im Schlüsselbund.
   */
  async function storePassword(res, entry, target, password, update) {
    try {
      await savePassword(entry.kind, MOUNT_KINDS[entry.kind].secretKey(target), password, update);
    } catch (err) {
      sendCodedError(res, err);
      return;
    }
    sendJson(res, 200, { ok: true });
  }

  // Passwort-Routen: gespeichertes Passwort zum Ziel des Eintrags entfernen.
  async function deletePassword(res, entry) {
    const target = requireTarget(res, entry);
    if (!target) return;
    try {
      await forgetPassword(entry.kind, MOUNT_KINDS[entry.kind].secretKey(target));
      sendJson(res, 200, { ok: true });
    } catch (err) {
      sendCodedError(res, err);
    }
  }

  // Aushängen braucht keine Konfiguration: Der Eintrag ist geprüft, ob er eingehängt ist, entscheidet /proc/mounts
  // (sonst NOT_MOUNTED).
  async function unmountEntry(res, entry, lazy) {
    try {
      await MOUNT_KINDS[entry.kind].unmount(entry, { lazy: Boolean(lazy) }, backends);
      sendJson(res, 200, { ok: true });
    } catch (err) {
      sendCodedError(res, err);
    }
  }

  // Öffnet einen lokalen Ordner in VS Code (`code`) oder im Dateimanager (`files`).
  function openLocally(openKind, folder, mode) {
    return openKind === 'code' ? workspace.open(folder, mode) : launcher.openInFileManager(folder);
  }

  // Optionaler Pfad eines Mounts: fehlt oder »/« → undefined (Ganz-Host), sonst der normalisierte Pfad.
  // Ungültig: Antwort 400 INVALID_PATH senden und false liefern.
  function parseMountPath(res, body) {
    const parsed = parseFolderPath(body.path);
    if (!parsed.ok) {
      sendJson(res, 400, { error: 'Ungültiger Pfad.', code: 'INVALID_PATH' });
      return false;
    }
    return parsed.path;
  }

  /**
   * Gemeinsame Ladekette von /api/hosts und /api/tray: Zustand fortschreiben (SMB-Gruppen migrieren; bei
   * vollständiger SSH-Konfiguration Gruppen-Hinweise übernehmen und Verwaistes entfernen), bei Änderung speichern,
   * Ansicht bauen.
   */
  function loadView() {
    const { hosts, groupHints, complete } = loadHosts();
    const loaded = stateStore.load();
    const before = JSON.stringify(loaded);
    // /proc/mounts einmal je Anfrage: für die Mounts und den Zustand »wartet« aller Einträge.
    const procMountsText = onAccess.readProcMounts();
    const mountedList = mounts.list(procMountsText);
    let state = migrateSmbGroups(loaded);
    if (complete) {
      const aliases = hosts.map((h) => h.alias);
      state = seedFromHints(state, groupHints, aliases);
      // Während eines Host-Schreibvorgangs passen Konfiguration und Zustand kurz nicht zusammen (Umbenennen).
      if (hostWrites === 0) {
        // Einmalige Vorbelegung »Nur Konfiguration«; eingehängte Hosts bleiben bis zum Aushängen unangetastet.
        state = presetConfigOnly(state, hosts, { skip: (alias) => isAliasMounted(mountedList, alias) });
        state = pruneState(state, aliases);
      }
    }
    if (JSON.stringify(state) !== before) {
      // Ein nicht beschreibbarer Zustandsordner darf die Liste nicht blockieren; alles wird pro Request neu berechnet.
      try {
        stateStore.save(state);
      } catch {
        // Ansicht stimmt auch ohne erfolgreichen Save.
      }
    }
    let smbMounted = [];
    try {
      smbMounted = smb.list();
    } catch {
      smbMounted = [];
    }
    // Die Blockgrenzen (`block`) braucht nur der Server.
    const sent = hosts.map(({ block: _block, ...host }) => host);
    // Zustand »wartet« je Eintrag aus /proc/mounts (#15).
    const access = (entry) => onAccess.state(onAccessName(entry), procMountsText);
    const view = buildView(sent, state, mountedList, buildSmbHosts(state.smb ?? [], smbMounted), { access });
    return { state, complete, smbMounted, view, procMountsText };
  }

  // Zahl laufender Host-Schreibvorgänge (Konfiguration und Zustand); solange > 0, räumt loadView nicht auf.
  let hostWrites = 0;

  async function withHostWrite(fn) {
    hostWrites += 1;
    try {
      return await fn();
    } finally {
      hostWrites -= 1;
    }
  }

  // Bearbeiten und Löschen: vollständige Konfiguration und bekannter Host (sonst 409 bzw. 404 senden, null liefern).
  function requireKnownHost(res, alias) {
    const data = requireComplete(res);
    if (!data) return null;
    const host = requireTarget(res, { kind: KIND.SSH, alias }, data);
    return host ? { data, host } : null;
  }

  // Optionales Boolean-Feld (`remote`, `configOnly`): bei anderem Typ 400 senden, true liefern.
  function rejectBadFlag(res, body, field) {
    if (body[field] === undefined || typeof body[field] === 'boolean') return false;
    sendJson(res, 400, { error: `Ungültiger Wert für ${field}.` });
    return true;
  }

  const rejectBadRemote = (res, body) => rejectBadFlag(res, body, 'remote');

  // Als »Nur Konfiguration« gekennzeichnete SSH-Hosts haben keine Server-Aktionen: 409 senden, true liefern.
  function rejectConfigOnly(res, alias) {
    if (!isConfigOnly(stateStore.load(), alias)) return false;
    sendJson(res, 409, {
      error: 'Dieser Host ist als Nur-Konfiguration gekennzeichnet und hat keine Server-Aktionen.',
      code: 'CONFIG_ONLY'
    });
    return true;
  }

  // Fremde Hosts (außerhalb der eigenen Datei) und eingehängte Hosts sind nicht änderbar: 409 senden, true liefern.
  function rejectNotManaged(res, host) {
    if (host.managed) return false;
    sendJson(res, 409, { error: `Host wird nicht von ${APP_NAME} verwaltet.`, code: 'NOT_MANAGED' });
    return true;
  }

  // Aliase (klein geschrieben) mit laufendem Einhängen bzw. laufendem Schreiben der Host-Datei, je mit Zähler, weil
  // mehrere Einhängungen desselben Hosts gleichzeitig laufen können. Prüfen und Eintragen geschehen ohne `await`
  // dazwischen. Gilt nur im Prozess des Servers; `bin/hostbuddy --automount` läuft separat und ist nicht abgedeckt.
  const mountingAliases = new Map();
  const writingAliases = new Map();

  async function withAliases(map, aliases, fn) {
    const keys = [...new Set(aliases.map((a) => a.toLowerCase()))];
    for (const key of keys) map.set(key, (map.get(key) ?? 0) + 1);
    try {
      return await fn();
    } finally {
      for (const key of keys) {
        const count = map.get(key) - 1;
        if (count > 0) map.set(key, count);
        else map.delete(key);
      }
    }
  }

  function rejectMounted(res, host) {
    if (mountingAliases.has(host.alias.toLowerCase())) {
      sendJson(res, 409, { error: 'Host wird gerade eingehängt.', code: 'MOUNTED' });
      return true;
    }
    if (!isAliasMounted(mounts.list(), host.alias)) return false;
    sendJson(res, 409, { error: 'Erst aushängen.', code: 'MOUNTED' });
    return true;
  }

  /**
   * Zieht ein gemerktes Passwort im Schlüsselbund auf den neuen Alias bzw. Host um (`kind`: SSH oder SMB); liefert bei
   * Fehler einen Hinweis. Liegt das Passwort danach nicht am neuen Schlüssel, fällt dessen Merkzeichen weg, damit
   * Zustand und Schlüsselbund übereinstimmen.
   */
  async function movePassword(oldAlias, newAlias, kind = KIND.SSH) {
    try {
      const password = await secrets.get({ kind, host: oldAlias });
      if (typeof password !== 'string' || password === '') throw new Error('Kein Passwort im Schlüsselbund gefunden.');
      await secrets.set({ kind, host: newAlias, password });
    } catch (err) {
      try {
        stateStore.save(setPasswordFlag(stateStore.load(), passwordKey(kind, newAlias), false));
      } catch {
        // Zustand nicht beschreibbar: Das Einhängen fragt dann ohnehin nach dem Passwort.
      }
      return `Passwort konnte nicht übernommen werden: ${err.message} Bitte neu eingeben.`;
    }
    try {
      await secrets.remove({ kind, host: oldAlias });
    } catch (err) {
      return `Passwort übernommen, der alte Eintrag im Schlüsselbund konnte aber nicht entfernt werden: ${err.message}`;
    }
    return undefined;
  }

  // SMB-Ansicht (Server mit Freigaben) aus Zustand und eingehängten Freigaben.
  function smbViewOf(state, smbMounted) {
    return buildSmbView(
      state.smb ?? [],
      smbMounted,
      (h) => smb.cachedShares(h),
      (h) => smb.isLoaded(h),
      (h) => hasPasswordFlag(state, passwordKey('smb', h))
    );
  }

  const routes = new Map([
    ['GET /api/hosts', async (_req, res) => {
      const { state, complete, view, procMountsText } = loadView();
      const targetList = targetsView(state, home);
      // fstab nur lesen, wenn es Ziele gibt, und dann einmal für alle.
      const texts = { procMountsText, ...(targetList.length > 0 ? { fstabText: onAccess.readFstabText() } : {}) };
      const targets = targetList.map((t) => ({ ...t, fstabUnit: fstabUnitOf(t.target, texts) }));
      sendJson(res, 200, { ...view, favorites: state.favorites, recent: state.recent, persistent: state.persistent ?? [], targets, mountBase: state.mountBase ?? DEFAULT_MOUNT_BASE, mountBaseMigration: state.mountBaseMigration ?? null, complete, codeOpened: workspace.hasOpened(), onAccessAvailable: onAccess.available(), home });
    }],

    ['GET /api/tray', async (_req, res) => {
      const { state, smbMounted, view } = loadView();
      let smbServers = [];
      try {
        smbServers = smbViewOf(state, smbMounted).servers;
      } catch {
        smbServers = [];
      }
      sendJson(res, 200, buildTrayMenu({
        groups: view.groups,
        favorites: normalizeFavorites(state.favorites),
        persistent: normalizePinned(state.persistent),
        smbServers,
        codeOpen: view.settings.codeOpen,
        tray: view.settings.tray
      }));
    }],

    ['POST /api/window', async (_req, res, body) => {
      if (body.force !== true && hasWindow()) {
        sendJson(res, 200, { ok: true, alreadyOpen: true });
        return;
      }
      try {
        await openWindow();
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendJson(res, 500, { error: err?.message || 'Fenster konnte nicht geöffnet werden.', code: 'WINDOW_FAILED' });
      }
    }],

    ['POST /api/quit', async (_req, res) => {
      res.on('finish', () => quit());
      sendJson(res, 200, { ok: true });
    }],

    ['GET /api/keys', async (_req, res) => {
      sendJson(res, 200, listKeys());
    }],

    ['GET /api/events', async (req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });
      res.write(': connected\n\n');
      const client = req.ssmClient ?? 'window';
      onClientConnected(client);
      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        onClientDisconnected(client);
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
    }],

    ['POST /api/mount', async (_req, res, body) => {
      const host = requireTarget(res, { kind: KIND.SSH, alias: body.alias });
      if (!host) return;
      const folder = parseMountPath(res, body);
      if (folder === false) return;
      if (rejectConfigOnly(res, host.alias)) return;
      // isValidPassword lehnt auch Nicht-Strings ab.
      if (body.password !== undefined && !isValidPassword(body.password)) {
        invalidPassword(res);
        return;
      }
      if (writingAliases.has(host.alias.toLowerCase())) {
        sendJson(res, 409, { error: 'Host wird gerade gespeichert. Bitte gleich noch einmal versuchen.', code: 'HOST_BUSY' });
        return;
      }
      await withAliases(mountingAliases, [host.alias], () => handleMount(res, host, { kind: KIND.SSH, alias: body.alias, path: folder }, body));
    }],

    ['POST /api/unmount', async (_req, res, body) => {
      const entry = normalizeEntry({ kind: KIND.SSH, alias: body.alias });
      if (!entry) {
        sendJson(res, 400, { error: 'Ungültiger Host-Alias.', code: 'INVALID_ALIAS' });
        return;
      }
      const folder = parseMountPath(res, body);
      if (folder === false) return;
      await unmountEntry(res, folder === undefined ? entry : { ...entry, path: folder }, body.lazy);
    }],

    ['POST /api/hosts', async (_req, res, body) => {
      const data = requireComplete(res);
      if (!data) return;

      const aliases = data.hosts.map((h) => h.alias);
      if (typeof body.alias === 'string' && aliases.some((a) => a.toLowerCase() === body.alias.toLowerCase())) {
        sendJson(res, 409, { error: 'Alias existiert bereits.', code: 'CONFIG_DUPLICATE', field: 'alias' });
        return;
      }

      const validated = validateHostInput(body, { existingAliases: aliases });
      if (!validated.ok) {
        sendJson(res, 400, rejection(validated));
        return;
      }
      if (rejectBadRemote(res, body) || rejectBadFlag(res, body, 'configOnly')) return;

      // Vorabprüfung gegen einen Schnappschuss: ohne gültige Gruppe entsteht kein Host.
      const choice = parseGroupChoice(body, stateStore.load());
      if (!choice.ok) {
        sendJson(res, 400, rejection(choice));
        return;
      }
      const group = choice.group;

      const written = await runHostFile(res, () => hostFile.upsert({ ...validated.value, group }));
      if (!written) return;
      const result = written.value;

      // Zustand erst nach dem Schreiben laden, damit zwischenzeitliche Änderungen erhalten bleiben.
      try {
        let state = stateStore.load();
        const { alias } = validated.value;
        if (group !== '') state = setHostGroup(ensureGroup(state, group), alias, group);
        // Ohne Angabe beim Anlegen: an (löscht auch den Eintrag eines früher gelöschten gleichnamigen Hosts).
        state = setRemoteEnabled(state, alias, body.remote ?? true);
        state = setConfigOnly(state, alias, body.configOnly ?? false);
        stateStore.save(state);
      } catch {
        sendJson(res, 500, {
          error: 'Host angelegt, Gruppe konnte nicht gespeichert werden',
          code: 'STATE_FAILED'
        });
        return;
      }

      sendJson(res, 200, { ok: true, backupPath: result?.backupPath ?? null });
    }],

    ['POST /api/hosts/update', async (_req, res, body) => {
      const known = requireKnownHost(res, body.alias);
      if (!known) return;
      const { data, host } = known;
      if (rejectNotManaged(res, host) || rejectMounted(res, host)) return;

      // Behält der Host seine Gruppe, wandert sie beim Umbenennen mit dem neuen Alias.
      const keepGroup = keepsGroup(body);
      let group;
      if (!keepGroup) {
        const choice = parseGroupChoice(body, stateStore.load());
        if (!choice.ok) {
          sendJson(res, 400, rejection(choice));
          return;
        }
        group = choice.group;
      }

      const validated = validateHostInput(
        { alias: body.newAlias ?? host.alias, options: body.options },
        { existingAliases: data.hosts.map((h) => h.alias), previousAlias: host.alias }
      );
      if (!validated.ok) {
        sendJson(res, 400, rejection(validated));
        return;
      }
      if (rejectBadRemote(res, body) || rejectBadFlag(res, body, 'configOnly')) return;
      const { alias, options } = validated.value;

      // Auch der neue Alias ist für das Einhängen gesperrt, bis Konfiguration, Zustand und Passwort umgezogen sind.
      await withAliases(writingAliases, [host.alias, alias], async () => {
        // Konfiguration und Zustand als ein Schreibvorgang: dazwischen darf loadView den alten Alias nicht wegräumen.
        const outcome = await withHostWrite(async () => {
          const written = await runHostFile(res, () => hostFile.upsert({ previousAlias: host.alias, alias, options, group }));
          if (!written) return null;
          const result = written.value;
          // Zustand erst nach dem Schreiben laden, damit zwischenzeitliche Änderungen erhalten bleiben.
          const loaded = stateStore.load();
          const renamed = alias !== host.alias;
          let state;
          try {
            state = renamed ? renameSshAlias(loaded, host.alias, alias) : loaded;
            if (!keepGroup) state = applyGroupChoice(state, alias, group);
            if (body.remote !== undefined) state = setRemoteEnabled(state, alias, body.remote);
            if (body.configOnly !== undefined) state = setConfigOnly(state, alias, body.configOnly);
            stateStore.save(state);
          } catch {
            // Nach dem Umbenennen steht in der Config schon der neue Alias, im Zustand noch der alte.
            const error = renamed
              ? 'Host umbenannt, aber der Zustand konnte nicht gespeichert werden: Favoriten, Pins, Gruppe und ein gemerktes Passwort sind nicht übernommen. Bitte neu setzen.'
              : 'Host geändert, aber Gruppe und Einstellungen konnten nicht gespeichert werden.';
            sendJson(res, 500, { error, code: 'STATE_FAILED' });
            return null;
          }
          // Automounts (#15) hängen am Alias: nach Umbenennen oder geänderter Kennzeichnung neu aufbauen.
          const rebuild = renamed || isConfigOnly(loaded, host.alias) !== isConfigOnly(state, alias);
          return {
            result,
            hadPassword: hasPasswordFlag(loaded, passwordKey(KIND.SSH, host.alias)),
            onAccessChange: rebuild ? { down: hostOnAccess(loaded, host.alias), up: hostOnAccess(state, alias), state } : null
          };
        });
        if (!outcome) return;

        // Der Schlüsselbund unterscheidet keine Groß- und Kleinschreibung: nur bei neuem Schlüssel umziehen.
        const keyChanged = alias.toLowerCase() !== host.alias.toLowerCase();
        const note = keyChanged && outcome.hadPassword ? await movePassword(host.alias, alias) : undefined;
        const change = outcome.onAccessChange;
        const onAccessNote = change ? await rebuildOnAccess(change.down, change.up, change.state) : undefined;
        sendJson(res, 200, { ok: true, backupPath: outcome.result?.backupPath ?? null, ...notes(note, onAccessNote) });
      });
    }],

    ['POST /api/hosts/delete', async (_req, res, body) => {
      const known = requireKnownHost(res, body.alias);
      if (!known) return;
      const { host } = known;
      if (rejectMounted(res, host)) return;
      await withAliases(writingAliases, [host.alias], async () => {
        // Vor dem Entfernen lesen: Danach darf loadView Merkzeichen und Ziele jederzeit wegräumen.
        const hadPassword = hasPasswordFlag(stateStore.load(), passwordKey(KIND.SSH, host.alias));
        const armed = hostOnAccess(stateStore.load(), host.alias);

        // Fremde Hosts verlieren nur ihren Block in ihrer Datei; der Rest der Datei bleibt unberührt.
        const removed = await runHostFile(res, () => (host.managed ? hostFile.remove(host.alias) : hostFile.removeForeign(host)));
        if (!removed) return;
        const result = removed.value;

        // Den Zustand räumt pruneState beim nächsten Laden auf. Den Schlüsselbund-Eintrag immer entfernen; ein Fehler
        // ist nur dann einen Hinweis wert, wenn ein Passwort gemerkt war.
        let note;
        try {
          await secrets.remove({ kind: KIND.SSH, host: host.alias });
        } catch (err) {
          if (hadPassword) note = `Passwort konnte nicht entfernt werden: ${err.message}`;
        }
        // Automounts (#15) des Hosts abbauen; der Dienst zählt den Zustand so, wie pruneState ihn gleich aufräumt.
        let onAccessNote;
        let syncNote;
        if (armed.length > 0) {
          onAccessNote = await rebuildOnAccess(armed, [], null);
          const remaining = known.data.hosts.map((h) => h.alias).filter((a) => a !== host.alias);
          syncNote = (await syncAutomount(pruneState(stateStore.load(), remaining))).note;
        }
        sendJson(res, 200, { ok: true, backupPath: result?.backupPath ?? null, ...notes(note, onAccessNote, syncNote) });
      });
    }],

    // Übernimmt einen fremden Host in die eigene Datei. Eingehängt ist kein Hindernis: Alias und Werte bleiben gleich.
    ['POST /api/hosts/adopt', async (_req, res, body) => {
      const known = requireKnownHost(res, body.alias);
      if (!known) return;
      const { host } = known;
      if (host.managed) {
        sendJson(res, 409, { error: `Host wird bereits von ${APP_NAME} verwaltet.`, code: 'ALREADY_MANAGED' });
        return;
      }
      const adopted = await runHostFile(res, () => hostFile.adopt(host));
      if (!adopted) return;
      const result = adopted.value;
      sendJson(res, 200, { ok: true, backupPath: result?.backupPath ?? null });
    }],

    // Kennzeichnet einen SSH-Host (auch fremd) als »Nur Konfiguration« oder hebt es auf; ändert nur den Zustand.
    // Der Automount-Dienst wird abgeglichen, weil gekennzeichnete Hosts nicht mitzählen.
    ['POST /api/hosts/config-only', async (_req, res, body) => {
      if (typeof body.configOnly !== 'boolean') {
        sendJson(res, 400, { error: 'Ungültiger Wert für configOnly.' });
        return;
      }
      const known = requireKnownHost(res, body.alias);
      if (!known) return;
      const { host } = known;
      if (body.configOnly && rejectMounted(res, host)) return;
      // Automounts (#15): beim Kennzeichnen abbauen, beim Aufheben wieder aufbauen – nur bei echter Änderung.
      let down = [];
      let up = [];
      await mutateStateLocal(res, (s) => {
        const next = setConfigOnly(s, host.alias, body.configOnly);
        if (isConfigOnly(s, host.alias) !== body.configOnly) {
          down = hostOnAccess(s, host.alias);
          up = hostOnAccess(next, host.alias);
        }
        return next;
      }, async (next) => {
        const onAccessNote = await rebuildOnAccess(down, up, next);
        return notes(onAccessNote, (await syncAutomount(next)).note);
      });
    }],

    ['POST /api/groups', async (_req, res, body) => {
      await mutateState(res, (s) => createGroup(s, body.name));
    }],

    ['POST /api/groups/rename', async (_req, res, body) => {
      await mutateState(res, (s) => renameGroup(s, body.name, body.newName));
    }],

    ['POST /api/groups/delete', async (_req, res, body) => {
      await mutateState(res, (s) => deleteGroup(s, body.name));
    }],

    ['POST /api/layout', async (_req, res, body) => {
      await mutateState(res, (s, data) =>
        applyLayout(s, body.groups, [
          ...data.hosts.map((h) => h.alias),
          ...(s.smb ?? []).map((server) => smbKey(server.host))
        ]));
    }],

    ['POST /api/groups/collapse', async (_req, res, body) => {
      await mutateStateLocal(res, (s) => setGroupCollapsed(s, body.name, body.collapsed));
    }],

    ['POST /api/settings', async (_req, res, body) => {
      await mutateStateLocal(res, (s) => setSettings(s, body), (next) => ({ settings: next.settings }));
    }],

    ['POST /api/favorites', async (_req, res, body) => {
      // Form und Stufe vor dem Ziel prüfen: Ein ungültiger Eintrag ist 400, nicht 404.
      // Stufe 0 (entfernen) prüft nur die Form; für 1 und 2 muss die Stufe zur Art des Eintrags passen.
      const entry = normalizeFavoriteEntry({ ...body.entry, level: body.level === 0 ? 1 : body.level });
      if (!entry || ![0, 1, 2].includes(body.level)) {
        sendJson(res, 400, { error: 'Ungültiger Favorit.', code: 'INVALID' });
        return;
      }
      const { level: _level, ...target } = entry;
      if (body.level > 0 && target.kind === KIND.SSH && rejectConfigOnly(res, target.alias)) return;
      await mutateEntry(res, target, (s, resolved) => setFavoriteLevel(s, resolved, body.level));
    }],

    ['POST /api/browse', async (_req, res, body) => {
      const host = requireTarget(res, { kind: KIND.SSH, alias: body.alias });
      if (!host) return;
      if (!ALIAS_RE.test(host.alias)) {
        sendJson(res, 400, { error: 'Ungültiger Alias.', code: 'INVALID_ALIAS' });
        return;
      }
      if (rejectConfigOnly(res, host.alias)) return;
      try {
        const result = await remote.listDirs(host.alias, body.path === undefined ? '' : body.path);
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, mapBrowseErrorStatus(err.code), { error: err.message, code: err.code });
      }
    }],

    // Ordnerauswahl und Tab-Ergänzung im Ziel-Dialog: Unterordner im Home (path relativ, '' = Home).
    ['POST /api/local-dirs', async (_req, res, body) => {
      try {
        sendJson(res, 200, await listLocalDirs(body.path ?? '', {
          home,
          base: mountBasePath(stateStore.load(), home),
          procMountsText: onAccess.readProcMounts()
        }));
      } catch (err) {
        sendStateError(res, err);
      }
    }],

    ['GET /api/smb', async (_req, res) => {
      try {
        sendJson(res, 200, smbViewOf(stateStore.load(), smb.list()));
      } catch (err) {
        sendJson(res, 200, { servers: [], error: err?.message || 'SMB-Status nicht lesbar.' });
      }
    }],

    ['POST /api/smb/servers', async (_req, res, body) => {
      await mutateStateLocal(res, (s) => {
        const choice = parseGroupChoice(body, s);
        if (!choice.ok) throw Object.assign(makeCodedError('INVALID', choice.error), { field: choice.field });
        return addSmbServer(s, { host: body.host, user: body.user, domain: body.domain, group: choice.group });
      });
    }],

    ['POST /api/smb/servers/update', async (_req, res, body) => {
      const server = requireTarget(res, { kind: KIND.SMB, host: body.host });
      if (!server) return;
      if (smb.list().some((m) => m.host.toLowerCase() === server.host.toLowerCase())) {
        sendJson(res, 409, { error: 'Erst aushängen.', code: 'MOUNTED' });
        return;
      }
      const newHost = body.newHost ?? server.host;
      // Behält der Server seine Gruppe, wandert sie beim Umbenennen mit dem neuen Schlüssel.
      const keepGroup = keepsGroup(body);
      const hadPassword = hasPasswordFlag(stateStore.load(), passwordKey(KIND.SMB, server.host));
      await mutateStateLocal(res, (s) => {
        let next = editSmbServer(s, server.host, { host: newHost, user: body.user, domain: body.domain });
        if (!keepGroup) {
          const choice = parseGroupChoice(body, s);
          if (!choice.ok) throw Object.assign(makeCodedError('INVALID', choice.error), { field: choice.field });
          next = applyGroupChoice(next, smbKey(newHost), choice.group);
        }
        return next;
      }, async () => {
        // Der Schlüssel (kleingeschrieben) ändert sich nur bei einem anderen Host, nicht bei anderer Schreibweise.
        if (smbKey(newHost) === smbKey(server.host)) return {};
        const note = hadPassword ? await movePassword(server.host, newHost, KIND.SMB) : undefined;
        smb.forget(server.host);
        return note ? { note } : {};
      });
    }],

    ['POST /api/persistent', async (_req, res, body) => {
      const entry = normalizeEntry(body.entry);
      if (!entry || typeof body.persistent !== 'boolean') {
        sendJson(res, 400, { error: 'Ungültiger Eintrag.', code: 'INVALID' });
        return;
      }
      if (body.persistent && entry.kind === KIND.SSH && rejectConfigOnly(res, entry.alias)) return;
      await mutateEntry(res, entry, (s, resolved) => setPersistent(s, resolved, body.persistent), syncAutomount);
    }],

    ['POST /api/targets', async (_req, res, body) => {
      // Eigenes Mount-Ziel (#9) setzen oder entfernen (target null oder leer); nur solange nicht eingehängt. Dazu
      // »Bei Zugriff einhängen« (#15): fehlt `onAccess`, ist es aus (setTarget entfernt ein bestehendes).
      const parsed = parseTargetRequest(res, body);
      if (!parsed) return;
      const { resolved, stored, wanted } = parsed;
      const apply = (s) => setTarget(s, resolved, stored, { shared: body.shared, onAccess: wanted });
      // Trockenlauf: Zustandsfehler (vergebenes oder verschachteltes Ziel, Minuten, Art) vor jeder Seitenwirkung.
      const before = stateStore.load();
      try {
        apply(before);
      } catch (err) {
        sendStateError(res, err);
        return;
      }
      const had = findOnAccess(before, resolved);
      if (!wanted && !had) {
        await mutateStateLocal(res, apply);
        return;
      }
      const ctx = { resolved, stored, wanted, had, before, name: onAccessName(resolved) };
      const oldStored = findTarget(before, resolved)?.target;
      ctx.oldPath = oldStored === undefined ? null : expandTarget(oldStored, home);
      const outcome = wanted ? await enableOnAccess(res, ctx) : await disableOnAccess(res, ctx);
      if (!outcome) return;
      await mutateStateLocal(res, apply, async (next) => {
        const sync = await syncAutomount(next);
        return notes(outcome.linkNote, sync.note);
      });
    }],

    ['POST /api/mount-base', (_req, res, body) => withMigrationLock(res, async () => {
      // Basisverzeichnis wechseln (#8): prüfen und speichern, dann aus dem alten Verzeichnis umziehen.
      const data = requireComplete(res);
      if (!data) return;
      if (typeof body.mountBase !== 'string') {
        sendJson(res, 400, { error: 'Ungültiger Pfad.', code: 'INVALID' });
        return;
      }
      try {
        const state = stateStore.load();
        const oldStored = state.mountBase ?? DEFAULT_MOUNT_BASE;
        const wanted = validateBase(body.mountBase, { home });
        if (wanted.ok && (await realOr(wanted.path)) === (await realOr(mountBasePath(state, home)))) {
          stateStore.save(setMountBase(stateStore.load(), wanted.stored));
          sendJson(res, 200, { ok: true, results: [], pending: false });
          return;
        }
        const checked = await checkMountBase(body.mountBase, {
          home,
          state,
          readProcMounts,
          realpath: (p) => fs.promises.realpath(p),
          readdir: (p) => fs.promises.readdir(p),
          mkdir: (p) => fs.promises.mkdir(p, { recursive: true })
        });
        if (!checked.ok) {
          sendJson(res, 400, { error: checked.message, code: 'INVALID' });
          return;
        }
        // Erst speichern (neue Mounts landen sofort im neuen Verzeichnis), das alte vorläufig als offen merken.
        // Offene alte Verzeichnisse, die auf das neue zeigen, entfallen (Review I-1).
        const others = [];
        for (const f of state.mountBaseMigration?.from ?? []) {
          const abs = expandTarget(f, home);
          if (f !== oldStored && abs && (await realOr(abs)) !== checked.path) others.push(f);
        }
        const from = [...others, oldStored];
        // Zustand neu laden: während der awaits können andere Änderungen (z. B. Favoriten) gespeichert worden sein;
        // übernommen werden nur die Basisverzeichnis-Felder.
        stateStore.save(setMountBaseMigration(setMountBase(stateStore.load(), checked.stored), from));
        sendJson(res, 200, { ok: true, ...(await migrateAll([oldStored], data.hosts)) });
      } catch (err) {
        sendStateError(res, err);
      }
    })],

    ['POST /api/mount-base/retry', (_req, res) => withMigrationLock(res, async () => {
      const data = requireComplete(res);
      if (!data) return;
      try {
        const from = stateStore.load().mountBaseMigration?.from ?? [];
        sendJson(res, 200, { ok: true, ...(await migrateAll(from, data.hosts)) });
      } catch (err) {
        sendStateError(res, err);
      }
    })],

    ['POST /api/favorites/order', async (_req, res, body) => {
      await mutateStateLocal(res, (s) => setFavoritesOrder(s, body.entries));
    }],

    ['POST /api/recent/delete', async (_req, res, body) => {
      await mutateStateLocal(res, (s) => (body.all === true ? clearRecent(s) : removeRecent(s, body.entry)));
    }],

    ['POST /api/smb/servers/delete', async (_req, res, body) => {
      // Eine eingehängte Freigabe des Servers sperrt das Entfernen (sonst bliebe ihr Link am Ziel liegen); ein
      // unbekannter Server bleibt ein 404 aus removeSmbServer.
      const known = typeof body.host === 'string' ? findSmbServer(stateStore.load().smb ?? [], body.host) : undefined;
      if (known && smb.list().some((m) => m.host.toLowerCase() === known.host.toLowerCase())) {
        sendJson(res, 409, { error: 'Erst aushängen.', code: 'MOUNTED' });
        return;
      }
      // Erst entfernen, dann aufräumen: ein unbekannter Server lässt Schlüsselbund und Cache unberührt.
      await mutateStateLocal(res, (s) => removeSmbServer(s, body.host), async () => {
        // Schlüsselbund-Eintrag entfernen (Fehler ignoriert)
        try { await secrets.remove({ kind: 'smb', host: body.host }); } catch {}
        smb.forget(body.host);
      });
    }],

    ['POST /api/smb/password', async (_req, res, body) => {
      const entry = { kind: KIND.SMB, host: body.host };
      const server = requireTarget(res, entry);
      if (!server) return;
      if (!isValidPassword(body.password)) {
        invalidPassword(res);
        return;
      }
      if (body.user !== undefined && !isValidCredField(body.user)) {
        sendJson(res, 400, { error: 'Ungültiger Benutzername.', code: 'INVALID' });
        return;
      }
      if (body.domain !== undefined && !isValidCredField(body.domain)) {
        sendJson(res, 400, { error: 'Ungültige Domain.', code: 'INVALID' });
        return;
      }
      // Passwort ohne Benutzer nicht erlaubt
      const effectiveUser = body.user !== undefined ? body.user : server.user;
      if (!effectiveUser) {
        sendJson(res, 400, { error: 'Benutzername fehlt.', code: 'INVALID' });
        return;
      }
      // Benutzer/Domain im selben Speichervorgang wie das Merkzeichen aktualisieren.
      const hasUserUpdate = body.user !== undefined || body.domain !== undefined;
      await storePassword(res, entry, server, body.password, (st) => (hasUserUpdate
        ? updateSmbServer(st, server.host, { user: body.user ?? server.user, domain: body.domain ?? server.domain })
        : st));
    }],

    ['POST /api/smb/password/delete', async (_req, res, body) => {
      await deletePassword(res, { kind: KIND.SMB, host: body.host });
    }],

    ['POST /api/hosts/password', async (_req, res, body) => {
      const entry = { kind: KIND.SSH, alias: body.alias };
      const host = requireTarget(res, entry);
      if (!host) return;
      if (!isValidPassword(body.password)) {
        invalidPassword(res);
        return;
      }
      if (rejectConfigOnly(res, host.alias)) return;
      // Beim Zugriff kann niemand nach dem Passwort fragen (#15): auch ein Ordner des Hosts sperrt.
      if (hostOnAccess(stateStore.load(), host.alias).length > 0) {
        sendJson(res, 409, { error: 'Erst »Bei Zugriff einhängen« ausschalten.', code: 'CONFLICT' });
        return;
      }
      await storePassword(res, entry, host, body.password);
    }],

    ['POST /api/hosts/password/delete', async (_req, res, body) => {
      await deletePassword(res, { kind: KIND.SSH, alias: body.alias });
    }],

    ['POST /api/smb/shares', async (_req, res, body) => {
      const server = requireTarget(res, { kind: KIND.SMB, host: body.host });
      if (!server) return;
      if (!passwordTypeOk(res, body)) return;

      const state = stateStore.load();
      let creds;
      try {
        creds = await resolveSmbCreds(server, body, state, secrets);
      } catch (err) {
        sendJson(res, 401, { error: err.message, code: 'AUTH_REQUIRED' });
        return;
      }

      let shares;
      try {
        shares = await smb.listShares({
          host: server.host,
          user: creds.user,
          domain: creds.domain,
          password: creds.password
        });
      } catch (err) {
        sendAuthError(res, err, creds.source);
        return;
      }

      const note = await rememberLogin(KIND.SMB, server, body, creds);
      sendJson(res, 200, { ok: true, shares, ...(note ? { note } : {}) });
    }],

    ['POST /api/smb/mount', async (_req, res, body) => {
      const entry = { kind: KIND.SMB, host: body.host, share: body.share };
      const server = requireTarget(res, entry);
      if (!server) return;
      if (!passwordTypeOk(res, body)) return;
      // Den Freigabenamen prüft das Backend beim Einhängen (400 INVALID).
      await handleMount(res, server, entry, body);
    }],

    ['POST /api/smb/unmount', async (_req, res, body) => {
      const entry = normalizeEntry({ kind: KIND.SMB, host: body.host, share: body.share });
      if (!entry) {
        sendJson(res, 400, { error: 'Ungültiger Host oder Freigabename.', code: 'INVALID' });
        return;
      }
      await unmountEntry(res, entry, body.lazy);
    }],

    ['POST /api/smb/open', async (_req, res, body) => {
      // Art und Modus vor jedem Seiteneffekt prüfen (wie bei /api/open).
      const kind = body.kind ?? 'files';
      if (kind !== 'files' && kind !== 'code') {
        sendJson(res, 400, { error: 'Ungültige Öffnen-Art.', code: 'INVALID_KIND' });
        return;
      }
      const mode = body.mode ?? 'replace';
      if (kind === 'code' && !OPEN_MODES.includes(mode)) {
        sendJson(res, 400, { error: 'Ungültiger Öffnungsmodus.', code: 'INVALID' });
        return;
      }
      const server = requireTarget(res, { kind: KIND.SMB, host: body.host, share: body.share });
      if (!server) return;
      const mounted = findShare(smb.list(), server.host, body.share);
      if (!mounted) {
        sendJson(res, 409, { error: 'Freigabe ist nicht eingehängt.', code: 'NOT_MOUNTED' });
        return;
      }
      const openPath = mounted.linkPath ?? mounted.mountpoint;
      try {
        await openLocally(kind, openPath, mode);
        sendJson(res, 200, { ok: true, path: openPath });
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
    }],

    ['POST /api/open', async (_req, res, body) => {
      const host = requireTarget(res, { kind: KIND.SSH, alias: body.alias });
      if (!host) return;

      const remotePath = body.path === undefined ? '' : normalizeRemotePath(body.path);
      if (remotePath === null) {
        sendJson(res, 400, { error: 'Ungültiger Pfad.', code: 'INVALID_PATH' });
        return;
      }

      const kind = body.kind;
      if (kind !== 'code' && kind !== 'files' && kind !== 'remote' && kind !== 'terminal') {
        sendJson(res, 400, { error: 'Ungültige Öffnen-Art.', code: 'INVALID_KIND' });
        return;
      }

      if ((kind === 'remote' || kind === 'terminal') && !ALIAS_RE.test(host.alias)) {
        sendJson(res, 400, { error: 'Ungültiger Alias.', code: 'INVALID_ALIAS' });
        return;
      }

      // Vor dem Start prüfen, damit ein ungültiger Modus ein 400 und kein 500 wird.
      const mode = body.mode ?? 'replace';
      if (kind === 'code' && !OPEN_MODES.includes(mode)) {
        sendJson(res, 400, { error: 'Ungültiger Öffnungsmodus.', code: 'INVALID' });
        return;
      }

      if (rejectConfigOnly(res, host.alias)) return;

      if (kind === 'remote' && !isRemoteEnabled(stateStore.load(), host.alias)) {
        sendJson(res, 409, { error: 'VS Code Remote ist für diesen Host ausgeschaltet.', code: 'REMOTE_DISABLED' });
        return;
      }

      try {
        if (kind === 'remote') {
          await launcher.openRemoteSsh(host.alias, remotePath);
          sendJson(res, 200, { ok: true });
          return;
        }

        if (kind === 'terminal') {
          await launcher.openTerminal(host.alias, remotePath);
          sendJson(res, 200, { ok: true });
          return;
        }

        const mount = findCoveringMount(mounts.list(), host.alias, remotePath);
        if (!mount) {
          sendJson(res, 409, { error: 'Host ist nicht eingehängt.', code: 'NOT_MOUNTED' });
          return;
        }
        const resolved = await resolveOpenPath(mount, remotePath, exists);
        await openLocally(kind, resolved.path, mode);
        sendJson(res, 200, {
          ok: true,
          path: resolved.path,
          ...(resolved.note ? { note: resolved.note } : {})
        });
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
    }]
  ]);

  function serveStatic(res, reqPath, { headOnly = false } = {}) {
    let decoded;
    try {
      decoded = decodeURIComponent(reqPath === '/' ? '/index.html' : reqPath);
    } catch {
      res.writeHead(400);
      res.end('Ungültiger Pfad');
      return;
    }

    const normalized = path.posix.normalize(decoded);
    let realUiDir;
    let realFile;
    try {
      realUiDir = fs.realpathSync(uiDir);
      const candidate = path.join(realUiDir, normalized.replace(/^\/+/, ''));
      realFile = fs.realpathSync(candidate);
    } catch {
      res.writeHead(404);
      res.end('Nicht gefunden');
      return;
    }

    if (!realFile.startsWith(realUiDir + path.sep) || !fs.statSync(realFile).isFile()) {
      res.writeHead(404);
      res.end('Nicht gefunden');
      return;
    }

    const ext = path.extname(realFile).toLowerCase();
    const contentType = CONTENT_TYPES[ext] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': contentType });
    if (headOnly) {
      res.end();
      return;
    }
    const stream = fs.createReadStream(realFile);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  return async (req, res) => {
    const method = req.method ?? 'GET';
    const urlPath = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;

    if (method === 'POST' && urlPath === '/auth') {
      try {
        const body = await readBodyText(req, AUTH_MAX_BYTES);
        guard.exchange(req, res, body);
      } catch (err) {
        res.writeHead(err.status ?? 400);
        res.end(err.message);
      }
      return;
    }

    const auth = guard.check(req, { mutating: method !== 'GET' && method !== 'HEAD' });
    if (!auth.ok) {
      sendJson(res, auth.status, { error: auth.message });
      return;
    }
    // Art des Clients (Fenster mit Cookie oder Erweiterung mit Schlüssel) für die SSE-Zählung.
    req.ssmClient = auth.client;

    const handler = routes.get(`${method} ${urlPath}`);
    if (handler) {
      let body = {};
      if (method === 'POST' && urlPath.startsWith('/api/')) {
        try {
          const raw = await readBodyText(req, JSON_MAX_BYTES);
          try {
            body = raw ? JSON.parse(raw) : {};
          } catch {
            // Die Node-Meldung zitiert Teile des Bodys (ggf. ein Passwort).
            sendJson(res, 400, { error: 'Ungültiges JSON.' });
            return;
          }
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            sendJson(res, 400, { error: 'JSON-Objekt erwartet.' });
            return;
          }
        } catch (err) {
          sendJson(res, err.status ?? 400, { error: err.message });
          return;
        }
      }
      try {
        await handler(req, res, body);
      } catch (err) {
        if (res.headersSent) {
          res.destroy();
        } else {
          sendJson(res, 500, { error: err?.message || 'Interner Fehler.', code: 'INTERNAL' });
        }
      }
      return;
    }

    if (urlPath.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Unbekannte API-Route.' });
      return;
    }

    if (method === 'GET' || method === 'HEAD') {
      serveStatic(res, urlPath, { headOnly: method === 'HEAD' });
      return;
    }

    sendJson(res, 405, { error: 'Methode nicht erlaubt.' });
  };
}
