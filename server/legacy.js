// Einmalige Übernahme aus dem früheren Namen (hostdock): Konfiguration und Cache verschieben, alte systemd-Units
// ersetzen. Idempotent und wirft nie; läuft beim Serverstart und über `bin/hostdock --migrate` (install-desktop).
//
// Aufruf: node server/legacy.js

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LEGACY_IDS, cacheDir, configDir, unitPrefix } from './appId.js';
import { createAutomountService } from './automountService.js';
import { profileProcessIds } from './browser.js';
import { request } from './client.js';
import { endpointPath, readEndpoint } from './endpoint.js';
import { isServerProcess } from './lifecycle.js';
import { run as defaultRun } from './run.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ENTRY = path.join(ROOT_DIR, 'server', 'index.js');
const OLD_MAIN = `${unitPrefix(LEGACY_IDS[0])}.service`;
const OLD_FAILED = `${unitPrefix(LEGACY_IDS[0])}-failed.service`;
const STOP_TIMEOUT_MS = 5000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Prüft check bis zum Erfolg oder Ablauf; true, sobald check true liefert. */
async function waitUntil(check, timeoutMs, pollMs) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (check()) return true;
    if (Date.now() >= until) return false;
    await sleep(pollMs);
  }
}

/** Alter Server aus diesem Checkout (PID der alten endpoint.json führt unser server/index.js aus)? */
const defaultIsOldServer = (pid) => isServerProcess(pid, SERVER_ENTRY);

/** Bittet den alten Server per /api/quit um das Ende und wartet darauf; true, wenn er beendet ist. */
async function defaultStopOld(ep) {
  try {
    await request(ep, 'POST', '/api/quit', {});
  } catch {
    // Antwortet er nicht, entscheidet das Warten.
  }
  const until = Date.now() + STOP_TIMEOUT_MS;
  while (Date.now() < until) {
    if (!defaultIsOldServer(ep.pid)) return true;
    await sleep(100);
  }
  return !defaultIsOldServer(ep.pid);
}

/** Verschiebt from nach to, wenn nur from existiert; sonst Hinweis bzw. nichts. */
function moveDir(from, to, moved, notes) {
  if (!fs.existsSync(from)) return false;
  if (fs.existsSync(to)) {
    notes.push(`${to} existiert bereits – ${from} bleibt unverändert.`);
    return false;
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(from, to);
  moved.push(to);
  return true;
}

/** Laufzeitdateien des alten Servers gehören nicht in den neuen Cache. */
function removeRuntimeFiles(dir) {
  for (const name of fs.readdirSync(dir)) {
    if (['endpoint.json', 'lock', `${LEGACY_IDS[0]}.code-workspace`].includes(name) || /^start-[0-9a-f]+\.html$/.test(name)) {
      fs.rmSync(path.join(dir, name), { force: true });
    }
  }
}

async function replaceUnits({ unitDir, run, syncUnits }, moved, notes) {
  if (!fs.existsSync(path.join(unitDir, OLD_MAIN))) return;
  const systemctl = (...args) => run('systemctl', ['--user', ...args], { timeoutMs: 10000, env: { LC_ALL: 'C' } });
  const wasEnabled = (await systemctl('is-enabled', OLD_MAIN)).code === 0;
  const disabled = await systemctl('disable', OLD_MAIN);
  if (disabled.code !== 0) notes.push(`${OLD_MAIN} ließ sich nicht deaktivieren: ${(disabled.stderr ?? '').trim() || `Code ${disabled.code}`}`);
  fs.rmSync(path.join(unitDir, OLD_MAIN), { force: true });
  fs.rmSync(path.join(unitDir, OLD_FAILED), { force: true });
  await systemctl('daemon-reload');
  moved.push(OLD_MAIN);
  if (wasEnabled) {
    const res = await syncUnits(1);
    if (res?.note) notes.push(res.note);
  }
}

/**
 * Übernimmt Konfiguration, Cache und Units aus dem früheren Namen. Liefert { moved, notes }; wirft nie.
 * Läuft ein alter Server, wird er zuerst beendet; endet er nicht, bleiben die Ordner unberührt.
 */
export async function migrateLegacy({
  home,
  unitDir = path.join(home, '.config', 'systemd', 'user'),
  run = defaultRun,
  isOldServer = defaultIsOldServer,
  stopOld = defaultStopOld,
  syncUnits = (n) => createAutomountService({ unitDir, rootDir: fs.realpathSync(ROOT_DIR), run }).sync(n),
  profileBusy = (profileDir) => profileProcessIds(profileDir).length > 0,
  busyPollMs = 100,
  busyTimeoutMs = STOP_TIMEOUT_MS
}) {
  const moved = [];
  const notes = [];
  try {
    let skipDirs = false;
    const ep = readEndpoint(endpointPath(home, LEGACY_IDS[0]));
    if (ep && isOldServer(ep.pid) && !(await stopOld(ep))) {
      notes.push(`Alter ${LEGACY_IDS[0]}-Server läuft noch (PID ${ep.pid}) – Übernahme der Ordner übersprungen.`);
      skipDirs = true;
    }
    // Der Server beendet seine Fenster nur per SIGTERM; der Browser schreibt beim Herunterfahren noch ins Profil.
    if (!skipDirs && !(await waitUntil(() => !profileBusy(path.join(cacheDir(home, LEGACY_IDS[0]), 'profile')), busyTimeoutMs, busyPollMs))) {
      notes.push(`Ein Browserfenster von ${LEGACY_IDS[0]} läuft noch – Übernahme der Ordner übersprungen.`);
      skipDirs = true;
    }
    if (!skipDirs) {
      moveDir(configDir(home, LEGACY_IDS[0]), configDir(home), moved, notes);
      if (moveDir(cacheDir(home, LEGACY_IDS[0]), cacheDir(home), moved, notes)) removeRuntimeFiles(cacheDir(home));
    }
    await replaceUnits({ unitDir, run, syncUnits }, moved, notes);
  } catch (err) {
    notes.push(`Übernahme aus ${LEGACY_IDS[0]} unvollständig: ${err?.message ?? err}`);
  }
  return { moved, notes };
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
  const { moved, notes } = await migrateLegacy({ home: process.env.HOME || os.homedir() });
  for (const m of moved) process.stdout.write(`Übernommen: ${m}\n`);
  for (const n of notes) process.stdout.write(`Hinweis: ${n}\n`);
}
