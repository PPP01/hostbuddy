import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from './api.js';
import { createAutomountService } from './automountService.js';
import { createLauncher } from './launch.js';
import { acquireLock, createIdleWatcher } from './lifecycle.js';
import { createMounts } from './mounts.js';
import { createGuard } from './security.js';
import { appendHost, listKeys, parseSshConfig } from './sshconfig.js';
import { createRemote } from './remote.js';
import { createSecrets } from './secrets.js';
import { createSmb, defaultProbe } from './smb.js';
import { run as defaultRun } from './run.js';
import { loadState, migrateStateFile, saveState } from './state.js';
import { createWorkspace } from './workspace.js';

export const pathExists = (p) => fs.promises.access(p).then(() => true, () => false);

function buildStartHtml(port, token) {
  return (
    '<!doctype html><html><head><meta charset="utf-8"><title>ssh-mounter</title></head><body>' +
    `<form id="auth" method="post" action="http://127.0.0.1:${port}/auth">` +
    `<input type="hidden" name="t" value="${token}">` +
    '<noscript><button type="submit">ssh-mounter öffnen</button></noscript>' +
    '</form><script>document.getElementById("auth").submit();</script></body></html>'
  );
}

export function procMountsReader(env = process.env) {
  const file = env.SSM_PROC_MOUNTS;
  if (!file) return undefined;
  return () => fs.readFileSync(file, 'utf8');
}

export function procMountsNotice(env = process.env) {
  const file = env.SSM_PROC_MOUNTS;
  if (!file) return '';
  return `Hinweis: SSM_PROC_MOUNTS aktiv – Mount-Zustand kommt aus ${file}, nicht aus /proc/mounts.\n`;
}

const CIFS_HINTS = [
  ['SSM_CIFS_HELPER', 'CIFS-Helfer'],
  ['SSM_CIFS_MOUNT_ROOT', 'Mount-Baum']
];

export function cifsNotice(env = process.env) {
  let out = '';
  for (const [key, label] of CIFS_HINTS) {
    if (env[key]) out += `Hinweis: ${key} aktiv – ${label}: ${env[key]}.\n`;
  }
  return out;
}

export function main() {
  const home = process.env.HOME || os.homedir();
  const graceMs = Number(process.env.SSM_IDLE_GRACE_MS ?? 30000);
  const startupMs = Number(process.env.SSM_STARTUP_MS ?? 30000);

  process.umask(0o077);

  const procNotice = procMountsNotice();
  if (procNotice) process.stderr.write(procNotice);
  const cifsHints = cifsNotice();
  if (cifsHints) process.stderr.write(cifsHints);

  const cacheDir = path.join(home, '.cache', 'ssh-mounter');
  fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(cacheDir, 0o700);

  const lockPath = path.join(cacheDir, 'lock');
  const lock = acquireLock(lockPath);
  if (!lock) {
    process.stderr.write('ssh-mounter läuft bereits.\n');
    process.exit(1);
  }

  const startHtmlPath = path.join(cacheDir, 'start.html');
  const sshDir = path.join(home, '.ssh');
  const sshConfigPath = path.join(sshDir, 'config');
  const statePath = path.join(home, '.config', 'ssh-mounter', 'state.json');
  const mountsBase = path.join(home, 'mnt');
  const uiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui', 'dist');
  const automountService = createAutomountService({
    unitDir: path.join(home, '.config', 'systemd', 'user'),
    rootDir: fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')),
    run: defaultRun
  });

  // Alte Zustandsdatei (defaultPath) vor dem Start auf das Favoriten-Format umschreiben.
  try {
    migrateStateFile(statePath);
  } catch (err) {
    // loadState migriert beim Lesen ohnehin; der Start soll daran nicht scheitern.
    process.stderr.write(`Hinweis: state.json konnte nicht migriert werden: ${err?.message ?? err}\n`);
  }

  const bootstrapToken = crypto.randomBytes(32).toString('hex');

  function removeStartHtml() {
    try {
      fs.unlinkSync(startHtmlPath);
    } catch {
      // Ignorieren
    }
  }

  let server;
  let watcher;
  let shuttingDown = false;

  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    watcher?.stop();
    removeStartHtml();
    lock.release();
    if (server) {
      server.closeAllConnections?.();
      server.close(() => process.exit(0));
    } else {
      process.exit(0);
    }
  }

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  watcher = createIdleWatcher({ graceMs, startupMs, onIdle: shutdown });

  let appHandler = null;
  server = http.createServer((req, res) => {
    Promise.resolve()
      .then(() => appHandler(req, res))
      .catch(() => {
        if (res.headersSent) {
          res.destroy();
        } else {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Interner Fehler');
        }
      });
  });

  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    const guard = createGuard({
      bootstrapToken,
      hostHeader: `127.0.0.1:${port}`,
      onExchanged: removeStartHtml
    });

    const launcher = createLauncher();
    const smb = createSmb({
      base: mountsBase,
      mountRoot: process.env.SSM_CIFS_MOUNT_ROOT || `/run/ssm-cifs/mnt/${process.getuid()}`,
      readProcMounts: procMountsReader(),
      helper: process.env.SSM_CIFS_HELPER || '/usr/local/sbin/ssm-cifs',
      run: defaultRun,
      probe: process.env.SSM_SMB_PROBE === '0' ? async () => true : defaultProbe
    });
    appHandler = createApp({
      guard,
      mounts: createMounts({ base: mountsBase, readProcMounts: procMountsReader() }),
      secrets: createSecrets(),
      launcher,
      workspace: createWorkspace({ file: path.join(cacheDir, 'ssh-mounter.code-workspace'), launcher }),
      remote: createRemote(),
      smb,
      automountService,
      loadHosts: () => parseSshConfig(sshConfigPath, { home }),
      addHost: (input) => appendHost(sshConfigPath, input, { home }),
      stateStore: {
        load: () => loadState(statePath),
        save: (state) => saveState(statePath, state)
      },
      listKeys: () => listKeys(sshDir),
      exists: pathExists,
      uiDir,
      onClientConnected: () => watcher.connected(),
      onClientDisconnected: () => watcher.disconnected()
    });

    fs.writeFileSync(startHtmlPath, buildStartHtml(port, bootstrapToken), { encoding: 'utf8', mode: 0o600 });
    fs.chmodSync(startHtmlPath, 0o600);
    process.stdout.write(`READY file://${startHtmlPath}\n`);

    // Dienst beim Start abgleichen (verschobenes Projekt, von Hand deaktiviert); Fehler nur auf stderr.
    Promise.resolve()
      .then(() => automountService.sync(loadState(statePath).persistent.length))
      .then((r) => {
        if (r?.note) process.stderr.write(`Hinweis: ${r.note}\n`);
      })
      .catch((err) => process.stderr.write(`Hinweis: Dienstabgleich fehlgeschlagen: ${err?.message ?? err}\n`));
  });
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
  try {
    main();
  } catch (err) {
    process.stderr.write(`ssh-mounter konnte nicht starten: ${err?.message ?? err}\n`);
    process.exit(1);
  }
}
