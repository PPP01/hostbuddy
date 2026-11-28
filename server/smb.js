import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import { decodeOctalEscapes } from './mounts.js';
import { run as defaultRun } from './run.js';

// SMB-Freigaben über CIFS-Kernel-Mounts: Validierung, Parsing, Symlinks.
// Host-, Freigaben- und Zugangsdatennamen gelangen in Befehle und Pfade –
// deshalb werden sie streng geprüft.

// Steuerzeichen (\x00-\x1f, \x7f)
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/;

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
  if (CONTROL.test(name) || /[/\\|,]/.test(name)) return false;
  if (name === '.' || name === '..') return false;
  return !name.startsWith('-');
}

/** Benutzer oder Domain: höchstens 64 Byte, keine Steuerzeichen, kein `/ \ ; @ % , = " '`, keine führenden/endenden Leerzeichen; leer erlaubt. */
export function isValidCredField(value) {
  if (typeof value !== 'string') return false;
  if (Buffer.byteLength(value) > 64) return false;
  if (value !== value.trim()) return false;
  return !CONTROL.test(value) && !/[/\\;@%,="']/.test(value);
}

/** Passwort: 1–254 Byte, keine Steuerzeichen (kein Zeilenumbruch, da stdin zeilenweise gelesen wird). */
export function isValidPassword(value) {
  if (typeof value !== 'string') return false;
  if (Buffer.byteLength(value) < 1 || Buffer.byteLength(value) > 254) return false;
  return !CONTROL.test(value);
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
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const fields = line.split(/\s+/);
    if (fields.length < 3) continue;
    const source = decodeOctalEscapes(fields[0]);
    const mountpoint = decodeOctalEscapes(fields[1]);
    const fstype = fields[2];
    if (fstype !== 'cifs') continue;
    // Mountpunkt muss genau <mountRoot>/<host>/<share> sein
    if (!mountpoint.startsWith(root + '/')) continue;
    const rest = mountpoint.slice(root.length + 1);
    const slash = rest.indexOf('/');
    if (slash <= 0) continue;                    // kein Host oder leerer Host
    const host = rest.slice(0, slash);
    const share = rest.slice(slash + 1);
    if (!share || share.includes('/')) continue; // nicht genau zwei Segmente
    if (!isValidHost(host) || !isValidShare(share)) continue;
    // Quelle muss genau //<host>/<share> sein
    if (!source.startsWith('//')) continue;
    const srcRest = source.slice(2);
    const srcSlash = srcRest.indexOf('/');
    if (srcSlash <= 0) continue;
    const srcShare = srcRest.slice(srcSlash + 1);
    if (!srcShare || srcShare.includes('/')) continue;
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
export function syncLinks(base, mountRoot, mounted, fsImpl = fs) {
  const ownPrefix = mountRoot.replace(/\/+$/, '') + '/';
  const result = new Map();

  // Erwartete Links: linkname → { key, mountpoint }
  const expected = new Map();
  for (const { host, share, mountpoint } of mounted) {
    const name = `${host}-${share}`;
    if (Buffer.byteLength(name) > 255) continue;
    expected.set(name, { key: host.toLowerCase() + '/' + share.toLowerCase(), mountpoint });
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

function makeSmbError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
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

/**
 * Ordnet das Ergebnis eines Helfer-Aufrufs einem Fehlerobjekt zu.
 * Reihenfolge: mount error(N) > TIMEOUT > ENOENT/sudo > Exit 2/3 > Fallback.
 */
function mapMountError(res, password, share, host) {
  const text = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  const redact = (s) => (password ? s.split(password).join('***') : s);

  // 1. mount error(13) → AUTH_* (vor sudo-Mustern prüfen)
  if (/mount error\(13\)/.test(text)) {
    return password
      ? makeSmbError('AUTH_FAILED', 'Anmeldung fehlgeschlagen.')
      : makeSmbError('AUTH_REQUIRED', 'Anmeldung erforderlich.');
  }
  // 2. mount error(110|111|112|113) → UNREACHABLE
  if (/mount error\(11[0123]\)/.test(text)) {
    return makeSmbError('UNREACHABLE', `Server ${host} ist nicht erreichbar.`);
  }
  // 3. mount error(2|6) → MOUNT_FAILED »nicht gefunden«
  if (/mount error\([26]\)/.test(text)) {
    return makeSmbError('MOUNT_FAILED', `Freigabe ${share} wurde auf ${host} nicht gefunden.`);
  }
  // 4. mount error(95) → MOUNT_FAILED mit SMB1-Hinweis
  if (/mount error\(95\)/.test(text)) {
    return makeSmbError(
      'MOUNT_FAILED',
      `Freigabe ${share} auf ${host}: vermutlich spricht der Server nur SMB1.`
    );
  }
  // 5. Exit 124 oder timedOut → TIMEOUT
  if (res.code === 124 || res.timedOut) {
    return makeSmbError('TIMEOUT', 'Zeitüberschreitung.');
  }
  // 6. ENOENT oder sudo-Verweigerung → NOT_INSTALLED
  if (res.spawnError === 'ENOENT' || SUDO_DENIED_RE.test(res.stderr ?? '')) {
    return makeSmbError(
      'NOT_INSTALLED',
      'CIFS-Helfer nicht eingerichtet – `sudo bin/install-cifs` ausführen.'
    );
  }
  // 7. Exit 2/3 des Helfers → MOUNT_FAILED mit Helfer-Meldung
  if (res.code === 2 || res.code === 3) {
    const raw = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
    return makeSmbError('MOUNT_FAILED', redact(raw) || 'Einhängen fehlgeschlagen.');
  }
  // 8. Sonstige Fehler → MOUNT_FAILED mit bereinigter Meldung
  const msg = redact(
    (res.stderr ?? '').trim() || (res.stdout ?? '').trim() || res.spawnError || 'Einhängen fehlgeschlagen.'
  );
  return makeSmbError('MOUNT_FAILED', msg);
}

/** Prüft, ob unter `mountpoint` ein Nicht-CIFS-Eintrag in /proc/mounts steht. */
function hasForeignMount(text, mountpoint) {
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const fields = line.split(/\s+/);
    if (fields.length < 3) continue;
    const mp = decodeOctalEscapes(fields[1]);
    const fstype = fields[2];
    if (mp === mountpoint && fstype !== 'cifs') return true;
  }
  return false;
}

/**
 * CIFS-Mount-Steuerung mit injizierbaren Abhängigkeiten.
 * `base` = ~/mnt (Symlinks), `mountRoot` = /run/ssm-cifs/mnt/<uid>.
 */
export function createSmb(deps = {}) {
  const runFn = deps.run ?? defaultRun;
  const base = deps.base ?? '';
  const mountRoot = (deps.mountRoot ?? '').replace(/\/+$/, '');
  const readProcMounts = deps.readProcMounts ?? (() => fs.readFileSync('/proc/mounts', 'utf8'));
  const probe = deps.probe ?? defaultProbe;
  const helperPath = deps.helper ?? '/usr/local/sbin/ssm-cifs';

  const queues = new Map();
  const shareCache = new Map();

  function enqueue(key, fn) {
    const prev = queues.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    queues.set(key, next.catch(() => {}));
    return next;
  }

  function list() {
    const text = readProcMounts();
    const mounted = parseCifsMounts(text, mountRoot);
    const links = syncLinks(base, mountRoot, mounted);
    return mounted.map(({ host, share, mountpoint }) => {
      const key = host.toLowerCase() + '/' + share.toLowerCase();
      const linkPath = links.get(key);
      return linkPath ? { host, share, mountpoint, linkPath } : { host, share, mountpoint };
    });
  }

  function findMounted(host, share) {
    const h = host.toLowerCase();
    const s = share.toLowerCase();
    return list().find((m) => m.host.toLowerCase() === h && m.share.toLowerCase() === s);
  }

  function mount({ host, share, user, domain, password } = {}) {
    // Validierung
    if (!isValidHost(host)) return Promise.reject(makeSmbError('INVALID', 'Ungültiger Host.'));
    if (!isValidShare(share)) return Promise.reject(makeSmbError('INVALID', 'Ungültiger Freigabename.'));
    if (user !== undefined && !isValidCredField(user)) {
      return Promise.reject(makeSmbError('INVALID', 'Ungültiger Benutzername.'));
    }
    if (domain !== undefined && !isValidCredField(domain)) {
      return Promise.reject(makeSmbError('INVALID', 'Ungültige Domain.'));
    }
    if (password !== undefined && !isValidPassword(password)) {
      return Promise.reject(makeSmbError('INVALID', 'Ungültiges Passwort.'));
    }
    // Passwort ohne Benutzer ist nicht erlaubt
    if (password !== undefined && !user) {
      return Promise.reject(makeSmbError('INVALID', 'Benutzername fehlt.'));
    }

    return enqueue(`${host}/${share}`.toLowerCase(), async () => {
      // Bereits eingehängt → vorhandenen Eintrag zurückgeben
      const existing = findMounted(host, share);
      if (existing) return existing;

      // Erreichbarkeit prüfen
      if (!(await probe(host))) {
        throw makeSmbError('UNREACHABLE', `Server ${host} ist nicht erreichbar.`);
      }

      // Fremden Dateisystemtyp am Mountpunkt erkennen
      const targetPath = `${mountRoot}/${host}/${share}`;
      const procText = readProcMounts();
      if (hasForeignMount(procText, targetPath)) {
        throw makeSmbError(
          'MOUNT_FAILED',
          `Mountpunkt ${targetPath} ist bereits durch einen anderen Dateisystemtyp belegt.`
        );
      }

      // Helfer aufrufen; Passwort geht ausschließlich über stdin
      const input = `${user ?? ''}\n${domain ?? ''}\n${password ?? ''}\n`;
      const res = await runFn(
        'sudo',
        ['-n', helperPath, 'mount', host, share],
        { input, timeoutMs: 25000, env: { LC_ALL: 'C' } }
      );

      if (res.code === 0) {
        const found = findMounted(host, share);
        if (found) return found;
        throw makeSmbError('MOUNT_FAILED', 'Freigabe erscheint nach dem Einhängen nicht in /proc/mounts.');
      }

      throw mapMountError(res, password, share, host);
    });
  }

  function unmount({ host, share, lazy = false } = {}) {
    if (!isValidHost(host) || !isValidShare(share)) {
      return Promise.reject(makeSmbError('INVALID', 'Ungültiger Host oder Freigabename.'));
    }
    return enqueue(`${host}/${share}`.toLowerCase(), async () => {
      const target = findMounted(host, share);
      if (!target) {
        throw makeSmbError('NOT_MOUNTED', `Freigabe ${share} auf ${host} ist nicht eingehängt.`);
      }

      const args = ['-n', helperPath, 'umount', host, share, ...(lazy ? ['--lazy'] : [])];
      const res = await runFn('sudo', args, { timeoutMs: 15000, env: { LC_ALL: 'C' } });

      if (res.code === 124 || res.timedOut) {
        throw makeSmbError('TIMEOUT', 'Zeitüberschreitung beim Aushängen.');
      }

      const stderr = res.stderr ?? '';
      if (/target is busy|Device or resource busy/i.test(stderr)) {
        throw makeSmbError('BUSY', stderr.trim() || 'Gerät oder Ressource ist beschäftigt.');
      }

      if (res.code !== 0) {
        throw makeSmbError('MOUNT_FAILED', stderr.trim() || 'Aushängen fehlgeschlagen.');
      }

      // Symlink-Abgleich (entfernt den verwaisten Link)
      list();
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
    if (!isValidHost(host)) return Promise.reject(makeSmbError('INVALID', 'Ungültiger Host.'));
    if (user !== undefined && !isValidCredField(user)) {
      return Promise.reject(makeSmbError('INVALID', 'Ungültiger Benutzername.'));
    }
    if (domain !== undefined && !isValidCredField(domain)) {
      return Promise.reject(makeSmbError('INVALID', 'Ungültige Domain.'));
    }
    if (password !== undefined && !isValidPassword(password)) {
      return Promise.reject(makeSmbError('INVALID', 'Ungültiges Passwort.'));
    }
    // Passwort ohne Benutzer ist nicht erlaubt
    if (password !== undefined && !user) {
      return Promise.reject(makeSmbError('INVALID', 'Benutzername fehlt.'));
    }

    return enqueue(`list:${host.toLowerCase()}`, async () => {
      // Erreichbarkeit prüfen
      if (!(await probe(host))) {
        throw makeSmbError('UNREACHABLE', `Server ${host} ist nicht erreichbar.`);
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
      const redact = (s) => (password ? s.split(password).join('***') : s);

      // Spawn-Fehler: smbclient nicht gefunden
      if (res.spawnError === 'ENOENT') {
        throw makeSmbError('NOT_INSTALLED', 'smbclient nicht gefunden – Paket smbclient installieren.');
      }

      // Zeitüberschreitung
      if (res.timedOut) {
        throw makeSmbError('TIMEOUT', 'Zeitüberschreitung.');
      }

      // Erfolg: Freigaben parsen und cachen (je Host kleingeschrieben)
      if (res.code === 0) {
        const shares = parseSmbclientList(res.stdout ?? '');
        shareCache.set(host.toLowerCase(), shares);
        return shares;
      }

      // Fehlertexte aus stdout + stderr auswerten (smbclient schreibt auf stdout)
      const text = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;

      if (/NT_STATUS_LOGON_FAILURE|NT_STATUS_ACCESS_DENIED|NT_STATUS_ACCOUNT_DISABLED/.test(text)) {
        throw hasPassword
          ? makeSmbError('AUTH_FAILED', 'Anmeldung fehlgeschlagen.')
          : makeSmbError('AUTH_REQUIRED', 'Anmeldung erforderlich.');
      }

      if (/NT_STATUS_HOST_UNREACHABLE|NT_STATUS_CONNECTION_REFUSED|NT_STATUS_IO_TIMEOUT|Connection to .* failed/.test(text)) {
        throw makeSmbError('UNREACHABLE', `Server ${host} ist nicht erreichbar.`);
      }

      // Sonstiger nicht-null Exit-Code
      throw makeSmbError('MOUNT_FAILED', redact(text.trim() || 'Auflisten fehlgeschlagen.'));
    });
  }

  function cachedShares(host) {
    return [...(shareCache.get(String(host).toLowerCase()) ?? [])];
  }

  function isLoaded(host) {
    return shareCache.has(String(host).toLowerCase());
  }

  return { list, mount, unmount, listShares, cachedShares, isLoaded };
}

/** Rein: Ansicht je Server aus gemerkten und eingehängten Freigaben. */
export function buildSmbView(servers, mounted, cached, isLoaded = (host) => cached(host).length > 0, hasPassword = () => false) {
  return {
    servers: servers.map(({ host, user, domain, favorites }) => {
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
      return { host, user, domain, favorites: [...(favorites ?? [])], loaded: Boolean(isLoaded(host)), shares, hasPassword: Boolean(hasPassword(host)) };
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
      mountedCount,
      favorites: [...(server.favorites ?? [])]
    };
  });
}
