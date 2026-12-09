// Öffnet das App-Fenster (Chromium im App-Modus mit eigenem Profil) und beendet die zugehörigen Browser.

import { spawn as defaultSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CANDIDATES = ['microsoft-edge', 'brave-browser'];

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Gibt es das Programm (Pfad oder Name im PATH)? */
export function commandExists(cmd, env = process.env) {
  if (cmd.includes('/')) return isExecutable(cmd);
  return (env.PATH ?? '').split(':').some((dir) => dir && isExecutable(path.join(dir, cmd)));
}

/** Browser aus HOSTBUDDY_BROWSER, sonst microsoft-edge, sonst brave-browser; null, wenn keiner da ist. */
export function pickBrowser(env, exists) {
  if (env.HOSTBUDDY_BROWSER) return exists(env.HOSTBUDDY_BROWSER) ? env.HOSTBUDDY_BROWSER : null;
  return CANDIDATES.find((c) => exists(c)) ?? null;
}

// Präfix der Fensterkennung je Browserprogramm (Brave ungemessen).
const WINDOW_CLASS_PREFIX = {
  'microsoft-edge': 'msedge',
  'microsoft-edge-stable': 'msedge',
  'brave-browser': 'brave'
};

/**
 * Fensterkennung (Wayland-app_id bzw. WM_CLASS) des App-Fensters, das Chromium für `--app=file://<startFile>`
 * vergibt: Host (leer) + »_« + Pfad mit »/« → »_«, dazu Präfix und Profilname. Das Schema wurde am 02.12.2026 mit Edge unter dem früheren Namen hostdock gemessen:
 * `msedge-__home_patric_.cache_hostdock_start-<hex>.html-Default`. null für unbekannte Browser.
 */
export function windowClass(browserCmd, startFile) {
  const prefix = browserCmd ? WINDOW_CLASS_PREFIX[path.basename(browserCmd)] : undefined;
  if (!prefix) return null;
  return `${prefix}-_${startFile.replaceAll('/', '_')}-Default`;
}

export function browserArgs(url, profileDir) {
  return [`--app=${url}`, `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--disable-background-mode'];
}

/** Ist das ein Browser-Hauptprozess (kein `--type=`) mit genau diesem Profil? */
export function isProfileMainProcess(args, profileDir) {
  return args.includes(`--user-data-dir=${profileDir}`) && !args.some((a) => a.startsWith('--type='));
}

/** PIDs der Browser-Hauptprozesse mit diesem Profil (über /proc); leer, wenn /proc nicht lesbar ist. */
export function profileProcessIds(profileDir, procRoot = '/proc') {
  let entries = [];
  try {
    entries = fs.readdirSync(procRoot);
  } catch {
    return [];
  }
  const pids = [];
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    let args;
    try {
      args = fs.readFileSync(path.join(procRoot, name, 'cmdline'), 'utf8').split('\0').filter(Boolean);
    } catch {
      continue;
    }
    if (isProfileMainProcess(args, profileDir)) pids.push(Number(name));
  }
  return pids;
}

export function createBrowser({
  env = process.env,
  profileDir,
  spawn = defaultSpawn,
  commandExists: exists = (cmd) => commandExists(cmd, env),
  procRoot = '/proc',
  kill = process.kill.bind(process)
}) {
  return {
    open(url) {
      return new Promise((resolve, reject) => {
        const cmd = pickBrowser(env, exists);
        if (!cmd) {
          reject(new Error('Kein unterstützter Browser gefunden (microsoft-edge oder brave-browser).'));
          return;
        }
        const child = spawn(cmd, browserArgs(url, profileDir), { detached: true, stdio: 'ignore', env });
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
        child.once('error', (err) => reject(new Error(`${cmd} konnte nicht gestartet werden: ${err.message}`)));
      });
    },

    // Chromium leitet weitere Starts mit demselben Profil an den ersten Prozess weiter; daher über /proc suchen.
    killAll() {
      for (const pid of profileProcessIds(profileDir, procRoot)) {
        try {
          kill(pid, 'SIGTERM');
        } catch {
          // Prozess schon weg
        }
      }
    }
  };
}
