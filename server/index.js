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
import { createBackends } from './backends.js';
import { onAccessLinks } from './onAccess.js';
import { createBrowser } from './browser.js';
import { endpointPath, removeEndpoint, writeEndpoint } from './endpoint.js';
import { createGuard } from './security.js';
import { listKeys, parseSshConfig } from './sshconfig.js';
import { createHostFile } from './hostfile.js';
import { createRemote } from './remote.js';
import { createSecrets } from './secrets.js';
import { run as defaultRun } from './run.js';
import { loadState, loginRunCount, migrateStateFile, mountBasePath, saveState, smbLinkTargets } from './state.js';
import { expandTarget } from './targets.js';
import { procMountsReader, readSystemProcMounts } from './procmounts.js';
import { createWorkspace } from './workspace.js';
import { migrateLegacy } from './legacy.js';
import { APP_ID, APP_NAME, LEGACY_IDS, cacheDir as appCacheDir, hostFilePath, startFilePath, statePath as appStatePath } from './appId.js';

// Gültigkeit eines Einmal-Tokens (und seiner Startdatei) für ein neues Fenster.
const TOKEN_TTL_MS = 60000;

export const pathExists =(p) => fs.promises.access(p).then(() => true, () => false);

function buildStartHtml(port, token) {
  return (
    '<!doctype html><html><head><meta charset="utf-8"><title>' + APP_NAME + '</title></head><body>' +
    `<form id="auth" method="post" action="http://127.0.0.1:${port}/auth">` +
    `<input type="hidden" name="t" value="${token}">` +
    '<noscript><button type="submit">' + APP_NAME + ' öffnen</button></noscript>' +
    '</form><script>document.getElementById("auth").submit();</script></body></html>'
  );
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

export async function main() {
  const home = process.env.HOME || os.homedir();
  const graceMs = Number(process.env.SSM_IDLE_GRACE_MS ?? 30000);
  const startupMs = Number(process.env.SSM_STARTUP_MS ?? 30000);

  process.umask(0o077);

  const procNotice = procMountsNotice();
  if (procNotice) process.stderr.write(procNotice);
  const cifsHints = cifsNotice();
  if (cifsHints) process.stderr.write(cifsHints);

  // Daten aus dem früheren Namen vor allem anderen übernehmen; idempotent, wirft nie.
  const legacy = await migrateLegacy({ home });
  for (const m of legacy.moved) process.stderr.write(`Übernommen aus ${LEGACY_IDS[0]}: ${m}\n`);
  for (const n of legacy.notes) process.stderr.write(`Hinweis: ${n}\n`);

  const cacheDir = appCacheDir(home);
  fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(cacheDir, 0o700);

  const lockPath = path.join(cacheDir, 'lock');
  const lock = acquireLock(lockPath);
  if (!lock) {
    process.stderr.write(`${APP_NAME} läuft bereits.\n`);
    process.exit(1);
  }

  const sshDir = path.join(home, '.ssh');
  const sshConfigPath = path.join(sshDir, 'config');
  const statePath = appStatePath(home);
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

  // Zugang der GNOME-Erweiterung (X-SSM-Key); steht nur in endpoint.json (0600).
  const clientKey = crypto.randomBytes(32).toString('hex');
  const endpointFile = endpointPath(home);
  const browser = createBrowser({ env: process.env, profileDir: path.join(cacheDir, 'profile') });
  // Offene Startdateien je Token; sie verschwinden beim Einlösen, nach Ablauf oder beim Beenden.
  const startFiles = new Map();
  let windowClients = 0;

  function removeStartFile(token) {
    const entry = startFiles.get(token);
    if (!entry) return;
    startFiles.delete(token);
    clearTimeout(entry.timer);
    fs.rmSync(entry.file, { force: true });
  }

  let server;
  let watcher;
  let shuttingDown = false;

  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    watcher?.stop();
    for (const token of [...startFiles.keys()]) removeStartFile(token);
    removeEndpoint(endpointFile, process.pid);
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
      .catch((err) => {
        console.error(err?.stack || err?.message || err);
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
      hostHeader: `127.0.0.1:${port}`,
      clientKey,
      tokenTtlMs: TOKEN_TTL_MS,
      onExchanged: removeStartFile
    });

    // Neues Fenster: eigenes Einmal-Token in eigener Startdatei. Die feste start.html ergibt eine stabile
    // Fensterkennung, über die das Dock das Fenster dem Starter zuordnet (#13). Ist sie noch nicht eingelöst,
    // bekommt ein zweites Fenster eine Zufallsdatei, damit kein Token überschrieben wird.
    async function openWindow() {
      const token = guard.issueToken();
      const fixed = startFilePath(home);
      const fixedBusy = [...startFiles.values()].some((entry) => entry.file === fixed);
      const file = fixedBusy ? path.join(cacheDir, `start-${crypto.randomBytes(8).toString('hex')}.html`) : fixed;
      // Neu anlegen statt überschreiben: Rechte einer übrig gebliebenen Datei werden nie übernommen.
      fs.rmSync(file, { force: true });
      fs.writeFileSync(file, buildStartHtml(port, token), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      const timer = setTimeout(() => removeStartFile(token), TOKEN_TTL_MS);
      timer.unref();
      startFiles.set(token, { file, timer });
      try {
        await browser.open(`file://${file}`);
      } catch (err) {
        removeStartFile(token);
        throw err;
      }
    }

    const launcher = createLauncher();
    // Eigene SMB-Ziele (#9) aus dem Zustand, damit Links an Zielen statt unter ~/mnt entstehen.
    const { mounts, smb, mountRoot, onAccess } = createBackends({
      home,
      linkTargets: () => smbLinkTargets(loadState(statePath), home),
      // Einhängen bei Zugriff (#15): eingehängte Automounts stehen mit ihrem Link in der Mount-Liste.
      links: () => onAccessLinks(loadState(statePath), home),
      // Basisverzeichnis (#8) und alte Verzeichnisse eines offenen Umzugs, bei jedem Zugriff aus dem Zustand.
      mountBase: () => mountBasePath(loadState(statePath), home),
      ownBases: () => (loadState(statePath).mountBaseMigration?.from ?? []).map((f) => expandTarget(f, home)).filter(Boolean)
    });
    const hostFile = createHostFile({
      configPath: sshConfigPath,
      managedPath: hostFilePath(home),
      home,
      groupsOf: () => {
        const s = loadState(statePath);
        return { groups: s.groups, hostGroup: s.hostGroup };
      }
    });
    appHandler = createApp({
      guard,
      mounts,
      secrets: createSecrets(),
      launcher,
      workspace: createWorkspace({ file: path.join(cacheDir, `${APP_ID}.code-workspace`), launcher }),
      remote: createRemote(),
      smb,
      onAccess,
      automountService,
      loadHosts: () => parseSshConfig(sshConfigPath, { home, managedPath: hostFile.managedPath }),
      hostFile,
      home,
      mountRoot,
      readProcMounts: procMountsReader(process.env) ?? readSystemProcMounts,
      stateStore: {
        load: () => loadState(statePath),
        save: (state) => saveState(statePath, state)
      },
      listKeys: () => listKeys(sshDir),
      exists: pathExists,
      uiDir,
      onClientConnected: (client) => {
        if (client === 'window') windowClients += 1;
        watcher.connected();
      },
      onClientDisconnected: (client) => {
        if (client === 'window') windowClients = Math.max(0, windowClients - 1);
        watcher.disconnected();
      },
      openWindow,
      hasWindow: () => windowClients > 0,
      quit: () => {
        browser.killAll();
        shutdown();
      }
    });

    writeEndpoint(endpointFile, { pid: process.pid, port, startedAt: Date.now(), key: clientKey });
    process.stdout.write(`READY ${endpointFile}\n`);

    // Dienst beim Start abgleichen (verschobenes Projekt, von Hand deaktiviert); Fehler nur auf stderr.
    Promise.resolve()
      .then(() => automountService.sync(loginRunCount(loadState(statePath))))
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
  main().catch((err) => {
    process.stderr.write(`${APP_NAME} konnte nicht starten: ${err?.message ?? err}\n`);
    process.exit(1);
  });
}
