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
    const hostLower = host.toLowerCase();
    const folderLower = entry.folder.toLowerCase();
    const remotePath = rawPath === '' ? '' : (normalizeRemotePath(rawPath) ?? '');
    if (hostLower === folderLower) {
      // Ganz-Host-Mount: Ordnername ist der Alias, der Quellpfad ist beliebig (auch von Hand angelegte Mounts).
      mounts.push({ alias: entry.folder, remotePath, mountpoint: entry.mountpoint, partial: false });
    } else if (folderLower.startsWith(`${hostLower}.`) && remotePath !== '' && remotePath !== '/') {
      // Teilmount: Ordnername <alias>.<slug>, der Pfad kommt aus der Quelle, nie aus dem Namen.
      mounts.push({ alias: entry.folder.slice(0, host.length), remotePath, mountpoint: entry.mountpoint, partial: true });
    }
  }
  return mounts;
}

/** Name des Mountpunkt-Ordners eines Teilmounts: <alias>.<Pfad ohne führenden / und mit - statt />. */
export function partialMountName(alias, remotePath) {
  return `${alias}.${remotePath.replace(/^\//, '').replaceAll('/', '-')}`;
}

/** Sucht den Ganz-Host-Mount (path fehlt oder '/') oder den Teilmount mit genau diesem Pfad. */
export function findMount(list, alias, path = '/') {
  const lower = alias.toLowerCase();
  return list.find(
    (m) => m.alias.toLowerCase() === lower && (path === '/' ? !m.partial : m.partial === true && m.remotePath === path)
  );
}

/**
 * Wählt den Mount, der einen entfernten Pfad abdeckt: den Teilmount mit dem längsten passenden Präfix,
 * ersatzweise den Ganz-Host-Mount (jeder Quellpfad, die Umrechnung übernimmt resolveOpenPath).
 * Ohne Pfad gilt nur der Ganz-Host-Mount.
 */
export function findCoveringMount(list, alias, remotePath) {
  const lower = alias.toLowerCase();
  const own = list.filter((m) => m.alias.toLowerCase() === lower);
  if (remotePath) {
    const covering = own
      .filter((m) => m.partial && (remotePath === m.remotePath || remotePath.startsWith(`${m.remotePath}/`)))
      .sort((a, b) => b.remotePath.length - a.remotePath.length);
    if (covering.length > 0) return covering[0];
  }
  return own.find((m) => !m.partial);
}

const COMMON_SSHFS_OPTIONS = 'reconnect,ServerAliveInterval=15,ServerAliveCountMax=3,ConnectTimeout=8';

export function sshfsArgs(alias, mountpoint, { password = false, path = '/' } = {}) {
  const opts = password
    ? `${COMMON_SSHFS_OPTIONS},password_stdin,NumberOfPasswordPrompts=1,PubkeyAuthentication=no,PreferredAuthentications=password,StrictHostKeyChecking=yes`
    : `${COMMON_SSHFS_OPTIONS},BatchMode=yes,StrictHostKeyChecking=accept-new`;
  return [`${alias}:${path}`, mountpoint, '-o', opts];
}

/**
 * Prüft den optionalen Pfad eines Mounts: undefined oder '/' ist der Ganz-Host-Mount (null),
 * sonst der normalisierte Pfad eines Teilmounts. Ungültige Pfade werfen INVALID_PATH.
 */
function partialPathOf(path) {
  if (path === undefined) return null;
  const normalized = normalizeRemotePath(path);
  if (normalized === null || normalized === '') throw makeMountError('INVALID_PATH', 'Ungültiger Pfad.');
  return normalized === '/' ? null : normalized;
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

  // Erster freier Ordnername für einen Teilmount: name, name-2, name-3 …
  function freeFolderName(entries, name) {
    const taken = new Set(entries.map((e) => e.folder.toLowerCase()));
    let candidate = name;
    for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${name}-${n}`;
    return candidate;
  }

  function mount(alias, { password, path: remote } = {}) {
    const invalid = invalidAlias(alias);
    if (invalid) return invalid;
    let partialPath;
    try {
      partialPath = partialPathOf(remote);
    } catch (err) {
      return Promise.reject(err);
    }
    return enqueue(alias, async () => {
      const lower = alias.toLowerCase();
      const entries = parseProcMounts(readProcMounts(), base);
      if (partialPath === null) {
        const existing = entries.find((e) => e.folder.toLowerCase() === lower);
        if (existing) {
          // Nur ein Ganz-Host-Mount zählt; ein Teilmount <host>.<slug> kann denselben Namen tragen wie ein Alias mit Punkt.
          const [valid] = toSshfsMounts([existing]);
          if (valid && !valid.partial) {
            return valid;
          }
          throw makeMountError(
            'MOUNT_FAILED',
            `Mountpunkt wird bereits von ${existing.fstype} (${existing.source}) belegt.`
          );
        }
      } else {
        const existing = findMount(list(), alias, partialPath);
        if (existing) return existing;
      }

      const hasPassword = typeof password === 'string' && password.length > 0;

      const folderName = partialPath === null ? alias : freeFolderName(entries, partialMountName(alias, partialPath));
      const mountpoint = path.join(base, folderName);
      await mkdir(mountpoint);

      const runOpts = hasPassword
        ? { timeoutMs: 15000, input: password + '\n', env: { LC_ALL: 'C' } }
        : { timeoutMs: 15000 };
      const res = await runFn('sshfs', sshfsArgs(alias, mountpoint, { password: hasPassword, path: partialPath ?? '/' }), runOpts);

      if (res.timedOut) {
        const after = findMount(list(), alias, partialPath ?? '/');
        if (after) return after;
        await rmdir(mountpoint);
        throw makeMountError('TIMEOUT', redactSecret(res.stderr, hasPassword && password).trim() || 'Zeitüberschreitung beim Einhängen.');
      }

      if (res.spawnError === 'ENOENT') {
        await rmdir(mountpoint);
        throw makeMountError('NOT_INSTALLED', 'sshfs nicht gefunden – Paket sshfs installieren.');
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
            'HOSTKEY_UNKNOWN',
            `Host-Schlüssel unbekannt – einmal im Terminal per \`ssh ${alias}\` verbinden und bestätigen.`
          );
        }
        let msg = redactSecret(res.stderr, hasPassword && password).trim() || res.spawnError || 'Einhängen fehlgeschlagen.';
        if (/remote host has disconnected/i.test(res.stderr)) {
          msg += ' Vermutlich bietet der Server kein SFTP an (bei OpenWrt: `opkg install openssh-sftp-server`).';
        }
        throw makeMountError('MOUNT_FAILED', msg);
      }

      const found = findMount(list(), alias, partialPath ?? '/');
      return found ?? { alias, remotePath: partialPath ?? '/', mountpoint, partial: partialPath !== null };
    });
  }

  function unmount(alias, opts = {}) {
    const invalid = invalidAlias(alias);
    if (invalid) return invalid;
    let partialPath;
    try {
      partialPath = partialPathOf(opts.path);
    } catch (err) {
      return Promise.reject(err);
    }
    return enqueue(alias, async () => {
      const current = findMount(list(), alias, partialPath ?? '/');
      if (!current) {
        throw makeMountError(
          'NOT_MOUNTED',
          partialPath === null
            ? `Host "${alias}" ist nicht eingehängt.`
            : `Ordner "${partialPath}" von "${alias}" ist nicht eingehängt.`
        );
      }

      const args = opts.lazy ? ['-uz', current.mountpoint] : ['-u', current.mountpoint];
      const res = await runFn('fusermount3', args, { env: { LC_ALL: 'C' } });

      if (res.timedOut) {
        throw makeMountError('TIMEOUT', res.stderr.trim() || 'Zeitüberschreitung beim Aushängen.');
      }

      if (res.spawnError === 'ENOENT') {
        throw makeMountError('NOT_INSTALLED', 'fusermount3 nicht gefunden – Paket fuse3 installieren.');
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
