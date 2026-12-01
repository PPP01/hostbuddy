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

/** Browser aus SSH_MOUNTER_BROWSER, sonst microsoft-edge, sonst brave-browser; null, wenn keiner da ist. */
export function pickBrowser(env, exists) {
  if (env.SSH_MOUNTER_BROWSER) return exists(env.SSH_MOUNTER_BROWSER) ? env.SSH_MOUNTER_BROWSER : null;
  return CANDIDATES.find((c) => exists(c)) ?? null;
}

export function browserArgs(url, profileDir) {
  return [`--app=${url}`, `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--disable-background-mode'];
}

/** Ist das ein Browser-Hauptprozess (kein `--type=`) mit genau diesem Profil? */
export function isProfileMainProcess(args, profileDir) {
  return args.includes(`--user-data-dir=${profileDir}`) && !args.some((a) => a.startsWith('--type='));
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
      let entries = [];
      try {
        entries = fs.readdirSync(procRoot);
      } catch {
        return;
      }
      for (const name of entries) {
        if (!/^\d+$/.test(name)) continue;
        let args;
        try {
          args = fs.readFileSync(path.join(procRoot, name, 'cmdline'), 'utf8').split('\0').filter(Boolean);
        } catch {
          continue;
        }
        if (!isProfileMainProcess(args, profileDir)) continue;
        try {
          kill(Number(name), 'SIGTERM');
        } catch {
          // Prozess schon weg
        }
      }
    }
  };
}
