import fs from 'node:fs';
import path from 'node:path';
import { run as defaultRun } from './run.js';
import { makeCodedError } from './errors.js';
import { ALIAS_RE } from './sshconfig.js';
import { normalizeRemotePath, parseFolderPath } from './paths.js';
import { procMountEntries } from './procmounts.js';
import { createKeyedQueue } from './queue.js';
import { mountWith, occupiedError, unmountWith } from './mountFlow.js';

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

/** Sucht den Ganz-Host-Mount (path === undefined) oder den Teilmount mit genau diesem Pfad. */
export function findMount(list, alias, path) {
  const lower = alias.toLowerCase();
  return list.find(
    (m) => m.alias.toLowerCase() === lower && (path === undefined ? !m.partial : m.partial === true && m.remotePath === path)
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

// Ein Ordner bekommt in der Quelle einen abschließenden »/«: sshfs prüft den Startpfad per lstat, und das
// folgt einem Symlink (z. B. /share/media → VOLUME1_DATA/media/ auf einem NAS) nur mit »/« (#7). Die
// Erkennung in toSshfsMounts entfernt den »/« wieder, gespeichert und angezeigt wird weiter der Link-Pfad.
export function sshfsArgs(alias, mountpoint, { password = false, path = '/' } = {}) {
  const opts = password
    ? `${COMMON_SSHFS_OPTIONS},password_stdin,NumberOfPasswordPrompts=1,PubkeyAuthentication=no,PreferredAuthentications=password,StrictHostKeyChecking=yes`
    : `${COMMON_SSHFS_OPTIONS},BatchMode=yes,StrictHostKeyChecking=accept-new`;
  const source = path.endsWith('/') ? path : `${path}/`;
  return [`${alias}:${source}`, mountpoint, '-o', opts];
}

/**
 * Fehlerregeln von sshfs für mountWith: Anmeldung, unbekannter Host-Schlüssel, SFTP-Hinweis.
 * Sie greifen nur bei MOUNT_FAILED; TIMEOUT und NOT_INSTALLED bleiben unverändert.
 */
function sshfsRules({ alias, hasPassword }) {
  const whenFailed = (rule) => (res, failure) => (failure.code === 'MOUNT_FAILED' ? rule(res.stderr ?? '', failure) : null);
  return [
    // Server verlangt Passwort oder keyboard-interactive
    whenFailed((stderr) => {
      if (!/Permission denied \([^)]*(password|keyboard-interactive)/i.test(stderr)) return null;
      return hasPassword
        ? makeCodedError('AUTH_FAILED', 'Anmeldung fehlgeschlagen.')
        : makeCodedError('AUTH_REQUIRED', 'Anmeldung erforderlich.');
    }),
    // Host-Schlüssel unbekannt: bei Passwort-Mounts einen Hinweis geben
    whenFailed((stderr) =>
      hasPassword && /Host key verification failed|No .* host key is known/i.test(stderr)
        ? makeCodedError(
          'HOSTKEY_UNKNOWN',
          `Host-Schlüssel unbekannt – einmal im Terminal per \`ssh ${alias}\` verbinden und bestätigen.`
        )
        : null
    ),
    // Verbindung bricht nach der Anmeldung ab: Hinweis an den Werkzeugtext anhängen
    whenFailed((stderr, failure) =>
      /remote host has disconnected/i.test(stderr)
        ? makeCodedError(
          'MOUNT_FAILED',
          `${failure.message} Vermutlich bietet der Server kein SFTP an (bei OpenWrt: \`opkg install openssh-sftp-server\`).`
        )
        : null
    )
  ];
}

/**
 * Erstellt die Mount-Steuerung mit injizierbaren Abhängigkeiten; readProcMounts belegt createBackends vor.
 */
export function createMounts(deps) {
  const base = path.resolve(deps.base);
  const runFn = deps.run ?? defaultRun;
  const readProcMounts = deps.readProcMounts;
  const mkdir = deps.mkdir ?? ((p) => fs.promises.mkdir(p, { recursive: true }).then(() => {}));
  const rmdir = deps.rmdir ?? ((p) => fs.promises.rmdir(p).catch(() => {}));

  const queue = createKeyedQueue();

  function list() {
    return toSshfsMounts(parseProcMounts(readProcMounts(), base));
  }

  function invalidAlias(alias) {
    return typeof alias !== 'string' || !ALIAS_RE.test(alias)
      ? Promise.reject(makeCodedError('INVALID_ALIAS', 'Ungültiger Host-Alias.'))
      : null;
  }

  // Erster freier Ordnername für einen Teilmount: name, name-2, name-3 …
  function freeFolderName(entries, name) {
    const taken = new Set(entries.map((e) => e.folder.toLowerCase()));
    let candidate = name;
    for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${name}-${n}`;
    return candidate;
  }

  /**
   * Mountpunkt für mountWith; läuft erst, wenn findMounted nichts gefunden hat. Ganz-Host: Ordner unter dem Alias –
   * liegt dort schon ein anderer Eintrag (auch ein Teilmount <host>.<slug>, der so heißt wie ein Alias mit Punkt),
   * ist er belegt. Teilmount: erster freier Ordner <alias>.<slug>. entries ist die Belegung zu Beginn des Auftrags.
   */
  async function mountpointFor(entries, alias, partialPath) {
    if (partialPath !== undefined) return path.join(base, freeFolderName(entries, partialMountName(alias, partialPath)));
    const taken = entries.find((e) => e.folder.toLowerCase() === alias.toLowerCase());
    if (taken) throw occupiedError(taken.mountpoint, taken);
    return path.join(base, alias);
  }

  function mount(alias, { password, path: remote } = {}) {
    const invalid = invalidAlias(alias);
    if (invalid) return invalid;
    const parsed = parseFolderPath(remote);
    if (!parsed.ok) return Promise.reject(makeCodedError('INVALID_PATH', 'Ungültiger Pfad.'));
    const partialPath = parsed.path;
    const hasPassword = typeof password === 'string' && password.length > 0;
    const runOpts = { timeoutMs: 15000, env: { LC_ALL: 'C' }, ...(hasPassword ? { input: password + '\n' } : {}) };
    // Belegung zu Beginn: der erste findMounted-Aufruf liest /proc/mounts, »schon eingehängt?« und die
    // Mountpunkt-Wahl sehen dieselbe Tabelle. Die Nachprüfung nach sshfs liest frisch.
    let atStart;
    return mountWith({
      queue,
      key: alias,
      findMounted: () => {
        const entries = parseProcMounts(readProcMounts(), base);
        atStart ??= entries;
        return findMount(toSshfsMounts(entries), alias, partialPath);
      },
      // Belegte Mountpunkte meldet bzw. umgeht mountpointFor.
      mountpoint: () => mountpointFor(atStart, alias, partialPath),
      before: mkdir,
      exec: (mountpoint) => runFn('sshfs', sshfsArgs(alias, mountpoint, { password: hasPassword, path: partialPath }), runOpts),
      rules: sshfsRules({ alias, hasPassword }),
      failure: {
        tool: 'sshfs',
        missingHint: 'Paket sshfs installieren',
        secret: hasPassword && password,
        fallback: 'Einhängen fehlgeschlagen.',
        timeoutMessage: 'Zeitüberschreitung beim Einhängen.'
      },
      cleanup: rmdir
    });
  }

  function unmount(alias, opts = {}) {
    const invalid = invalidAlias(alias);
    if (invalid) return invalid;
    const parsed = parseFolderPath(opts.path);
    if (!parsed.ok) return Promise.reject(makeCodedError('INVALID_PATH', 'Ungültiger Pfad.'));
    const partialPath = parsed.path;
    return unmountWith({
      queue,
      key: alias,
      findMounted: () => findMount(list(), alias, partialPath),
      notMountedMessage: partialPath === undefined
        ? `Host "${alias}" ist nicht eingehängt.`
        : `Ordner "${partialPath}" von "${alias}" ist nicht eingehängt.`,
      exec: (current, runOpts) => runFn('fusermount3', [opts.lazy ? '-uz' : '-u', current.mountpoint], runOpts),
      failure: {
        tool: 'fusermount3',
        missingHint: 'Paket fuse3 installieren',
        fallback: 'Aushängen fehlgeschlagen.',
        timeoutMessage: 'Zeitüberschreitung beim Aushängen.'
      },
      after: (current) => rmdir(current.mountpoint)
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
