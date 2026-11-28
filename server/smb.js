import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import { run as defaultRun } from './run.js';

// SMB-Freigaben über gvfs (`gio`): Namensprüfung und Pfad-Helfer.
// Host-, Freigaben- und Zugangsdatennamen gelangen in eine Mount-URL und in
// stdin-Zeilen von gio – deshalb werden sie streng geprüft.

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

/** Benutzer oder Domain: höchstens 64 Byte, keine Steuerzeichen, kein `/ \ ; @ % , =`, keine führenden/endenden Leerzeichen; leer erlaubt. */
export function isValidCredField(value) {
  if (typeof value !== 'string') return false;
  if (Buffer.byteLength(value) > 64) return false;
  if (value !== value.trim()) return false;
  return !CONTROL.test(value) && !/[/\\;@%,=]/.test(value);
}

/** Passwort: 1–254 Byte (gio liest die Zeile mit 256-Byte-Puffer), keine Steuerzeichen (insbesondere kein Zeilenumbruch, da stdin zeilenweise gelesen wird). */
export function isValidPassword(value) {
  if (typeof value !== 'string') return false;
  if (Buffer.byteLength(value) < 1 || Buffer.byteLength(value) > 254) return false;
  return !CONTROL.test(value);
}

/** Baut `smb://[benutzer@]host[/freigabe]`; Benutzer und Freigabe werden URL-kodiert. */
export function buildMountUrl({ host, share, user }) {
  const auth = user ? `${encodeURIComponent(user)}@` : '';
  const path = share === undefined ? '' : `/${encodeURIComponent(share)}`;
  return `smb://${auth}${host}${path}`;
}

/**
 * Liest Einträge des gvfs-Ordners (`smb-share:server=…,share=…[,user=…]`).
 * Weitere Schlüssel werden ignoriert; ungültige Prozent-Kodierung verwirft den Eintrag.
 */
export function parseGvfsNames(names) {
  const prefix = 'smb-share:';
  const result = [];
  for (const entry of names) {
    if (typeof entry !== 'string' || !entry.startsWith(prefix)) continue;
    const fields = {};
    for (const part of entry.slice(prefix.length).split(',')) {
      const i = part.indexOf('=');
      if (i > 0) fields[part.slice(0, i)] = part.slice(i + 1);
    }
    if (fields.server === undefined || fields.share === undefined) continue;
    try {
      const host = decodeURIComponent(fields.server);
      const share = decodeURIComponent(fields.share);
      if (host === '' || share === '') continue;
      result.push({ host, share, entry });
    } catch {
      // ungültige Prozent-Kodierung: Eintrag verwerfen
    }
  }
  return result;
}

/** Laufzeitordner von gvfs: `$XDG_RUNTIME_DIR/gvfs`, ersatzweise `/run/user/<uid>/gvfs`. */
export function gvfsDirFromEnv(env = process.env, uid = process.getuid?.()) {
  const base = env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
  return `${base}/gvfs`;
}

const PROMPT_RE = /(Domain \[|Password:|User \[)/;
const MAX_SHARES = 500;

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

/** Steuerung der SMB-Freigaben über `gio` mit injizierbaren Abhängigkeiten. */
export function createSmb(deps = {}) {
  const runFn = deps.run ?? defaultRun;
  const gvfsDir = deps.gvfsDir ?? gvfsDirFromEnv();
  const readGvfsDir = deps.readGvfsDir ?? (() => fs.readdirSync(gvfsDir));
  const probe = deps.probe ?? defaultProbe;

  const queues = new Map();
  const shareCache = new Map();

  function enqueue(key, fn) {
    const prev = queues.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    queues.set(key, next.catch(() => {}));
    return next;
  }

  function list() {
    let names;
    try {
      names = readGvfsDir();
    } catch {
      return [];
    }
    if (!Array.isArray(names)) return [];
    return parseGvfsNames(names)
      .filter((e) => isValidHost(e.host) && isValidShare(e.share))
      .map((e) => ({ host: e.host, share: e.share, mountpoint: path.join(gvfsDir, e.entry) }));
  }

  function findMounted(host, share) {
    const h = host.toLowerCase();
    const s = share.toLowerCase();
    return list().find((m) => m.host.toLowerCase() === h && m.share.toLowerCase() === s);
  }

  function checkCreds({ user, domain, password }) {
    if (user !== undefined && !isValidCredField(user)) return 'Ungültiger Benutzername.';
    if (domain !== undefined && !isValidCredField(domain)) return 'Ungültige Domain.';
    if (password !== undefined && !isValidPassword(password)) return 'Ungültiges Passwort.';
    return null;
  }

  function stdinFor({ user, domain, password }) {
    if (password === undefined) return '';
    return `${user ? '' : '\n'}${domain ?? ''}\n${password}\n`;
  }

  function failure(res, password, fallback) {
    if (res.timedOut) return makeSmbError('TIMEOUT', 'Zeitüberschreitung.');
    if (res.spawnError === 'ENOENT') return makeSmbError('MOUNT_FAILED', 'gio nicht gefunden');
    const text = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
    if (PROMPT_RE.test(text)) {
      return password !== undefined
        ? makeSmbError('AUTH_FAILED', 'Anmeldung fehlgeschlagen.')
        : makeSmbError('AUTH_REQUIRED', 'Anmeldung erforderlich.');
    }
    let msg = (res.stderr ?? '').trim() || (res.stdout ?? '').trim() || res.spawnError || fallback;
    if (password) msg = msg.split(password).join('***');
    return makeSmbError('MOUNT_FAILED', msg);
  }

  function mount({ host, share, user, domain, password } = {}) {
    const bad = !isValidHost(host)
      ? 'Ungültiger Host.'
      : !isValidShare(share)
        ? 'Ungültiger Freigabename.'
        : checkCreds({ user, domain, password });
    if (bad) return Promise.reject(makeSmbError('INVALID', bad));
    return enqueue(`${host}/${share}`.toLowerCase(), async () => {
      const existing = findMounted(host, share);
      if (existing) return existing;
      if (!(await probe(host))) {
        throw makeSmbError('UNREACHABLE', `Server ${host} ist nicht erreichbar.`);
      }
      const res = await runFn('gio', ['mount', buildMountUrl({ host, share, user })], {
        timeoutMs: 20000,
        input: stdinFor({ user, domain, password })
      });
      const found = findMounted(host, share);
      if (res.code === 0 || found) {
        if (found) return found;
        throw makeSmbError('MOUNT_FAILED', 'Freigabe erscheint nach dem Einhängen nicht im gvfs-Ordner.');
      }
      throw failure(res, password, 'Einhängen fehlgeschlagen.');
    });
  }

  function unmount({ host, share } = {}) {
    if (!isValidHost(host) || !isValidShare(share)) {
      return Promise.reject(makeSmbError('INVALID', 'Ungültiger Host oder Freigabename.'));
    }
    return enqueue(`${host}/${share}`.toLowerCase(), async () => {
      const target = findMounted(host, share);
      if (!target) {
        throw makeSmbError('NOT_MOUNTED', `Freigabe ${share} auf ${host} ist nicht eingehängt.`);
      }
      const res = await runFn('gio', ['mount', '-u', target.mountpoint], { timeoutMs: 10000 });
      if (res.timedOut) throw makeSmbError('TIMEOUT', 'Zeitüberschreitung beim Aushängen.');
      if (findMounted(host, share)) {
        const msg = (res.stderr ?? '').trim() || (res.stdout ?? '').trim() || res.spawnError || 'Aushängen fehlgeschlagen.';
        throw makeSmbError('MOUNT_FAILED', res.spawnError === 'ENOENT' ? 'gio nicht gefunden' : msg);
      }
    });
  }

  function listShares({ host, user, domain, password } = {}) {
    const bad = !isValidHost(host) ? 'Ungültiger Host.' : checkCreds({ user, domain, password });
    if (bad) return Promise.reject(makeSmbError('INVALID', bad));
    return enqueue(`list:${host}`.toLowerCase(), async () => {
      if (!(await probe(host))) {
        throw makeSmbError('UNREACHABLE', `Server ${host} ist nicht erreichbar.`);
      }
      const creds = { user, domain, password };
      const gioList = () => runFn('gio', ['list', buildMountUrl({ host, user })], { timeoutMs: 10000 });
      let res = null;
      if (password === undefined) {
        res = await gioList();
        if (res.code === 0) return remember(host, res);
        if (res.timedOut || res.spawnError === 'ENOENT') throw failure(res, password, 'Freigaben konnten nicht gelesen werden.');
      }
      // gio list fragt nie nach Zugangsdaten; der Login läuft über den Server-Mount.
      const login = await runFn('gio', ['mount', buildMountUrl({ host, user })], {
        timeoutMs: 20000,
        input: stdinFor(creds)
      });
      // gio druckt die Prompts immer, auch bei Erfolg: AUTH_* erst bei Exit ≠ 0 und Marker.
      const loginText = `${login.stdout ?? ''}\n${login.stderr ?? ''}`;
      if (login.timedOut || login.spawnError === 'ENOENT' || (login.code !== 0 && PROMPT_RE.test(loginText))) {
        throw failure(login, password, 'Anmeldung fehlgeschlagen.');
      }
      res = await gioList();
      if (res.code !== 0) throw failure(res, password, 'Freigaben konnten nicht gelesen werden.');
      return remember(host, res);
    });
  }

  function remember(host, res) {
      const names = [...new Set(
        res.stdout
          .split('\n')
          .map((l) => l.trim())
          .filter((n) => n && !n.endsWith('$') && isValidShare(n))
      )]
        .sort((a, b) => a.localeCompare(b, 'de'))
        .slice(0, MAX_SHARES);
      shareCache.set(host.toLowerCase(), names);
      return [...names];
  }

  function cachedShares(host) {
    return [...(shareCache.get(String(host).toLowerCase()) ?? [])];
  }

  // Eine geladene Liste zählt auch dann, wenn der Server sie leer lieferte.
  function isLoaded(host) {
    return shareCache.has(String(host).toLowerCase());
  }

  return { list, mount, unmount, listShares, cachedShares, isLoaded };
}

/** Rein: Ansicht je Server aus gemerkten und eingehängten Freigaben. */
export function buildSmbView(servers, mounted, cached, isLoaded = (host) => cached(host).length > 0) {
  return {
    servers: servers.map(({ host, user, domain, favorites }) => {
      const h = host.toLowerCase();
      const byKey = new Map();
      for (const name of cached(host)) byKey.set(name.toLowerCase(), { name, mounted: false });
      for (const m of mounted) {
        if (m.host.toLowerCase() !== h) continue;
        const key = m.share.toLowerCase();
        const entry = byKey.get(key) ?? { name: m.share };
        byKey.set(key, { name: entry.name, mounted: true, mountpoint: m.mountpoint });
      }
      const shares = [...byKey.values()].sort(
        (a, b) => Number(b.mounted) - Number(a.mounted) || a.name.localeCompare(b.name, 'de')
      );
      return { host, user, domain, favorites: [...(favorites ?? [])], loaded: Boolean(isLoaded(host)), shares };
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
