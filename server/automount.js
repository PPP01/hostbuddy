import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveStoredPassword, resolveSmbCreds } from './credentials.js';
import { redactSecret } from './errors.js';
import { createMounts, findMount } from './mounts.js';
import { createSecrets } from './secrets.js';
import { createSmb, defaultProbe } from './smb.js';
import { run as defaultRun } from './run.js';
import { findHost, parseSshConfig } from './sshconfig.js';
import { entryKey, loadState } from './state.js';
import { procMountsReader } from './index.js';

const PERMANENT_CODES = new Set(['INVALID', 'INVALID_ALIAS', 'UNKNOWN_HOST', 'UNKNOWN_SERVER', 'AUTH_FAILED', 'NOT_INSTALLED']);
const DEFAULT_GRACE_MS = 300000;
const MEMORY_FILE = 'automount.json';

/** Ordnet einen Fehler als dauerhaft (nicht erneut versuchen) oder vorübergehend ein. */
export function classifyError(err) {
  const code = err?.code;
  if (PERMANENT_CODES.has(code)) return 'permanent';
  if (code === 'AUTH_REQUIRED' && !err.keyringCode) return 'permanent';
  if (err?.keyringCode === 'NO_KEYRING') return 'permanent';
  if (code === 'MOUNT_FAILED' && typeof err.message === 'string' && err.message.includes('Host-Schlüssel unbekannt')) {
    return 'permanent';
  }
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

/** Hängt alle dauerhaften Einträge ein; gibt Ergebnisse und Exit-Code zurück. */
export async function runAutomount(deps) {
  const { loadHosts, mounts, smb, secrets, notify, memory: runMemory, now, log, graceMs = DEFAULT_GRACE_MS } = deps;

  let state;
  try {
    state = deps.loadState();
  } catch {
    return { exitCode: 0, results: [] };
  }
  const entries = Array.isArray(state?.persistent) ? state.persistent : [];
  if (entries.length === 0) return { exitCode: 0, results: [] };

  const memory = runMemory.load();
  const firstRunAt = memory.firstRunAt && !Number.isNaN(Date.parse(memory.firstRunAt)) ? memory.firstRunAt : now().toISOString();
  const deadline = now().getTime() - Date.parse(firstRunAt) > graceMs;
  const notified = new Set(memory.notified);
  // Sofort sichern: Wird der Lauf von systemd abgebrochen (TimeoutStartSec), bleibt die Frist erhalten.
  const persist = () => runMemory.save({ firstRunAt, notified: [...notified] });
  persist();

  const results = [];
  let transientFailure = false;

  for (const entry of entries) {
    const key = entryKey(entry);
    // Nach der Frist sind gemeldete Einträge endgültig erledigt.
    if (deadline && notified.has(key)) continue;
    const isSmb = entry.kind === 'smb';
    const label = isSmb ? `${entry.host} / ${entry.share}` : entry.path ? `${entry.alias}:${entry.path}` : entry.alias;
    let password;
    let usedKeyringPassword = false;
    try {
      let outcome;
      if (isSmb) {
        const server = (state.smb ?? []).find((s) => s.host.toLowerCase() === entry.host.toLowerCase());
        if (!server) throw Object.assign(new Error('Unbekannter SMB-Server.'), { code: 'UNKNOWN_SERVER' });
        const alreadyMounted = smb
          .list()
          .some((m) => m.host.toLowerCase() === entry.host.toLowerCase() && m.share.toLowerCase() === entry.share.toLowerCase());
        if (alreadyMounted) {
          outcome = 'skipped';
        } else {
          const creds = await resolveSmbCreds(server, {}, state, secrets);
          password = creds.password;
          usedKeyringPassword = creds.source === 'keyring';
          await smb.mount({ host: entry.host, share: entry.share, user: creds.user, domain: creds.domain, password: creds.password });
          outcome = 'mounted';
        }
      } else {
        const host = findHost(loadHosts().hosts, entry.alias);
        if (!host) throw Object.assign(new Error('Unbekannter Host-Alias.'), { code: 'UNKNOWN_HOST' });
        const alreadyMounted = findMount(mounts.list(), entry.alias, entry.path ?? '/') !== undefined;
        if (alreadyMounted) {
          outcome = 'skipped';
        } else {
          const resolved = await resolveStoredPassword('ssh', entry.alias, {}, state, secrets);
          password = resolved.password;
          usedKeyringPassword = resolved.source === 'keyring';
          const mountOpts = { ...(password ? { password } : {}), ...(entry.path ? { path: entry.path } : {}) };
          await mounts.mount(entry.alias, Object.keys(mountOpts).length > 0 ? mountOpts : undefined);
          outcome = 'mounted';
        }
      }
      results.push({ key, label, status: outcome });
      log(`${label}: ${outcome === 'mounted' ? 'eingehängt' : 'übersprungen'}`);
    } catch (err) {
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
  }

  persist();
  return { exitCode: transientFailure ? 1 : 0, results };
}

export async function main() {
  const home = process.env.HOME || os.homedir();
  const statePath = path.join(home, '.config', 'ssh-mounter', 'state.json');
  const sshConfigPath = path.join(home, '.ssh', 'config');
  const mountsBase = path.join(home, 'mnt');
  const runtimeDir = process.env.XDG_RUNTIME_DIR;

  const readProcMounts = procMountsReader();
  const deps = {
    loadState: () => loadState(statePath),
    loadHosts: () => parseSshConfig(sshConfigPath, { home }),
    mounts: createMounts({ base: mountsBase, readProcMounts }),
    smb: createSmb({
      base: mountsBase,
      mountRoot: process.env.SSM_CIFS_MOUNT_ROOT || `/run/ssm-cifs/mnt/${process.getuid()}`,
      readProcMounts,
      helper: process.env.SSM_CIFS_HELPER || '/usr/local/sbin/ssm-cifs',
      run: defaultRun,
      probe: process.env.SSM_SMB_PROBE === '0' ? async () => true : defaultProbe
    }),
    secrets: createSecrets(),
    notify: async (text) => {
      // Fehlt notify-send (spawnError ENOENT), bleibt es bei der Logzeile.
      await defaultRun('notify-send', ['--app-name=ssh-mounter', 'ssh-mounter', text], { timeoutMs: 5000 });
    },
    memory: createRunMemory(runtimeDir ? path.join(runtimeDir, 'ssh-mounter') : null),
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
    process.stderr.write(`ssh-mounter-automount fehlgeschlagen: ${err?.message ?? err}\n`);
    process.exitCode = 1;
  });
}
