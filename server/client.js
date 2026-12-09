// Startprogramm für bin/hostbuddy und die GNOME-Erweiterung: Server sicherstellen (starten, bei veraltetem
// Code neu starten), Fenster anfordern, beenden. Spricht die API über den Client-Schlüssel aus endpoint.json.
//
// Aufruf: node server/client.js ensure|window|quit|ping
// Exit-Codes: 0 Erfolg; 1 Fehler; 3 Server läuft nicht; 4 Fenster ist bereits geöffnet (nur window).

import { spawn as defaultSpawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PROTOCOL, endpointPath, readEndpoint } from './endpoint.js';
import { isServerProcess } from './lifecycle.js';
import { migrateLegacy } from './legacy.js';
import { APP_NAME, cacheDir as appCacheDir } from './appId.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ENTRY = path.join(ROOT_DIR, 'server', 'index.js');
const REQUEST_TIMEOUT_MS = 5000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Endpunkt eines laufenden, passenden Servers – oder null (keine Datei, fremde PID, anderes Protokoll). */
export async function liveEndpoint({ home, file = endpointPath(home), serverEntry = SERVER_ENTRY, isOurProcess = (pid) => isServerProcess(pid, serverEntry) }) {
  const ep = readEndpoint(file);
  if (!ep || ep.protocol !== PROTOCOL) return null;
  return isOurProcess(ep.pid) ? ep : null;
}

/** HTTP-Anfrage an den Server mit Client-Schlüssel; liefert Status und JSON (oder {}). */
export function request(ep, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers = { 'X-SSM-Key': ep.key };
    if (method !== 'GET') {
      headers['X-SSM'] = '1';
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload ?? '');
    }
    const req = http.request({ host: '127.0.0.1', port: ep.port, method, path: urlPath, headers, timeout: REQUEST_TIMEOUT_MS }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let data = {};
        try {
          data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        } catch {
          data = {};
        }
        resolve({ status: res.statusCode, data });
      });
    });
    req.on('timeout', () => req.destroy(new Error('Zeitüberschreitung beim Server.')));
    req.on('error', reject);
    req.end(payload ?? '');
  });
}

function newestMtime(dir) {
  let newest = 0;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) newest = Math.max(newest, newestMtime(p));
    else if (e.isFile() && e.name.endsWith('.js')) newest = Math.max(newest, fs.statSync(p).mtimeMs);
  }
  return newest;
}

/** Ist der laufende Server älter als sein Code (server/**.js) oder die gebaute Oberfläche? */
export function isStale(ep, rootDir = ROOT_DIR) {
  let ui = 0;
  try {
    ui = fs.statSync(path.join(rootDir, 'ui', 'dist', 'index.html')).mtimeMs;
  } catch {
    ui = 0;
  }
  return Math.max(newestMtime(path.join(rootDir, 'server')), ui) > ep.startedAt;
}

async function waitFor(check, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const value = await check();
    if (value) return value;
    await sleep(50);
  }
  return null;
}

/**
 * Stellt einen laufenden, aktuellen Server sicher und liefert seinen Endpunkt. Ein veralteter Server wird
 * beendet und neu gestartet; der neue läuft abgekoppelt, Ausgaben gehen nach server.log (0600).
 */
export async function ensure({
  home,
  rootDir = ROOT_DIR,
  serverEntry = SERVER_ENTRY,
  spawn = defaultSpawn,
  env = process.env,
  stale = (ep) => isStale(ep, rootDir),
  startTimeoutMs = 10000,
  migrate = (h) => migrateLegacy({ home: h })
}) {
  const live = () => liveEndpoint({ home, serverEntry });
  let ep = await live();
  if (ep && !stale(ep)) return ep;
  if (ep) {
    try {
      await request(ep, 'POST', '/api/quit', {});
    } catch {
      // Antwortet er nicht mehr, entscheidet das Warten unten.
    }
    const gone = await waitFor(async () => !(await live()), 5000);
    if (!gone) throw new Error(`Laufender ${APP_NAME}-Server ließ sich nicht beenden.`);
  }

  // Daten aus dem früheren Namen übernehmen, bevor der neue Cache-Ordner entsteht – sonst gälte er als »schon vorhanden«.
  for (const n of (await migrate(home)).notes) process.stderr.write(`Hinweis: ${n}\n`);

  const cacheDir = appCacheDir(home);
  fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  const logFile = path.join(cacheDir, 'server.log');
  const fd = fs.openSync(logFile, 'w', 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    const child = spawn(process.execPath, [serverEntry], { detached: true, stdio: ['ignore', fd, fd], env });
    child.unref();
  } finally {
    fs.closeSync(fd);
  }
  ep = await waitFor(live, startTimeoutMs);
  if (!ep) throw new Error(`${APP_NAME}-Server ist nicht gestartet (siehe ${logFile}).`);
  return ep;
}

/** Kommandozeile; liefert den Exit-Code. */
export async function main(argv, opts = {}) {
  const home = opts.home ?? (process.env.HOME || os.homedir());
  const serverEntry = opts.serverEntry ?? SERVER_ENTRY;
  const say = (msg) => {
    if (!opts.quiet) process.stderr.write(`${msg}\n`);
  };
  const cmd = argv[0];
  try {
    if (cmd === 'ensure') {
      await ensure({ home, serverEntry });
      return 0;
    }
    if (cmd !== 'window' && cmd !== 'quit' && cmd !== 'ping') {
      say('Aufruf: client.js ensure|window|quit|ping');
      return 1;
    }
    const ep = await liveEndpoint({ home, serverEntry });
    if (!ep) {
      if (cmd !== 'quit') say(`${APP_NAME} läuft nicht.`);
      return 3;
    }
    if (cmd === 'ping') return 0;
    const res = await request(ep, 'POST', cmd === 'window' ? '/api/window' : '/api/quit', {});
    if (res.status !== 200) {
      say(res.data.error ?? `Fehler ${res.status}`);
      return 1;
    }
    if (cmd === 'window' && res.data.alreadyOpen) {
      say(`${APP_NAME} ist bereits geöffnet.`);
      return 4;
    }
    if (cmd === 'quit') await waitFor(async () => !(await liveEndpoint({ home, serverEntry })), 5000);
    return 0;
  } catch (err) {
    say(err?.message ?? String(err));
    return 1;
  }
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
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
