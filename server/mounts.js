import fs from 'node:fs';
import path from 'node:path';
import { run as defaultRun } from './run.js';
import { makeCodedError, makePermanentError } from './errors.js';
import { ALIAS_RE } from './sshconfig.js';
import { normalizeRemotePath, parseFolderPath } from './paths.js';
import { procMountEntries } from './procmounts.js';
import { createKeyedQueue } from './queue.js';
import { mountWith, occupiedError, unmountWith } from './mountFlow.js';
import { tildePath } from './targets.js';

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

/**
 * sshfs-Mounts außerhalb von base (eigene Ziele, #9): erkannt an der Quelle <alias>:<pfad> mit gültigem Alias.
 * Pfad leer oder »/« = ganzer Host. Quellen wie root@192.168.1.2:/x (kein Alias) zählen nicht. Mit `home` zählen nur
 * Mounts darin, mit `uid` keine, deren user_id= jemand anderem gehört – ein fremder Benutzer soll keinen Mount mit
 * passender Quelle unterschieben können. `home` darf auch eine Liste sein (Home und sein echter Pfad hinter Symlinks).
 */
export function externalSshfsMounts(text, base, { home, uid } = {}) {
  const resolvedBase = path.resolve(base);
  const homeDirs = home === undefined ? undefined : [home].flat().map((h) => path.resolve(h));
  const mounts = [];
  for (const { source, mountpoint, fstype, options } of procMountEntries(text)) {
    if (fstype !== 'fuse.sshfs' || path.dirname(mountpoint) === resolvedBase) continue;
    if (homeDirs !== undefined && !homeDirs.some((h) => mountpoint.startsWith(`${h}/`))) continue;
    const owner = /(?:^|,)user_id=(\d+)(?:,|$)/.exec(options ?? '');
    if (uid !== undefined && owner && Number(owner[1]) !== uid) continue;
    const colonIdx = source.indexOf(':');
    if (colonIdx <= 0) continue;
    const alias = source.slice(0, colonIdx);
    if (!ALIAS_RE.test(alias)) continue;
    const rawPath = source.slice(colonIdx + 1);
    // Eine Quelle, die kein gültiger absoluter Pfad ist (z. B. alias:unterordner), ist kein Ganz-Host-Mount.
    const remotePath = normalizeRemotePath(rawPath);
    if (remotePath === null) continue;
    mounts.push({ alias, remotePath, mountpoint, partial: remotePath !== '' && remotePath !== '/' });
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
// allowOther: Haken »Auch für andere Benutzer und Container freigeben« eines eigenen Ziels (#9).
export function sshfsArgs(alias, mountpoint, { password = false, path = '/', allowOther = false } = {}) {
  const auth = password
    ? `${COMMON_SSHFS_OPTIONS},password_stdin,NumberOfPasswordPrompts=1,PubkeyAuthentication=no,PreferredAuthentications=password,StrictHostKeyChecking=yes`
    : `${COMMON_SSHFS_OPTIONS},BatchMode=yes,StrictHostKeyChecking=accept-new`;
  const opts = allowOther ? `${auth},allow_other` : auth;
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
    // allow_other ohne Erlaubnis in /etc/fuse.conf (Haken eines eigenen Ziels)
    whenFailed((stderr) =>
      /allow_other/.test(stderr) && /user_allow_other/.test(stderr)
        ? makeCodedError('MOUNT_FAILED', 'Freigabe für andere Benutzer nicht erlaubt: In /etc/fuse.conf fehlt »user_allow_other«.')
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

// Echter Pfad (synchron) für die Erkennung beim Start; ohne auflösbaren Pfad der Pfad selbst.
function realpathSyncOr(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * Erstellt die Mount-Steuerung mit injizierbaren Abhängigkeiten; readProcMounts belegt createBackends vor.
 */
export function createMounts(deps) {
  // Basisverzeichnis (#8): fester String oder Getter, der bei jedem Zugriff neu gelesen wird.
  const baseOf = typeof deps.base === 'function' ? deps.base : () => deps.base;
  const base = () => path.resolve(baseOf());
  // Alte Basisverzeichnisse eines offenen Umzugs: deren direkte Kind-Ordner zählen beim Aufräumen ebenfalls als eigene.
  const ownBases = deps.ownBases ?? (() => []);
  const runFn = deps.run ?? defaultRun;
  const readProcMounts = deps.readProcMounts;
  const mkdir = deps.mkdir ?? ((p) => fs.promises.mkdir(p, { recursive: true }).then(() => {}));
  const rmdir = deps.rmdir ?? ((p) => fs.promises.rmdir(p).catch(() => {}));
  // Für die Prüfung eines eigenen Ziels: stat liefert null, wenn es den Pfad nicht gibt.
  const stat = deps.stat ?? ((p) => fs.promises.stat(p).catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err))));
  const readdir = deps.readdir ?? ((p) => fs.promises.readdir(p));
  const realpath = deps.realpath ?? ((p) => fs.promises.realpath(p));
  // Eigentümer für die Erkennung außerhalb von base (externalSshfsMounts); ohne Angabe keine Einschränkung. Der Kernel
  // trägt Mountpunkte mit aufgelösten Symlinks ein, daher zählt neben dem Home auch sein echter Pfad (#9, Review I-1).
  const home = deps.home;
  const homes = home === undefined ? undefined : new Set([home, realpathSyncOr(home)]);
  const owner = { get home() { return homes && [...homes]; }, uid: deps.uid };
  // Eingehängte Automounts (#15) als fertige Listeneinträge mit dem Link im Home als Mountpunkt; ohne Angabe keine.
  const onAccessMounts = deps.onAccessMounts ?? (() => []);

  // Echter Pfad oder Ersatzwert, falls es den Pfad nicht gibt bzw. er sich nicht auflösen lässt.
  const realpathOr = (p, fallback) => realpath(p).catch(() => fallback);

  /**
   * Echter Pfad eines eigenen Ziels: der nächste vorhandene Vorfahr aufgelöst, der Rest angehängt. Er muss im (echten)
   * Home und außerhalb von base liegen – sonst stünde der Mount in /proc/mounts an einem Ort, an dem die Erkennung ihn
   * nie findet, und ließe sich über die App weder sehen noch aushängen.
   */
  async function realTarget(target) {
    let current = target;
    const rest = [];
    let real;
    while (real === undefined) {
      try {
        real = path.join(await realpath(current), ...rest);
      } catch (err) {
        const parent = path.dirname(current);
        if (err.code !== 'ENOENT' || parent === current) {
          throw makeCodedError('MOUNT_FAILED', `Ziel kann nicht angelegt werden: ${target}`);
        }
        rest.unshift(path.basename(current));
        current = parent;
      }
    }
    if (home === undefined) return real;
    const realHome = await realpathOr(home, home);
    homes.add(realHome);
    const realBase = await realpathOr(base(), base());
    if (!real.startsWith(`${realHome}/`) && !real.startsWith(`${home}/`)) {
      throw makeCodedError('MOUNT_FAILED', `Ziel führt über einen symbolischen Link aus dem Home-Verzeichnis heraus: ${target} → ${real}`);
    }
    if (real === realBase || real.startsWith(`${realBase}/`)) {
      throw makeCodedError('MOUNT_FAILED', `Ziel führt über einen symbolischen Link ins Basisverzeichnis (${tildePath(base(), home)}): ${target} → ${real}`);
    }
    return real;
  }

  const queue = createKeyedQueue();

  // Mounts unter base zuerst (deren Ordnernamen-Regeln), dann Alias-Quellen an eigenen Zielen außerhalb (#9).
  function sshfsMountsOf(text) {
    const current = base();
    return [...toSshfsMounts(parseProcMounts(text, current)), ...externalSshfsMounts(text, current, owner)];
  }

  // procMountsText: schon gelesener Text von /proc/mounts (sonst liest list ihn selbst, einmal für beide Quellen).
  function list(procMountsText = readProcMounts()) {
    return [...sshfsMountsOf(procMountsText), ...onAccessMounts(procMountsText)];
  }

  // Nur Ordner, die die App unter base selbst anlegt, räumt sie wieder weg – ein eigenes Ziel bleibt stehen.
  const isOwnFolder = (mountpoint) => {
    const dir = path.dirname(mountpoint);
    return dir === base() || ownBases().some((b) => path.resolve(b) === dir);
  };

  /**
   * Vorbereitung eines eigenen Ziels: schon belegt (irgendein Eintrag in /proc/mounts genau dort)? Datei statt Ordner?
   * Nicht leer (ein Mount würde den Inhalt verdecken)? Sonst Ordner samt Eltern anlegen.
   */
  async function prepareTarget(target) {
    const foreign = procMountEntries(readProcMounts()).find((e) => e.mountpoint === target);
    if (foreign) throw Object.assign(occupiedError(target, foreign), { permanent: true });
    const info = await targetIo(target, () => stat(target));
    if (info && !info.isDirectory()) throw makePermanentError(`Ziel ist kein Ordner: ${target}`);
    if (info && (await targetIo(target, () => readdir(target))).length > 0) {
      throw makePermanentError(`Ziel ist nicht leer: ${target}`);
    }
    await targetIo(target, () => mkdir(target));
  }

  // Dateisystemfehler am Ziel (außer ENOENT, das stat bereits als »fehlt« meldet) als deutsche, dauerhafte Meldung.
  async function targetIo(target, fn) {
    try {
      return await fn();
    } catch (err) {
      throw makePermanentError(err?.code === 'EACCES' || err?.code === 'EPERM'
        ? `Keine Berechtigung für ${target}.`
        : `Ziel ${target} nicht nutzbar (${err?.code ?? 'unbekannt'}).`);
    }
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
    if (partialPath !== undefined) return path.join(base(), freeFolderName(entries, partialMountName(alias, partialPath)));
    const taken = entries.find((e) => e.folder.toLowerCase() === alias.toLowerCase());
    if (taken) throw occupiedError(taken.mountpoint, taken);
    return path.join(base(), alias);
  }

  /**
   * Hängt ein; `target` ({ path, shared }) ist ein eigenes Ziel (#9): Mountpunkt genau dort, Ordner bleibt nach
   * Fehlschlag und Aushängen stehen, `shared` setzt allow_other. Ohne target wie bisher unter base.
   */
  function mount(alias, { password, path: remote, target } = {}) {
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
        const text = readProcMounts();
        atStart ??= parseProcMounts(text, base());
        return findMount(sshfsMountsOf(text), alias, partialPath);
      },
      // Belegte Mountpunkte meldet bzw. umgeht mountpointFor; ein eigenes Ziel prüft prepareTarget.
      mountpoint: async () => (target ? realTarget(target.path) : mountpointFor(atStart, alias, partialPath)),
      before: target ? prepareTarget : mkdir,
      exec: (mountpoint) =>
        runFn('sshfs', sshfsArgs(alias, mountpoint, { password: hasPassword, path: partialPath, allowOther: Boolean(target?.shared) }), runOpts),
      rules: sshfsRules({ alias, hasPassword }),
      failure: {
        tool: 'sshfs',
        missingHint: 'Paket sshfs installieren',
        secret: hasPassword && password,
        fallback: 'Einhängen fehlgeschlagen.',
        timeoutMessage: 'Zeitüberschreitung beim Einhängen.'
      },
      cleanup: (mountpoint) => (isOwnFolder(mountpoint) ? rmdir(mountpoint) : undefined)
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
      // Automounts (#15) hängt nur der Helfer aus; fusermount3 auf ihren Link darf nie laufen.
      findMounted: () => findMount(list().filter((m) => !m.onAccess), alias, partialPath),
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
      after: (current) => (isOwnFolder(current.mountpoint) ? rmdir(current.mountpoint) : undefined)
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
