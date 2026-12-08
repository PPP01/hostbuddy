import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import { procMountEntries } from './procmounts.js';
import { createKeyedQueue } from './queue.js';
import { makeCodedError, makePermanentError, redactSecret } from './errors.js';
import { run as defaultRun } from './run.js';
import { runFailure } from './runFailure.js';
import { mountWith, occupiedError, unmountWith } from './mountFlow.js';
import { CONTROL_CHARS_RE } from './paths.js';

// SMB-Freigaben über CIFS-Kernel-Mounts: Validierung, Parsing, Symlinks.
// Host-, Freigaben- und Zugangsdatennamen gelangen in Befehle und Pfade –
// deshalb werden sie streng geprüft.

/** Hostname oder IPv4: 1–253 Byte, nur [A-Za-z0-9.-], kein führendes/endendes `.` oder `-`, kein `..`. */
export function isValidHost(host) {
  if (typeof host !== 'string') return false;
  if (Buffer.byteLength(host) < 1 || Buffer.byteLength(host) > 253) return false;
  if (!/^[A-Za-z0-9.-]+$/.test(host)) return false;
  if (/^[.-]|[.-]$/.test(host)) return false;
  return !host.includes('..');
}

/** Freigabename: nicht leer, höchstens 80 Byte, keine Steuerzeichen, kein `/`, `\`, `|` oder `,`, kein führendes `-`, nicht `.`/`..`. */
export function isValidShare(name) {
  if (typeof name !== 'string') return false;
  if (Buffer.byteLength(name) < 1 || Buffer.byteLength(name) > 80) return false;
  if (CONTROL_CHARS_RE.test(name) || /[/\\|,]/.test(name)) return false;
  if (name === '.' || name === '..') return false;
  return !name.startsWith('-');
}

/** Benutzer oder Domain: höchstens 64 Byte, keine Steuerzeichen, kein `/ \ ; @ % , = " '`, keine führenden/endenden Leerzeichen; leer erlaubt. */
export function isValidCredField(value) {
  if (typeof value !== 'string') return false;
  if (Buffer.byteLength(value) > 64) return false;
  if (value !== value.trim()) return false;
  return !CONTROL_CHARS_RE.test(value) && !/[/\\;@%,="']/.test(value);
}

/** Passwort: 1–254 Byte, keine Steuerzeichen (kein Zeilenumbruch, da stdin zeilenweise gelesen wird). */
export function isValidPassword(value) {
  if (typeof value !== 'string') return false;
  if (Buffer.byteLength(value) < 1 || Buffer.byteLength(value) > 254) return false;
  return !CONTROL_CHARS_RE.test(value);
}

/**
 * Parst die Ausgabe von `smbclient -L -g`.
 * Behält nur Zeilen der Form `Disk|<Name>|…`, entfernt `$`-Suffixe,
 * ungültige Namen und Duplikate; sortiert mit localeCompare('de'), max. 500.
 * Die Prompt-Zeile »Password for […]:« enthält kein `|` und wird ignoriert.
 */
export function parseSmbclientList(stdout) {
  const seen = new Set();
  const names = [];
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('Disk|')) continue;
    const parts = line.split('|');
    if (parts.length < 2) continue;
    const name = parts[1];
    if (!name || name.endsWith('$')) continue;
    if (!isValidShare(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  names.sort((a, b) => a.localeCompare(b, 'de'));
  return names.slice(0, 500);
}

/**
 * Liest CIFS-Einträge aus /proc/mounts-Text.
 * Liefert nur Einträge mit fstype === 'cifs', Mountpunkt <mountRoot>/<host>/<share>
 * (genau zwei Segmente, Oktal-Escapes dekodiert) und Quelle //<host>/<share>
 * (genau zwei Segmente); ungültige Host-/Freigabenamen werden verworfen.
 */
export function parseCifsMounts(text, mountRoot) {
  const root = mountRoot.replace(/\/+$/, '');
  const result = [];
  for (const { source, mountpoint, fstype } of procMountEntries(text)) {
    if (fstype !== 'cifs') continue;
    // Mountpunkt muss genau <mountRoot>/<host>/<share> sein
    if (!mountpoint.startsWith(root + '/')) continue;
    const rel = mountpoint.slice(root.length + 1).split('/');
    if (rel.length !== 2 || !rel[0] || !rel[1]) continue;
    const [host, share] = rel;
    if (!isValidHost(host) || !isValidShare(share)) continue;
    // Quelle muss genau //<host>/<share> sein
    if (!/^\/\/[^/]+\/[^/]+$/.test(source)) continue;
    result.push({ host, share, mountpoint });
  }
  return result;
}

/**
 * Hält Symlinks unter `base` für eingehängte CIFS-Freigaben aktuell.
 * Legt `base/<host>-<share>` → `mountpoint` an, ersetzt eigene Links mit
 * falschem Ziel, entfernt verwaiste eigene Links (Ziel beginnt mit
 * `<mountRoot>/`), fasst Verzeichnisse, Dateien und fremde Links nie an.
 * Wirft nie. Gibt Map<host/share-Schlüssel, linkPath> zurück.
 * Optional ist ein injizierbares fs-Objekt für Tests möglich.
 */
export function syncLinks(base, mountRoot, mounted, fsImpl = fs, customLinks = new Map()) {
  const ownPrefix = mountRoot.replace(/\/+$/, '') + '/';
  const result = new Map();

  // Eigene Ziele (#9): Freigaben mit Eintrag in customLinks bekommen ihren Link dort, nicht unter base.
  syncCustomLinks(ownPrefix, mounted, customLinks, fsImpl, result);

  // Erwartete Links: linkname → { key, mountpoint }
  const expected = new Map();
  for (const { host, share, mountpoint } of mounted) {
    if (customLinks.has(entryKey(host, share))) continue;
    const name = `${host}-${share}`;
    if (Buffer.byteLength(name) > 255) continue;
    expected.set(name, { key: entryKey(host, share), mountpoint });
  }

  // Verzeichnis bei Bedarf anlegen (z. B. ~/mnt nach Neustart)
  try {
    fsImpl.mkdirSync(base, { recursive: true });
  } catch {
    // Erstellen fehlgeschlagen – weiter unten lesbar oder nicht
  }

  // Bestehende Einträge einlesen
  let entries = [];
  try {
    entries = fsImpl.readdirSync(base, { withFileTypes: true });
  } catch {
    // Ordner nicht lesbar – trotzdem keine Ausnahme werfen
  }
  const existingNames = new Set(entries.map((e) => e.name));

  // Bestehende Symlinks verarbeiten
  for (const entry of entries) {
    if (!entry.isSymbolicLink()) continue;
    const name = entry.name;
    const linkPath = path.join(base, name);
    let target;
    try {
      target = fsImpl.readlinkSync(linkPath);
    } catch {
      continue;
    }
    // Fremde Links (Ziel beginnt nicht mit mountRoot/) nie anfassen
    if (!target.startsWith(ownPrefix)) continue;

    const exp = expected.get(name);
    if (!exp) {
      // Verwaister eigener Link → entfernen
      try { fsImpl.unlinkSync(linkPath); } catch {}
    } else if (target === exp.mountpoint) {
      // Korrekter eigener Link → behalten
      result.set(exp.key, linkPath);
    } else {
      // Eigener Link mit falschem Ziel → ersetzen
      try {
        fsImpl.unlinkSync(linkPath);
        fsImpl.symlinkSync(exp.mountpoint, linkPath);
        result.set(exp.key, linkPath);
      } catch {}
    }
  }

  // Neue Links für Mounts ohne vorhandenen Link anlegen
  for (const [name, { key, mountpoint }] of expected) {
    if (result.has(key)) continue;      // korrekter Link schon vorhanden
    if (existingNames.has(name)) continue; // Name belegt durch Verzeichnis/Datei/fremden Link
    const linkPath = path.join(base, name);
    try {
      fsImpl.symlinkSync(mountpoint, linkPath);
      result.set(key, linkPath);
    } catch {}
  }

  return result;
}

/** Ist linkPath ein eigener Link (Ziel unter mountRoot)? Liefert sein Ziel oder null; wirft nie. */
function ownLinkTarget(linkPath, ownPrefix, fsImpl) {
  try {
    if (!fsImpl.lstatSync(linkPath).isSymbolicLink()) return null;
    const target = fsImpl.readlinkSync(linkPath);
    return target.startsWith(ownPrefix) ? target : null;
  } catch {
    return null;
  }
}

/** Liegt an linkPath irgendetwas (auch ein toter Link)? Wirft nie. */
function pathTaken(linkPath, fsImpl) {
  try {
    fsImpl.lstatSync(linkPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Links an eigenen Zielen: für eingehängte Freigaben anlegen (Elternordner bei Bedarf) bzw. ein eigenes falsches Ziel
 * ersetzen; für nicht eingehängte einen eigenen Link entfernen. Ordner, Dateien und fremde Links bleiben unberührt.
 * Trägt angelegte bzw. vorhandene Links in result ein. Wirft nie.
 */
function syncCustomLinks(ownPrefix, mounted, customLinks, fsImpl, result) {
  const mountedByKey = new Map(mounted.map((m) => [entryKey(m.host, m.share), m.mountpoint]));
  for (const [key, linkPath] of customLinks) {
    const mountpoint = mountedByKey.get(key);
    const current = ownLinkTarget(linkPath, ownPrefix, fsImpl);
    try {
      if (mountpoint === undefined) {
        if (current !== null) fsImpl.unlinkSync(linkPath);
        continue;
      }
      if (current === mountpoint) {
        result.set(key, linkPath);
        continue;
      }
      if (current !== null) fsImpl.unlinkSync(linkPath);
      else if (pathTaken(linkPath, fsImpl)) continue; // Ordner, Datei oder fremder Link: nie anfassen
      fsImpl.mkdirSync(path.dirname(linkPath), { recursive: true });
      fsImpl.symlinkSync(mountpoint, linkPath);
      result.set(key, linkPath);
    } catch {
      // Ein Link, der nicht angelegt werden kann, fehlt eben; »Dateien« nutzt dann den Mountpunkt.
    }
  }
}

/** Prüft user, domain und password; gibt einen Fehler oder null zurück. */
export function validateCreds({ user, domain, password } = {}) {
  if (user !== undefined && !isValidCredField(user)) {
    return makeCodedError('INVALID', 'Ungültiger Benutzername.');
  }
  if (domain !== undefined && !isValidCredField(domain)) {
    return makeCodedError('INVALID', 'Ungültige Domain.');
  }
  if (password !== undefined && !isValidPassword(password)) {
    return makeCodedError('INVALID', 'Ungültiges Passwort.');
  }
  // Passwort ohne Benutzer ist nicht erlaubt
  if (password !== undefined && !user) {
    return makeCodedError('INVALID', 'Benutzername fehlt.');
  }
  return null;
}

/** Liefert den Eintrag am genauen Pfad `mountpoint`, dessen Dateisystemtyp nicht `fstype` ist, sonst null. */
export function foreignMountAt(procText, mountpoint, fstype) {
  const entry = procMountEntries(procText).find((e) => e.mountpoint === mountpoint && e.fstype !== fstype);
  return entry ? { fstype: entry.fstype, source: entry.source } : null;
}

/** Einheitlicher Schlüssel für Server/Freigabe-Kombination. */
const entryKey = (host, share) => `${host.toLowerCase()}/${share.toLowerCase()}`;

/** Sucht die eingehängte Freigabe zu Host und Freigabe (ohne Beachtung der Schreibweise). */
export function findShare(list, host, share) {
  if (typeof host !== 'string' || typeof share !== 'string') return undefined;
  const key = entryKey(host, share);
  return list.find((m) => entryKey(m.host, m.share) === key);
}

/** AUTH_FAILED oder AUTH_REQUIRED, je nachdem ob ein Passwort vorlag. */
function authError(password) {
  return password
    ? makeCodedError('AUTH_FAILED', 'Anmeldung fehlgeschlagen.')
    : makeCodedError('AUTH_REQUIRED', 'Anmeldung erforderlich.');
}

/** UNREACHABLE-Fehler mit Hostname in der Meldung. */
function unreachableError(host) {
  return makeCodedError('UNREACHABLE', `Server ${host} ist nicht erreichbar.`);
}

/** TCP-Erreichbarkeit des SMB-Ports; wirft nie. */
export function defaultProbe(host, { port = 445, timeoutMs = 3000 } = {}) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

// Sudo-Fehlermuster, die auf eine fehlende/falsche sudoers-Konfiguration
// hinweisen (in dieser Reihenfolge nach mount-error-Mustern prüfen).
// Schreibweise-unabhängig, damit »Sorry, user … is not allowed to execute …«
// und »Sorry, try again.« erfasst werden.
const SUDO_DENIED_RE =
  /sudo: a password is required|is not allowed|is not in the sudoers|no tty present|sorry/i;

/** NOT_INSTALLED-Fehler für fehlenden oder (per sudo) nicht freigegebenen CIFS-Helfer. */
function helperMissingError() {
  return makeCodedError(
    'NOT_INSTALLED',
    'CIFS-Helfer nicht eingerichtet – `sudo bin/install-cifs` ausführen.'
  );
}

/**
 * Regel fürs Einhängen und Aushängen: fehlender Helfer (ENOENT) oder verweigertes sudo → NOT_INSTALLED.
 * Sie ersetzt jedes NOT_INSTALLED aus runFailure; dessen Angaben brauchen daher weder tool noch missingHint.
 */
function helperDenied(res, failure) {
  if (failure.code === 'TIMEOUT') return null;
  return failure.code === 'NOT_INSTALLED' || SUDO_DENIED_RE.test(res.stderr ?? '') ? helperMissingError() : null;
}

/**
 * Fehlerregeln des Helfers beim Einhängen (für mountWith).
 * Reihenfolge: mount error(N) > TIMEOUT > ENOENT/sudo > Exit 2/3 > allgemeiner Fehler aus runFailure.
 */
function helperMountRules(password, share, host) {
  const output = (res) => `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  return [
    // mount error(13) → AUTH_* (vor sudo-Mustern prüfen)
    (res) => (/mount error\(13\)/.test(output(res)) ? authError(password) : null),
    // mount error(110|111|112|113) → UNREACHABLE
    (res) => (/mount error\(11[0123]\)/.test(output(res)) ? unreachableError(host) : null),
    // mount error(2|6) → MOUNT_FAILED »nicht gefunden«
    (res) => (/mount error\([26]\)/.test(output(res))
      ? makeCodedError('MOUNT_FAILED', `Freigabe ${share} wurde auf ${host} nicht gefunden.`)
      : null),
    // mount error(95) → MOUNT_FAILED mit SMB1-Hinweis
    (res) => (/mount error\(95\)/.test(output(res))
      ? makeCodedError('MOUNT_FAILED', `Freigabe ${share} auf ${host}: vermutlich spricht der Server nur SMB1.`)
      : null),
    // TIMEOUT bleibt; ENOENT oder sudo-Verweigerung → NOT_INSTALLED
    helperDenied,
    // Exit 2/3 des Helfers → MOUNT_FAILED mit Helfer-Meldung (stdout und stderr)
    (res) => (res.code === 2 || res.code === 3
      ? makeCodedError('MOUNT_FAILED', redactSecret(output(res), password).trim() || 'Einhängen fehlgeschlagen.')
      : null)
  ];
}

/** Standardpfad des privilegierten CIFS-Helfers. */
export const DEFAULT_CIFS_HELPER = '/usr/local/sbin/ssm-cifs';

/**
 * CIFS-Mount-Steuerung mit injizierbaren Abhängigkeiten; readProcMounts belegt createBackends vor.
 * `base` = ~/mnt (Symlinks), `mountRoot` = /run/ssm-cifs/mnt/<uid>.
 */
export function createSmb(deps = {}) {
  const runFn = deps.run ?? defaultRun;
  // Basisverzeichnis (#8): fester String oder Getter, der bei jedem Abruf neu gelesen wird.
  const baseOf = typeof deps.base === 'function' ? deps.base : () => deps.base ?? '';
  const mountRoot = (deps.mountRoot ?? '').replace(/\/+$/, '');
  const readProcMounts = deps.readProcMounts;
  const probe = deps.probe ?? defaultProbe;
  const helperPath = deps.helper ?? DEFAULT_CIFS_HELPER;
  // Eigene Ziele (#9): Map »host/share« (klein) → absoluter Linkpfad; ohne Angabe keine.
  const linkTargets = deps.linkTargets ?? (() => new Map());

  const queue = createKeyedQueue();
  const shareCache = new Map();

  function list() {
    const text = readProcMounts();
    const mounted = parseCifsMounts(text, mountRoot);
    const links = syncLinks(baseOf(), mountRoot, mounted, fs, linkTargets());
    return mounted.map(({ host, share, mountpoint }) => {
      const linkPath = links.get(entryKey(host, share));
      return linkPath ? { host, share, mountpoint, linkPath } : { host, share, mountpoint };
    });
  }

  function findMounted(host, share) {
    return findShare(list(), host, share);
  }

  function mount({ host, share, user, domain, password } = {}) {
    // Validierung
    if (!isValidHost(host)) return Promise.reject(makeCodedError('INVALID', 'Ungültiger Host.'));
    if (!isValidShare(share)) return Promise.reject(makeCodedError('INVALID', 'Ungültiger Freigabename.'));
    const credsErr = validateCreds({ user, domain, password });
    if (credsErr) return Promise.reject(credsErr);

    // Passwort geht ausschließlich über stdin
    const input = `${user ?? ''}\n${domain ?? ''}\n${password ?? ''}\n`;
    return mountWith({
      queue,
      key: entryKey(host, share),
      findMounted: () => findMounted(host, share),
      mountpoint: async () => `${mountRoot}/${host}/${share}`,
      // Fremdbelegung des festen Mountpunkts, danach Erreichbarkeit prüfen
      before: async (mountpoint) => {
        const foreign = foreignMountAt(readProcMounts(), mountpoint, 'cifs');
        if (foreign) throw occupiedError(mountpoint, foreign);
        // Eigenes Ziel: dort darf nur der eigene Link liegen, sonst wäre die Freigabe eingehängt, aber nirgends verlinkt.
        const linkPath = linkTargets().get(entryKey(host, share));
        if (linkPath && pathTaken(linkPath, fs) && ownLinkTarget(linkPath, `${mountRoot}/`, fs) === null) {
          throw makePermanentError(`Ziel ist belegt: ${linkPath}`);
        }
        if (!(await probe(host))) throw unreachableError(host);
      },
      exec: () => runFn('sudo', ['-n', helperPath, 'mount', host, share], { input, timeoutMs: 25000, env: { LC_ALL: 'C' } }),
      rules: helperMountRules(password, share, host),
      failure: { secret: password, fallback: 'Einhängen fehlgeschlagen.', timeoutMessage: 'Zeitüberschreitung.' }
      // kein cleanup: den Mountpunkt-Ordner verwaltet der Helfer
    });
  }

  function unmount({ host, share, lazy = false } = {}) {
    if (!isValidHost(host) || !isValidShare(share)) {
      return Promise.reject(makeCodedError('INVALID', 'Ungültiger Host oder Freigabename.'));
    }
    return unmountWith({
      queue,
      key: entryKey(host, share),
      findMounted: () => findMounted(host, share),
      notMountedMessage: `Freigabe ${share} auf ${host} ist nicht eingehängt.`,
      exec: (_target, runOpts) =>
        runFn('sudo', ['-n', helperPath, 'umount', host, share, ...(lazy ? ['--lazy'] : [])], runOpts),
      rules: [helperDenied],
      failure: { fallback: 'Aushängen fehlgeschlagen.', timeoutMessage: 'Zeitüberschreitung beim Aushängen.' },
      // Symlink-Abgleich (entfernt den verwaisten Link)
      after: () => {
        list();
      }
    });
  }

  /**
   * Listet SMB-Freigaben eines Hosts mit `smbclient -L -g` auf.
   * Das Passwort geht ausschließlich über stdin; smbclient fragt selbst ab
   * (Samba 4.19.5: PASSWD_FD über Pipes unbrauchbar – »empty password«).
   * PASSWD, PASSWD_FD und PASSWD_FILE werden aus der geerbten Umgebung
   * entfernt, damit nichts Vorrang haben kann.
   */
  function listShares({ host, user, domain, password } = {}) {
    // Validierung vor der Queue
    if (!isValidHost(host)) return Promise.reject(makeCodedError('INVALID', 'Ungültiger Host.'));
    const credsErr = validateCreds({ user, domain, password });
    if (credsErr) return Promise.reject(credsErr);

    return queue.enqueue(`list:${host.toLowerCase()}`, async () => {
      // Erreichbarkeit prüfen
      if (!(await probe(host))) {
        throw unreachableError(host);
      }

      const hasPassword = password !== undefined;
      // Mit Passwort liest smbclient von stdin; ohne Passwort als Gast mit -N
      const args = ['-L', host, '-g'];
      const runOpts = {
        env: { LC_ALL: 'C' },
        dropEnv: ['PASSWD', 'PASSWD_FD', 'PASSWD_FILE'],
        timeoutMs: 15000
      };

      if (hasPassword) {
        args.push('-U', user, ...(domain ? ['-W', domain] : []));
        runOpts.input = password + '\n';
      } else {
        args.push('-U', 'guest', '-N');
      }

      const res = await runFn('smbclient', args, runOpts);

      const failure = runFailure(res, {
        tool: 'smbclient',
        missingHint: 'Paket smbclient installieren',
        secret: password,
        fallback: 'Auflisten fehlgeschlagen.',
        timeoutMessage: 'Zeitüberschreitung.'
      });

      // Erfolg: Freigaben parsen und cachen (je Host kleingeschrieben)
      if (!failure) {
        const shares = parseSmbclientList(res.stdout ?? '');
        shareCache.set(host.toLowerCase(), shares);
        return shares;
      }

      if (failure.code === 'TIMEOUT' || failure.code === 'NOT_INSTALLED') throw failure;

      // Fehlertexte aus stdout + stderr auswerten (smbclient schreibt auf stdout)
      const text = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;

      if (/NT_STATUS_LOGON_FAILURE|NT_STATUS_ACCESS_DENIED|NT_STATUS_ACCOUNT_DISABLED/.test(text)) {
        throw authError(password);
      }

      if (/NT_STATUS_HOST_UNREACHABLE|NT_STATUS_CONNECTION_REFUSED|NT_STATUS_IO_TIMEOUT|Connection to .* failed/.test(text)) {
        throw unreachableError(host);
      }

      // Sonstiger nicht-null Exit-Code: smbclient schreibt Fehler auf stdout, stderr trägt oft nur
      // Konfigurationswarnungen – deshalb beides zusammen (wie vor runFailure).
      // Erst schwärzen, dann kürzen (wie runFailure): ein Passwort mit Randleerzeichen bliebe sonst stehen.
      throw makeCodedError('MOUNT_FAILED', redactSecret(text, password).trim() || 'Auflisten fehlgeschlagen.');
    });
  }

  function cachedShares(host) {
    return [...(shareCache.get(String(host).toLowerCase()) ?? [])];
  }

  function isLoaded(host) {
    return shareCache.has(String(host).toLowerCase());
  }

  // Gelöschter Server: Freigaben vergessen, damit ein neu angelegter Server nicht »geladen« erscheint.
  function forget(host) {
    shareCache.delete(String(host).toLowerCase());
  }

  return { list, mount, unmount, listShares, cachedShares, isLoaded, forget };
}

/** Rein: Ansicht je Server aus gemerkten und eingehängten Freigaben. */
export function buildSmbView(servers, mounted, cached, isLoaded = (host) => cached(host).length > 0, hasPassword = () => false) {
  return {
    servers: servers.map(({ host, user, domain }) => {
      const h = host.toLowerCase();
      const byKey = new Map();
      for (const name of cached(host)) byKey.set(name.toLowerCase(), { name, mounted: false });
      for (const m of mounted) {
        if (m.host.toLowerCase() !== h) continue;
        const key = m.share.toLowerCase();
        const entry = byKey.get(key) ?? { name: m.share };
        byKey.set(key, { name: entry.name, mounted: true, mountpoint: m.mountpoint, ...(m.linkPath ? { linkPath: m.linkPath } : {}) });
      }
      const shares = [...byKey.values()].sort(
        (a, b) => Number(b.mounted) - Number(a.mounted) || a.name.localeCompare(b.name, 'de')
      );
      return { host, user, domain, loaded: Boolean(isLoaded(host)), shares, hasPassword: Boolean(hasPassword(host)) };
    })
  };
}

/** Rein: Server-Einträge für die Server-Liste (Alias `smb:<host>`, Zähler eingehängter Freigaben). */
export function buildSmbHosts(servers, mounted) {
  return servers.map((server) => {
    const h = server.host.toLowerCase();
    const mountedCount = mounted.filter((m) => m.host.toLowerCase() === h).length;
    return {
      kind: 'smb-server',
      alias: `smb:${h}`,
      host: server.host,
      user: server.user || undefined,
      domain: server.domain,
      hostName: server.host,
      mounted: mountedCount > 0,
      mountedCount
    };
  });
}
