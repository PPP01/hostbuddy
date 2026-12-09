import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER_ENTRY = path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.js');

function realpathOrNull(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

/**
 * Prüft anhand der Kommandozeile, ob die PID unser Server-Skript ausführt.
 * Verglichen wird der aufgelöste Pfad der Skript-Argumente, nicht der Ordnername.
 */
export function isServerProcess(pid, serverEntry = SERVER_ENTRY, procRoot = '/proc') {
  try {
    const target = realpathOrNull(serverEntry);
    if (!target) return false;
    const args = fs.readFileSync(`${procRoot}/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
    const cwd = realpathOrNull(`${procRoot}/${pid}/cwd`) ?? process.cwd();
    return args.slice(1).some((arg) => realpathOrNull(path.resolve(cwd, arg)) === target);
  } catch {
    return false;
  }
}

/**
 * Prüft nur am Text der Kommandozeile, ob die PID ein `server/index.js` ausführt (Argument ab Index 1 ist
 * `server/index.js` oder endet auf `/server/index.js`). Ohne realpath, weil der Pfad eines älteren Servers
 * nach dem Umbenennen des Projektordners nicht mehr existiert. Absichtlich locker; nur für die Übernahme.
 */
export function looksLikeServerProcess(pid, procRoot = '/proc') {
  try {
    const args = fs.readFileSync(`${procRoot}/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
    return args.slice(1).some((arg) => arg === 'server/index.js' || arg.endsWith('/server/index.js'));
  } catch {
    return false;
  }
}

function defaultIsOurProcess(pid) {
  return isServerProcess(pid);
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Erwirbt eine atomare Sperrdatei, die nie leer sichtbar wird.
 */
export function acquireLock(lockPath, opts = {}) {
  const isOurProcess = opts.isOurProcess ?? defaultIsOurProcess;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });

  function tryLink() {
    const tmp = `${lockPath}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
    fs.writeFileSync(tmp, `${process.pid}\n`, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.linkSync(tmp, lockPath);
      return true;
    } catch (err) {
      if (err && err.code === 'EEXIST') return false;
      throw err;
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // Ignorieren
      }
    }
  }

  function makeHandle() {
    return {
      release() {
        try {
          const content = fs.readFileSync(lockPath, 'utf8').trim();
          if (content === String(process.pid)) {
            fs.unlinkSync(lockPath);
          }
        } catch {
          // Ignorieren
        }
      }
    };
  }

  if (tryLink()) {
    return makeHandle();
  }

  let raw = '';
  try {
    raw = fs.readFileSync(lockPath, 'utf8');
  } catch {
    raw = '';
  }

  const trimmed = raw.trim();
  const pid = Number.parseInt(trimmed, 10);
  if (trimmed !== '' && String(pid) === trimmed && pid > 0) {
    if (isPidAlive(pid) && isOurProcess(pid)) {
      return null;
    }
  } else {
    try {
      const stat = fs.statSync(lockPath);
      if (Date.now() - stat.mtimeMs <= 2000) {
        return null;
      }
    } catch {
      // Datei verschwunden -> Neuversuch erlauben
    }
  }

  // Nur löschen, wenn die als veraltet bewertete Sperre unverändert ist; hat ein
  // paralleler Start sie inzwischen ersetzt, gehört sie ihm.
  try {
    if (fs.readFileSync(lockPath, 'utf8') !== raw) return null;
    fs.unlinkSync(lockPath);
  } catch {
    // Datei verschwunden -> Neuversuch erlauben
  }

  if (tryLink()) {
    return makeHandle();
  }
  return null;
}

/**
 * Überwacht offene Client-Verbindungen und meldet Leerlauf nach graceMs bzw. startupMs.
 */
export function createIdleWatcher(opts) {
  const { graceMs, startupMs, onIdle } = opts;
  let openCount = 0;
  let timer = null;
  let stopped = false;

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function arm(ms) {
    clearTimer();
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      if (!stopped) onIdle();
    }, ms);
  }

  arm(startupMs);

  return {
    connected() {
      openCount += 1;
      clearTimer();
    },
    disconnected() {
      openCount = Math.max(0, openCount - 1);
      if (openCount === 0) {
        arm(graceMs);
      }
    },
    stop() {
      stopped = true;
      clearTimer();
    }
  };
}
