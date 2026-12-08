import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { redactSecret } from './errors.js';
import { createBackends } from './backends.js';
import { MOUNT_KINDS } from './kinds.js';
import { createSecrets } from './secrets.js';
import { run as defaultRun } from './run.js';
import { parseSshConfig } from './sshconfig.js';
import { entryKey, isConfigOnly, loadState, mountBasePath, onAccessTargets, resolveMountTarget, smbLinkTargets } from './state.js';
import { onAccessLinks, onAccessName } from './onAccess.js';
import { expandTarget } from './targets.js';
import { APP_ID, APP_NAME, statePath as appStatePath } from './appId.js';

const PERMANENT_CODES = new Set(['INVALID', 'INVALID_ALIAS', 'UNKNOWN_HOST', 'UNKNOWN_SERVER', 'AUTH_FAILED', 'NOT_INSTALLED', 'HOSTKEY_UNKNOWN']);
const DEFAULT_GRACE_MS = 300000;
const MEMORY_FILE = 'automount.json';

/** Ordnet einen Fehler als dauerhaft (nicht erneut versuchen) oder vorübergehend ein. */
export function classifyError(err) {
  const code = err?.code;
  if (err?.permanent === true) return 'permanent';
  if (PERMANENT_CODES.has(code)) return 'permanent';
  if (code === 'AUTH_REQUIRED' && !err.keyringCode) return 'permanent';
  if (err?.keyringCode === 'NO_KEYRING') return 'permanent';
  return 'transient';
}

/**
 * Gedächtnis je Sitzung (liegt in XDG_RUNTIME_DIR): erster Lauf und bereits gemeldete Einträge.
 * Ohne Verzeichnis oder bei Dateifehlern bleibt es leer und wirkungslos.
 */
export function createRunMemory(dir) {
  const empty = () => ({ firstRunAt: null, notified: [] });
  const file = dir ? path.join(dir, MEMORY_FILE) : null;
  return {
    load() {
      if (!file) return empty();
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        return {
          firstRunAt: typeof raw?.firstRunAt === 'string' ? raw.firstRunAt : null,
          notified: Array.isArray(raw?.notified) ? raw.notified.filter((k) => typeof k === 'string') : []
        };
      } catch {
        return empty();
      }
    },
    save(memory) {
      if (!file) return;
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.chmodSync(dir, 0o700);
        fs.writeFileSync(file, JSON.stringify({ firstRunAt: memory.firstRunAt, notified: memory.notified }), { encoding: 'utf8', mode: 0o600 });
        fs.chmodSync(file, 0o600);
      } catch {
        // Ohne Gedächtnis gibt es höchstens eine doppelte Meldung.
      }
    }
  };
}

function describeError(err, kind, deadline, usedKeyringPassword) {
  if (err?.code === 'AUTH_FAILED' && usedKeyringPassword) return 'Gespeichertes Passwort wurde abgelehnt.';
  if (err?.code === 'AUTH_REQUIRED' && !err.keyringCode) {
    return 'Anmeldung erforderlich – Passwort in der App über »Passwort…« speichern.';
  }
  const message = err?.message ?? String(err);
  if (kind === 'transient' && deadline) return `nicht erreichbar (${message}).`;
  return message;
}

/**
 * Hängt alle dauerhaften Einträge ein und schaltet die Automounts für »Bei Zugriff einhängen« (#15) scharf;
 * gibt Ergebnisse und Exit-Code zurück.
 */
export async function runAutomount(deps) {
  const { loadHosts, mounts, smb, onAccess, secrets, notify, memory: runMemory, now, log, graceMs = DEFAULT_GRACE_MS } = deps;

  let state;
  try {
    state = deps.loadState();
  } catch {
    return { exitCode: 0, results: [] };
  }
  const entries = Array.isArray(state?.persistent) ? state.persistent : [];
  const accessTargets = onAccessTargets(state);
  if (entries.length === 0 && accessTargets.length === 0) return { exitCode: 0, results: [] };

  const memory = runMemory.load();
  const firstRunAt = memory.firstRunAt && !Number.isNaN(Date.parse(memory.firstRunAt)) ? memory.firstRunAt : now().toISOString();
  const deadline = now().getTime() - Date.parse(firstRunAt) > graceMs;
  const notified = new Set(memory.notified);
  // Sofort sichern: Wird der Lauf von systemd abgebrochen (TimeoutStartSec), bleibt die Frist erhalten.
  const persist = () => runMemory.save({ firstRunAt, notified: [...notified] });
  persist();

  const results = [];
  let transientFailure = false;

  async function fail(err, { key, label, password, usedKeyringPassword = false }) {
    const kind = classifyError(err);
    const message = redactSecret(describeError(err, kind, deadline, usedKeyringPassword), password);
    results.push({ key, label, status: 'failed', kind, message });
    log(`${label}: ${message}`);
    if (kind === 'transient' && !deadline) transientFailure = true;
    if ((kind === 'permanent' || deadline) && !notified.has(key)) {
      notified.add(key);
      persist();
      try {
        await notify(`${label}: ${message}`);
      } catch {
        // Benachrichtigung ist nur ein Zusatz; die Logzeile steht bereits.
      }
    }
  }

  const backends = { mounts, smb };
  // Die SSH-Konfiguration wird erst beim ersten SSH-Eintrag gelesen (nicht für SMB) und im try, damit ein Lesefehler
  // nur diesen Eintrag scheitern lässt; gemerkt wird sie nur nach erfolgreichem Lesen.
  let hosts;
  const context = { state, get hosts() { hosts ??= loadHosts().hosts; return hosts; } };

  for (const entry of entries) {
    // Nur-Konfiguration-Hosts (#18) bleiben im Zustand, werden aber nicht eingehängt – auch nicht als Fehler gemeldet.
    if (entry.kind === 'ssh' && isConfigOnly(state, entry.alias)) continue;
    const key = entryKey(entry);
    // Nach der Frist sind gemeldete Einträge endgültig erledigt.
    if (deadline && notified.has(key)) continue;
    const adapter = MOUNT_KINDS[entry.kind];
    const label = adapter.label(entry);
    let password;
    let usedKeyringPassword = false;
    try {
      const target = adapter.findTarget(entry, context);
      if (!target) throw adapter.unknownError();
      const canonical = adapter.targetEntry(target, entry);
      let outcome = 'skipped';
      if (!adapter.isMounted(target, canonical, backends)) {
        const creds = await adapter.resolveCreds(target, {}, state, secrets);
        password = creds.password;
        usedKeyringPassword = creds.source === 'keyring';
        await adapter.mount(target, canonical, creds, backends, resolveMountTarget(state, canonical, deps.home));
        outcome = 'mounted';
      }
      results.push({ key, label, status: outcome });
      log(`${label}: ${outcome === 'mounted' ? 'eingehängt' : 'übersprungen'}`);
    } catch (err) {
      await fail(err, { key, label, password, usedKeyringPassword });
    }
  }

  // Einhängen bei Zugriff (#15): scharf schalten, eingehängt wird erst beim Zugriff durch den Kernel-Automount.
  for (const { entry, target, idleMinutes, followSymlinks } of accessTargets) {
    const key = entryKey(entry);
    if (deadline && notified.has(key)) continue;
    const label = MOUNT_KINDS[entry.kind].label(entry);
    try {
      const resolved = resolveMountTarget(state, entry, deps.home);
      if (!resolved) {
        results.push({ key, label, status: 'skipped' });
        log(`${label}: Ziel ${target} ungültig – übersprungen`);
        continue;
      }
      const name = onAccessName(entry);
      // Ein bereits eingehängtes Ziel nie neu scharf schalten: Das würde die laufende Verbindung kappen.
      if (onAccess.state(name) !== 'mounted') {
        // Ohne Agent bleibt der Automount bis zum nächsten Scharfschalten ohne Schlüssel – Spur im Log (kein Verhaltenswechsel).
        if (onAccess.agentSocket?.() === '-') log(`${label}: scharf ohne SSH-Agent (SSH_AUTH_SOCK fehlt oder liegt nicht unter /run/user/<uid>/)`);
        try {
          await onAccess.arm({ name, alias: entry.alias, remotePath: entry.path, idleMinutes, followSymlinks });
        } catch (err) {
          // BUSY: Der Helfer hat den Automount schon (anderer Lauf oder Server) – das gilt als scharf.
          if (err?.code !== 'BUSY') throw err;
        }
      }
      onAccess.syncLink(resolved.path, name, true);
      results.push({ key, label, status: 'armed' });
      log(`${label}: scharf`);
    } catch (err) {
      await fail(err, { key, label });
    }
  }

  persist();
  return { exitCode: transientFailure ? 1 : 0, results };
}

export async function main({ run } = {}) {
  const home = process.env.HOME || os.homedir();
  const statePath = appStatePath(home);
  const sshConfigPath = path.join(home, '.ssh', 'config');
  const runtimeDir = process.env.XDG_RUNTIME_DIR;

  // Eigene SMB-Ziele (#9) aus dem Zustand, damit Links an Zielen statt unter ~/mnt entstehen.
  const { mounts, smb, onAccess } = createBackends({
    home,
    run,
    linkTargets: () => smbLinkTargets(loadState(statePath), home),
    // Einhängen bei Zugriff (#15): Name im Helferbaum → Link, damit eingehängte Automounts ihren Link bekommen.
    links: () => onAccessLinks(loadState(statePath), home),
    // Basisverzeichnis (#8) und alte Verzeichnisse eines offenen Umzugs, bei jedem Zugriff aus dem Zustand.
    mountBase: () => mountBasePath(loadState(statePath), home),
    ownBases: () => (loadState(statePath).mountBaseMigration?.from ?? []).map((f) => expandTarget(f, home)).filter(Boolean)
  });
  const deps = {
    home,
    loadState: () => loadState(statePath),
    loadHosts: () => parseSshConfig(sshConfigPath, { home }),
    mounts,
    smb,
    onAccess,
    secrets: createSecrets(),
    notify: async (text) => {
      // Fehlt notify-send (spawnError ENOENT), bleibt es bei der Logzeile.
      await defaultRun('notify-send', [`--app-name=${APP_ID}`, APP_NAME, text], { timeoutMs: 5000 });
    },
    memory: createRunMemory(runtimeDir ? path.join(runtimeDir, APP_ID) : null),
    now: () => new Date(),
    log: (line) => process.stdout.write(`${line}\n`)
  };
  const { exitCode } = await runAutomount(deps);
  process.exitCode = exitCode;
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  main().catch((err) => {
    process.stderr.write(`${APP_ID}-automount fehlgeschlagen: ${err?.message ?? err}\n`);
    process.exitCode = 1;
  });
}
