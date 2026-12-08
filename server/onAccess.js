import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { makeCodedError, makePermanentError } from './errors.js';
import { decodeOctalEscapes, procMountEntries } from './procmounts.js';
import { normalizeRemotePath } from './paths.js';
import { run as defaultRun } from './run.js';
import { runFailure } from './runFailure.js';
import { ALIAS_RE } from './sshconfig.js';
import { entryKey, onAccessTargets, targetUsable } from './state.js';
import { expandTarget } from './targets.js';

// Einhängen bei Zugriff (#15): systemd-Automounts über den root-Helfer ssm-automount. root hängt nur im eigenen Baum
// <root>/<benutzer>/<name> ein; am Ziel im Home liegt ein Symlink dorthin, den HostDock als Benutzer verwaltet.
// Zustand und Erkennung kommen aus /proc/mounts – nie über einen Zugriff auf den Baumpfad, der würde einhängen.

/** Standardpfad des privilegierten Automount-Helfers. */
export const DEFAULT_AUTOMOUNT_HELPER = '/usr/local/sbin/ssm-automount';

/** Standardwurzel des Helferbaums. */
export const DEFAULT_AUTOMOUNT_ROOT = '/run/ssm-automount';

const NAME_SLUG_MAX = 55;
const TRIGGER_TIMEOUT_MS = 35000;
const HELPER_TIMEOUT_MS = 25000;
const UNMOUNT_TIMEOUT_MS = 15000;
const CHECK_TIMEOUT_MS = 15000;

/** Sperrgrund, solange der Helfer fehlt. */
export const HELPER_MISSING = 'Dafür fehlt der Helfer: sudo bin/install-automount';
const TIMEOUT_TEXT = 'Server antwortet nicht (Zeitlimit beim Einhängen).';

// Wie in smb.js: sudo verweigert (Regel fehlt oder verlangt ein Passwort).
const SUDO_DENIED_RE = /sudo: a password is required|is not allowed|is not in the sudoers|no tty present|sorry/i;

/**
 * Name eines Eintrags im Helferbaum: Alias (klein), bei Ordnern ».« plus Pfad-Slug wie partialMountName, auf
 * [a-z0-9._-] gefiltert und auf 55 Zeichen gekürzt, dann »-« und 8 Hex-Zeichen aus sha1 von entryKey. Hängt nur vom
 * Eintrag ab, nicht vom Ziel – ein Zielwechsel ändert also nur den Link. Erfüllt ^[a-z0-9][a-z0-9._-]{0,63}$.
 */
export function onAccessName({ alias, path: remotePath }) {
  const raw = remotePath === undefined ? alias : `${alias}.${remotePath.replace(/^\//, '').replaceAll('/', '-')}`;
  let slug = raw.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, NAME_SLUG_MAX);
  if (!/^[a-z0-9]/.test(slug)) slug = `x${slug}`.slice(0, NAME_SLUG_MAX);
  const hash = crypto.createHash('sha1').update(entryKey({ kind: 'ssh', alias, path: remotePath })).digest('hex');
  return `${slug}-${hash.slice(0, 8)}`;
}

/**
 * Ziele mit Einhängen bei Zugriff für createBackends (`links`): Map Name im Helferbaum → absoluter Linkpfad. Wie
 * onAccessTargets ohne Nur-Konfiguration-Hosts; unbrauchbare Ziele (wie bei resolveMountTarget) und solche, die sich
 * nicht auflösen lassen, fallen weg.
 */
export function onAccessLinks(state, home) {
  const out = new Map();
  for (const { entry, target } of onAccessTargets(state)) {
    if (!targetUsable(state, target, home)) continue;
    const abs = expandTarget(target, home);
    if (abs !== null) out.set(onAccessName(entry), abs);
  }
  return out;
}

/**
 * Ob der Helfer den entfernten Pfad annimmt: absolut, keine Steuerzeichen, kein »\« und kein »,«, kein »..«-Teil.
 * Spiegelt die Prüfung »Ungültiger entfernter Pfad« in system/ssm-automount (bei Änderung dort hier mitziehen), damit
 * der Server solche Ordner vorab mit Grund ablehnt, statt erst den Helfer scheitern zu lassen.
 */
export function remotePathAllowed(remotePath) {
  if (typeof remotePath !== 'string' || !remotePath.startsWith('/')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(remotePath) || /[\\,]/.test(remotePath)) return false;
  return !`${remotePath}/`.includes('/../');
}

// Zeichen, die systemd in Unit-Namen unverändert lässt (VALID_CHARS ohne »-« und »\«).
const UNIT_SAFE_RE = /^[A-Za-z0-9:_.]$/;

/**
 * Unit-Name eines Pfads wie `systemd-escape --path --suffix=<suffix>`: leere und ».«-Komponenten fallen weg, »/«
 * wird »-«, »-«, »\« und alle anderen Zeichen außer [A-Za-z0-9:_.] werden byteweise \xNN; ein Punkt am Anfang des
 * ganzen Pfads ebenfalls (gemessen mit systemd 255: /home/p/.x → home-p-.x, /.x → \x2ex).
 */
export function systemdPathUnit(absPath, suffix) {
  const simplified = absPath.split('/').filter((part) => part !== '' && part !== '.').join('/');
  if (simplified === '') return `-.${suffix}`;
  let escaped = '';
  for (const [i, byte] of [...Buffer.from(simplified, 'utf8')].entries()) {
    const char = String.fromCharCode(byte);
    if (char === '/') escaped += '-';
    else if (byte < 0x80 && UNIT_SAFE_RE.test(char) && !(i === 0 && char === '.')) escaped += char;
    else escaped += `\\x${byte.toString(16).padStart(2, '0')}`;
  }
  return `${escaped}.${suffix}`;
}

// Pfad ohne abschließende »/« (außer der Wurzel).
const withoutTrailingSlash = (p) => (p.length > 1 ? p.replace(/\/+$/, '') || '/' : p);

/**
 * Automount aus /etc/fstab am Ziel: eine Zeile mit Mountpunkt = Ziel (fstab-Escapes wie \040 dekodiert,
 * abschließender »/« egal) und Option x-systemd.automount, oder ein autofs am Ziel in /proc/mounts (die alte Unit
 * bleibt nach Löschen der Zeile bis zum Stopp aktiv). Liefert { unit } der Automount-Unit oder null.
 */
export function fstabAutomountAt({ fstabText, procMountsText, target }) {
  const wanted = withoutTrailingSlash(target);
  const inFstab = fstabText.split('\n').some((rawLine) => {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) return false;
    const fields = line.split(/\s+/);
    if (fields.length < 4) return false;
    return withoutTrailingSlash(decodeOctalEscapes(fields[1])) === wanted && fields[3].split(',').includes('x-systemd.automount');
  });
  const inProc = procMountEntries(procMountsText).some((e) => e.fstype === 'autofs' && e.mountpoint === wanted);
  return inFstab || inProc ? { unit: systemdPathUnit(wanted, 'automount') } : null;
}

/**
 * Automount-Steuerung mit injizierbaren Abhängigkeiten; createBackends belegt sie aus der Umgebung vor.
 * triggerFn(baumpfad, { timeoutMs }) löst den Automount aus und liefert ein run()-Ergebnis; Standard ist
 * `ls -1 -- <pfad>/` als Kindprozess, damit ein hängender Kernel-Zugriff nicht den Server blockiert.
 */
export function createOnAccess({
  helperPath = DEFAULT_AUTOMOUNT_HELPER,
  root = DEFAULT_AUTOMOUNT_ROOT,
  user,
  uid,
  runFn = defaultRun,
  readProcMounts,
  readFstab = () => '',
  triggerFn,
  triggerTimeoutMs = TRIGGER_TIMEOUT_MS,
  fsImpl = fs,
  env = process.env
}) {
  const userDir = path.join(root, user);
  const ownPrefix = `${userDir}/`;
  const trigger = triggerFn ?? ((p, opts) => runFn('ls', ['-1', '--', `${p}/`], { ...opts, env: { LC_ALL: 'C' } }));
  // Laufende »Einhängen«-Versuche je Name: ein zweiter Aufruf wartet auf denselben.
  const pending = new Map();

  const treePath = (name) => path.join(userDir, name);

  /** Ist der Helfer installiert (ausführbare Datei)? Ob sudo ihn erlaubt, zeigt erst ein Aufruf. */
  function available() {
    try {
      fsImpl.accessSync(helperPath, fs.constants.X_OK);
      return fsImpl.statSync(helperPath).isFile();
    } catch {
      return false;
    }
  }

  /** mounted: fuse.sshfs am Baumpfad (auch neben dem autofs); waiting: nur autofs; sonst off. */
  function state(name) {
    const at = procMountEntries(readProcMounts()).filter((e) => e.mountpoint === treePath(name));
    if (at.some((e) => e.fstype === 'fuse.sshfs')) return 'mounted';
    return at.some((e) => e.fstype === 'autofs') ? 'waiting' : 'off';
  }

  /**
   * Eingehängte Automounts mit bekanntem Namen als Einträge wie externalSshfsMounts, Mountpunkt = Link im Home.
   * Alias und Pfad kommen aus der Quelle <alias>:<pfad>/, die der Helfer selbst gebaut hat. `onAccess: true` kennzeichnet
   * sie: Aushängen geht über den Helfer, nie über fusermount3 auf den Link.
   */
  function mountedLinks(links) {
    const result = [];
    for (const { source, mountpoint, fstype } of procMountEntries(readProcMounts())) {
      if (fstype !== 'fuse.sshfs' || path.dirname(mountpoint) !== userDir) continue;
      const linkPath = links.get(path.basename(mountpoint));
      if (linkPath === undefined) continue;
      const colonIdx = source.indexOf(':');
      if (colonIdx <= 0) continue;
      const alias = source.slice(0, colonIdx);
      const remotePath = normalizeRemotePath(source.slice(colonIdx + 1));
      if (!ALIAS_RE.test(alias) || remotePath === null) continue;
      result.push({ alias, remotePath, mountpoint: linkPath, partial: remotePath !== '' && remotePath !== '/', onAccess: true });
    }
    return result;
  }

  function fstabAt(target) {
    let fstabText = '';
    try {
      fstabText = readFstab();
    } catch {
      // Ohne lesbare fstab zählt nur /proc/mounts.
    }
    return fstabAutomountAt({ fstabText, procMountsText: readProcMounts(), target });
  }

  /**
   * Ruft den Helfer über sudo; Exit 5 (belegt) → BUSY, alles andere → MOUNT_FAILED mit deutscher Meldung. Fehlender
   * Helfer, verweigertes sudo und Exit 2 (falscher Aufruf) sowie 3 (Baum oder Benutzer des Helfers unplausibel)
   * ändern sich durch Warten nicht und gelten daher als dauerhaft (Login-Lauf, #15); Exit 4, Zeitlimit und BUSY nicht.
   */
  async function callHelper(args, { action, timeoutMs = HELPER_TIMEOUT_MS }) {
    const res = await runFn('sudo', ['-n', helperPath, ...args], { timeoutMs, env: { LC_ALL: 'C' } });
    // TIMEOUT und NOT_INSTALLED ersetzt der Aufrufer unten; runFailure braucht daher nur den Ersatztext.
    const failure = runFailure(res, { fallback: 'unbekannter Fehler' });
    if (!failure) return;
    if (failure.code === 'TIMEOUT') throw makeCodedError('MOUNT_FAILED', `${action}: Zeitüberschreitung.`);
    if (failure.code === 'NOT_INSTALLED' || SUDO_DENIED_RE.test(res.stderr ?? '')) throw makePermanentError(HELPER_MISSING);
    // Der Helfer stellt seinen Meldungen »ssm-automount: « voran; die eigene Meldung sagt schon, worum es geht.
    const detail = failure.message.replace(/^ssm-automount: /gm, '');
    const message = `${action}: ${detail}`;
    if (res.code === 5) throw makeCodedError('BUSY', message);
    throw res.code === 2 || res.code === 3 ? makePermanentError(message) : makeCodedError('MOUNT_FAILED', message);
  }

  /** Agent-Socket für den Helfer: nur unter /run/user/<uid>/ (der Helfer prüft ihn erneut), sonst »-« (kein Agent). */
  function agentSocket() {
    const sock = env.SSH_AUTH_SOCK;
    return typeof sock === 'string' && sock.startsWith(`/run/user/${uid}/`) ? sock : '-';
  }

  /** Schaltet scharf; den Agenten gibt es nur als Socket unter /run/user/<uid>/ (der Helfer prüft ihn erneut). */
  function arm({ name, alias, remotePath = '/', idleMinutes = 10, followSymlinks = false }) {
    const agent = agentSocket();
    const args = ['arm', name, alias, remotePath, agent, String(idleMinutes * 60), followSymlinks === true ? 'follow' : '-'];
    return callHelper(args, { action: 'Bei Zugriff einhängen ließ sich nicht einrichten' });
  }

  function disarm(name) {
    return callHelper(['disarm', name], { action: 'Bei Zugriff einhängen ließ sich nicht abbauen' });
  }

  /** Hängt nur den sshfs-Mount aus; der Automount bleibt scharf. */
  function unmount(name, { lazy = false } = {}) {
    return callHelper(['unmount', name, ...(lazy ? ['--lazy'] : [])], { action: 'Aushängen fehlgeschlagen', timeoutMs: UNMOUNT_TIMEOUT_MS });
  }

  /** Prüft die Verbindung als Benutzer ohne Passwortweg; Fehler wie runFailure (nie AUTH_*). */
  async function checkConnection(alias) {
    const res = await runFn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '--', alias, 'true'], {
      timeoutMs: CHECK_TIMEOUT_MS,
      env: { LC_ALL: 'C' }
    });
    const failure = runFailure(res, {
      tool: 'ssh',
      missingHint: 'Paket openssh-client installieren',
      fallback: 'Verbindung fehlgeschlagen.',
      timeoutMessage: 'Server antwortet nicht (Zeitlimit bei der Verbindungsprüfung).'
    });
    if (failure) throw failure;
  }

  // Zugriff mit eigenem Zeitlimit: Auch ein Kindprozess, der nach dem Abbruch nicht endet, hält »Einhängen« nicht auf.
  async function access(p) {
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ code: null, stdout: '', stderr: '', timedOut: true }), triggerTimeoutMs);
    });
    try {
      return await Promise.race([Promise.resolve().then(() => trigger(p, { timeoutMs: triggerTimeoutMs })), timeout]);
    } catch (err) {
      return { code: null, stdout: '', stderr: String(err?.message ?? err), timedOut: false };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Hängt sofort ein, indem es auf den Baumpfad zugreift. Steht danach kein sshfs dort, prüft es die Verbindung:
   * deren Fehler (immer MOUNT_FAILED, es gibt keinen Passwortweg), sonst Zeitlimit bzw. die Unit fürs Journal.
   */
  function mountNow({ name, alias }) {
    const running = pending.get(name);
    if (running) return running;
    const attempt = (async () => {
      const res = await access(treePath(name));
      if (state(name) === 'mounted') return;
      try {
        await checkConnection(alias);
      } catch (err) {
        throw makeCodedError('MOUNT_FAILED', err.message);
      }
      if (res.timedOut || res.code === 124) throw makeCodedError('TIMEOUT', TIMEOUT_TEXT);
      throw makeCodedError('MOUNT_FAILED', `Einhängen gescheitert. Details: journalctl -u ${systemdPathUnit(treePath(name), 'mount')}`);
    })().finally(() => pending.delete(name));
    pending.set(name, attempt);
    return attempt;
  }

  // Liegt am Pfad ein eigener Link (Ziel im Baum des Benutzers)? Liefert dessen Ziel oder null; liest nie durch den Link.
  function ownLinkTarget(linkPath, info) {
    if (!info?.isSymbolicLink()) return null;
    const target = fsImpl.readlinkSync(linkPath);
    return target.startsWith(ownPrefix) ? target : null;
  }

  function lstatOrNull(p) {
    try {
      return fsImpl.lstatSync(p);
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  /**
   * Link am Ziel → Baumpfad. wanted: anlegen (Elternordner bei Bedarf), eigenen Link mit anderem Ziel ersetzen, einen
   * leeren Ordner ohne Mount (alter Mountpunkt) durch den Link ersetzen; Ordner mit Inhalt, Datei oder fremder Link →
   * »Ziel ist belegt«. Nicht wanted: nur einen eigenen Link entfernen.
   */
  function syncLink(targetPath, name, wanted) {
    const want = treePath(name);
    const busy = () => makePermanentError(`Ziel ist belegt: ${targetPath}`);
    try {
      const info = lstatOrNull(targetPath);
      const own = ownLinkTarget(targetPath, info);
      if (!wanted) {
        if (own !== null) fsImpl.unlinkSync(targetPath);
        return;
      }
      if (own === want) return;
      if (own !== null) {
        fsImpl.unlinkSync(targetPath);
      } else if (info?.isDirectory()) {
        // Erst /proc/mounts, dann readdir: ein Zugriff auf einen Mountpunkt (z. B. alter fstab-Automount) würde einhängen.
        // Der Kernel trägt den echten Pfad ein, daher zählt auch der Ordner unter dem aufgelösten Elternordner.
        const real = path.join(fsImpl.realpathSync(path.dirname(targetPath)), path.basename(targetPath));
        if (procMountEntries(readProcMounts()).some((e) => e.mountpoint === targetPath || e.mountpoint === real)) throw busy();
        if (fsImpl.readdirSync(targetPath).length > 0) throw busy();
        fsImpl.rmdirSync(targetPath);
      } else if (info !== null) {
        throw busy();
      } else {
        fsImpl.mkdirSync(path.dirname(targetPath), { recursive: true });
      }
      fsImpl.symlinkSync(want, targetPath);
    } catch (err) {
      if (err.code === 'MOUNT_FAILED') throw err;
      throw makePermanentError(err?.code === 'EACCES' || err?.code === 'EPERM'
        ? `Keine Berechtigung für ${targetPath}.`
        : `Ziel ${targetPath} nicht nutzbar (${err?.code ?? 'unbekannt'}).`);
    }
  }

  return { available, agentSocket, treePath, state, mountedLinks, fstabAt, arm, disarm, unmount, mountNow, syncLink, checkConnection };
}
