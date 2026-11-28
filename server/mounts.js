import fs from 'node:fs';
import path from 'node:path';
import { run as defaultRun } from './run.js';
import { makeCodedError, redactSecret } from './errors.js';
import { ALIAS_RE } from './sshconfig.js';
import { normalizeRemotePath } from './state.js';

export function decodeOctalEscapes(str) {
  return str.replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
}

function makeMountError(code, message) {
  return makeCodedError(code, message);
}

/**
 * Parst /proc/mounts-Text in dekodierte Einträge.
 * Jede nicht-leere Zeile mit mindestens drei Feldern ergibt { source, mountpoint, fstype }.
 */
export function procMountEntries(text) {
  const entries = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const fields = line.split(/\s+/);
    if (fields.length < 3) continue;
    entries.push({
      source: decodeOctalEscapes(fields[0]),
      mountpoint: decodeOctalEscapes(fields[1]),
      fstype: fields[2]
    });
  }
  return entries;
}

/**
 * Liefert alle Mounts aus /proc/mounts, deren Mountpunkt ein direktes Kind von base ist.
 */
export function parseProcMounts(text, base) {
  const resolvedBase = path.resolve(base);
  return procMountEntries(text)
    .filter(({ mountpoint }) => path.dirname(mountpoint) === resolvedBase)
    .map(({ source, mountpoint, fstype }) => ({
      folder: path.basename(mountpoint),
      mountpoint,
      fstype,
      source
    }));
}

/**
 * Filtert fuse.sshfs-Mounts heraus, deren Quelle zum Ordnernamen passt.
 */
export function toSshfsMounts(entries) {
  const mounts = [];
  for (const entry of entries) {
    if (entry.fstype !== 'fuse.sshfs') continue;
    const colonIdx = entry.source.indexOf(':');
    if (colonIdx <= 0) continue;
    const host = entry.source.slice(0, colonIdx);
    const rawPath = entry.source.slice(colonIdx + 1);
    if (host.toLowerCase() !== entry.folder.toLowerCase()) continue;
    const remotePath = rawPath === '' ? '' : (normalizeRemotePath(rawPath) ?? '');
    mounts.push({
      alias: entry.folder,
      remotePath,
      mountpoint: entry.mountpoint
    });
  }
  return mounts;
}

const COMMON_SSHFS_OPTIONS = 'reconnect,ServerAliveInterval=15,ServerAliveCountMax=3,ConnectTimeout=8';

export function sshfsArgs(alias, mountpoint, { password = false } = {}) {
  const opts = password
    ? `${COMMON_SSHFS_OPTIONS},password_stdin,NumberOfPasswordPrompts=1,PubkeyAuthentication=no,PreferredAuthentications=password,StrictHostKeyChecking=yes`
    : `${COMMON_SSHFS_OPTIONS},BatchMode=yes,StrictHostKeyChecking=accept-new`;
  return [`${alias}:/`, mountpoint, '-o', opts];
}

/**
 * Erstellt die Mount-Steuerung mit injizierbaren Abhängigkeiten.
 */
export function createMounts(deps) {
  const base = path.resolve(deps.base);
  const runFn = deps.run ?? defaultRun;
  const readProcMounts = deps.readProcMounts ?? (() => fs.readFileSync('/proc/mounts', 'utf8'));
  const mkdir = deps.mkdir ?? ((p) => fs.promises.mkdir(p, { recursive: true }).then(() => {}));
  const rmdir = deps.rmdir ?? ((p) => fs.promises.rmdir(p).catch(() => {}));

  const queues = new Map();

  function enqueue(alias, fn) {
    const key = alias.toLowerCase();
    const prev = queues.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    queues.set(key, next.catch(() => {}));
    return next;
  }

  function list() {
    return toSshfsMounts(parseProcMounts(readProcMounts(), base));
  }

  function invalidAlias(alias) {
    return typeof alias !== 'string' || !ALIAS_RE.test(alias)
      ? Promise.reject(makeMountError('INVALID_ALIAS', 'Ungültiger Host-Alias.'))
      : null;
  }

  function mount(alias, { password } = {}) {
    const invalid = invalidAlias(alias);
    if (invalid) return invalid;
    return enqueue(alias, async () => {
      const lower = alias.toLowerCase();
      const entries = parseProcMounts(readProcMounts(), base);
      const existing = entries.find((e) => e.folder.toLowerCase() === lower);
      if (existing) {
        const valid = toSshfsMounts([existing]);
        if (valid.length === 1) {
          return valid[0];
        }
        throw makeMountError(
          'MOUNT_FAILED',
          `Mountpunkt wird bereits von ${existing.fstype} (${existing.source}) belegt.`
        );
      }

      const hasPassword = typeof password === 'string' && password.length > 0;

      const mountpoint = path.join(base, alias);
      await mkdir(mountpoint);

      const runOpts = hasPassword
        ? { timeoutMs: 15000, input: password + '\n', env: { LC_ALL: 'C' } }
        : { timeoutMs: 15000 };
      const res = await runFn('sshfs', sshfsArgs(alias, mountpoint, { password: hasPassword }), runOpts);

      if (res.timedOut) {
        const after = list().find((m) => m.alias.toLowerCase() === lower);
        if (after) return after;
        await rmdir(mountpoint);
        throw makeMountError('TIMEOUT', redactSecret(res.stderr, hasPassword && password).trim() || 'Zeitüberschreitung beim Einhängen.');
      }

      if (res.spawnError === 'ENOENT') {
        await rmdir(mountpoint);
        throw makeMountError('MOUNT_FAILED', 'sshfs nicht gefunden');
      }

      if (res.code !== 0 || res.spawnError) {
        // AUTH-Erkennung: Server verlangt Passwort oder keyboard-interactive
        if (/Permission denied \([^)]*(password|keyboard-interactive)/i.test(res.stderr)) {
          await rmdir(mountpoint);
          throw makeMountError(
            hasPassword ? 'AUTH_FAILED' : 'AUTH_REQUIRED',
            hasPassword ? 'Anmeldung fehlgeschlagen.' : 'Anmeldung erforderlich.'
          );
        }
        await rmdir(mountpoint);
        // Host-Schlüssel unbekannt: bei Passwort-Mounts einen Hinweis geben
        if (hasPassword && /Host key verification failed|No .* host key is known/i.test(res.stderr)) {
          throw makeMountError(
            'MOUNT_FAILED',
            `Host-Schlüssel unbekannt – einmal im Terminal per \`ssh ${alias}\` verbinden und bestätigen.`
          );
        }
        let msg = redactSecret(res.stderr, hasPassword && password).trim() || res.spawnError || 'Einhängen fehlgeschlagen.';
        if (/remote host has disconnected/i.test(res.stderr)) {
          msg += ' Vermutlich bietet der Server kein SFTP an (bei OpenWrt: `opkg install openssh-sftp-server`).';
        }
        throw makeMountError('MOUNT_FAILED', msg);
      }

      const found = list().find((m) => m.alias.toLowerCase() === lower);
      return found ?? { alias, remotePath: '/', mountpoint };
    });
  }

  function unmount(alias, opts = {}) {
    const invalid = invalidAlias(alias);
    if (invalid) return invalid;
    return enqueue(alias, async () => {
      const lower = alias.toLowerCase();
      const current = list().find((m) => m.alias.toLowerCase() === lower);
      if (!current) {
        throw makeMountError('NOT_MOUNTED', `Host "${alias}" ist nicht eingehängt.`);
      }

      const args = opts.lazy ? ['-uz', current.mountpoint] : ['-u', current.mountpoint];
      const res = await runFn('fusermount3', args, { env: { LC_ALL: 'C' } });

      if (res.timedOut) {
        throw makeMountError('TIMEOUT', res.stderr.trim() || 'Zeitüberschreitung beim Aushängen.');
      }

      if (res.spawnError === 'ENOENT') {
        throw makeMountError('MOUNT_FAILED', 'fusermount3 nicht gefunden');
      }

      if (res.code !== 0 || res.spawnError) {
        const msg = res.stderr.trim() || res.spawnError || 'Aushängen fehlgeschlagen.';
        if (/busy/i.test(msg)) {
          throw makeMountError('BUSY', msg);
        }
        throw makeMountError('MOUNT_FAILED', msg);
      }

      await rmdir(current.mountpoint);
    });
  }

  return { list, mount, unmount };
}

/**
 * Berechnet den lokalen Öffnen-Pfad aus Mount-Quelle und entferntem Pfad.
 */
export async function resolveOpenPath(mount, remotePath, exists, opts = {}) {
  if (!remotePath) {
    return { path: mount.mountpoint };
  }
  const normalized = normalizeRemotePath(remotePath);
  if (normalized === null) {
    return { path: mount.mountpoint, note: 'Ungültiger Pfad.' };
  }
  if (mount.remotePath === '') {
    return {
      path: mount.mountpoint,
      note: 'Ordner lässt sich bei diesem Mount nicht umrechnen – bitte aushängen und neu einhängen'
    };
  }

  let rel = '';
  if (mount.remotePath === '/') {
    rel = normalized.slice(1);
  } else if (normalized === mount.remotePath) {
    rel = '';
  } else if (normalized.startsWith(`${mount.remotePath}/`)) {
    rel = normalized.slice(mount.remotePath.length + 1);
  } else {
    return { path: mount.mountpoint, note: 'Ordner liegt außerhalb dieses Mounts.' };
  }

  const candidate = rel ? path.join(mount.mountpoint, rel) : mount.mountpoint;
  const timeoutMs = opts.timeoutMs ?? 3000;
  let timer;
  const ok = await Promise.race([
    Promise.resolve(exists(candidate)).catch(() => false),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    })
  ]);
  clearTimeout(timer);

  if (ok) {
    return { path: candidate };
  }
  return { path: mount.mountpoint, note: 'Ordner wurde auf dem Mount nicht gefunden.' };
}
