import fs from 'node:fs';
import path from 'node:path';
import { resolveOpenPath } from './mounts.js';
import { MODES as OPEN_MODES } from './workspace.js';
import { ALIAS_RE, findHost, validateNewHost } from './sshconfig.js';
import { resolveStoredPassword, resolveSmbCreds } from './credentials.js';
import {
  normalizeRemotePath,
  seedFromHints,
  pruneState,
  createGroup,
  renameGroup,
  deleteGroup,
  applyLayout,
  setHostGroup,
  setFavorite,
  setSettings,
  setGroupCollapsed,
  buildView,
  addSmbServer,
  updateSmbServer,
  removeSmbServer,
  setPinned,
  setPinnedOrder,
  setPersistent,
  recordRecent,
  removeRecent,
  clearRecent,
  normalizeEntry,
  migrateSmbGroups,
  smbKey,
  passwordKey,
  setPasswordFlag,
  hasPasswordFlag
} from './state.js';
import { buildSmbView, buildSmbHosts, isValidPassword, isValidCredField } from './smb.js';

const PERSISTENT_PASSWORD_HINT =
  'Falls für diesen Eintrag ein Passwort nötig ist, über »Passwort…« im Schlüsselbund speichern – sonst klappt das Einhängen bei der Anmeldung nicht.';
const AUTH_MAX_BYTES = 4 * 1024;
const JSON_MAX_BYTES = 64 * 1024;

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png'
};

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

function readBodyText(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        done = true;
        const err = new Error('Anfrage zu groß.');
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

const STATUS_BY_CODE = {
  INVALID: 400,
  INVALID_ALIAS: 400,
  UNKNOWN_SERVER: 404,
  AUTH_REQUIRED: 401,
  AUTH_FAILED: 401,
  NOT_MOUNTED: 409,
  BUSY: 409,
  NOT_INSTALLED: 503,
  NO_KEYRING: 503,
  KEYRING_FAILED: 502,
  TIMEOUT: 504
};

function mapMountErrorStatus(code) {
  return STATUS_BY_CODE[code] ?? 502;
}

function mapBrowseErrorStatus(code) {
  if (code === 'INVALID_PATH') return 400;
  if (code === 'NOT_FOUND') return 404;
  if (code === 'TIMEOUT') return 504;
  return 502;
}

function mapConfigErrorStatus(code) {
  if (code === 'CONFIG_INVALID') return 400;
  return 409;
}

const STATE_ERROR_CODES = new Set(['INVALID', 'DUPLICATE', 'UNKNOWN_GROUP', 'LAYOUT_STALE', 'UNKNOWN_SERVER', 'PINNED_STALE']);

function mapStateErrorStatus(code) {
  if (code === 'UNKNOWN_GROUP' || code === 'UNKNOWN_SERVER') return 404;
  if (code === 'LAYOUT_STALE' || code === 'PINNED_STALE') return 409;
  return 400;
}

// Nur bekannte Zustandsfehler sind 4xx; alles andere (auch Dateisystemfehler mit code) ist 500.
function sendStateError(res, err) {
  const status = STATE_ERROR_CODES.has(err.code) ? mapStateErrorStatus(err.code) : 500;
  sendJson(res, status, { error: err.message, code: err.code });
}

function mapSmbErrorStatus(code) {
  return STATUS_BY_CODE[code] ?? 502;
}

/**
 * Erstellt den HTTP-Request-Handler für API-Routen und statische UI-Dateien.
 */
export function createApp(deps) {
  const {
    guard,
    mounts,
    launcher,
    workspace,
    remote,
    smb,
    secrets,
    loadHosts,
    addHost,
    stateStore,
    now = () => new Date(),
    listKeys,
    exists,
    uiDir,
    onClientConnected,
    onClientDisconnected,
    automountService = { sync: async () => ({}) }
  } = deps;

  function requireComplete(res) {
    const data = loadHosts();
    if (!data.complete) {
      sendJson(res, 409, {
        error: 'SSH-Konfiguration konnte nicht vollständig gelesen werden.',
        code: 'CONFIG_INCOMPLETE'
      });
      return null;
    }
    return data;
  }

  // `extra` darf async sein und läuft nach dem Speichern; sein Ergebnis wird in die Antwort gemischt.
  async function mutateState(res, fn, extra) {
    const data = requireComplete(res);
    if (!data) return;
    try {
      const next = fn(stateStore.load(), data);
      if (next === null) return;
      stateStore.save(next);
      sendJson(res, 200, { ok: true, ...(extra ? await extra(next) : {}) });
    } catch (err) {
      sendStateError(res, err);
    }
  }

  // Einstellungen und Klappzustand hängen nicht von der SSH-Konfiguration ab.
  async function mutateStateLocal(res, fn, extra) {
    try {
      const next = fn(stateStore.load());
      stateStore.save(next);
      sendJson(res, 200, { ok: true, ...(extra ? await extra(next) : {}) });
    } catch (err) {
      sendStateError(res, err);
    }
  }

  // Verlauf nach erfolgreichem Einhängen; ein Speicherfehler darf das Einhängen nicht scheitern lassen.
  function rememberRecent(entry) {
    try {
      stateStore.save(recordRecent(stateStore.load(), entry, now().toISOString()));
    } catch {
      // Eingehängt ist eingehängt; der Verlauf ist nur Komfort.
    }
  }

  function isMountedNow(entry) {
    try {
      if (entry.kind === 'ssh') return mounts.list().some((m) => m.alias.toLowerCase() === entry.alias.toLowerCase());
      return smb.list().some((m) => m.host.toLowerCase() === entry.host.toLowerCase() && m.share.toLowerCase() === entry.share.toLowerCase());
    } catch {
      return false;
    }
  }

  function flagKeyOf(entry) {
    return entry.kind === 'ssh' ? passwordKey('ssh', entry.alias) : passwordKey('smb', entry.host);
  }

  function sendSmbError(res, err) {
    sendJson(res, mapSmbErrorStatus(err.code), { error: err.message, code: err.code });
  }

  function passwordTypeOk(res, body) {
    if (body.password === undefined || typeof body.password === 'string') return true;
    sendJson(res, 400, { error: 'Ungültiges Passwort.', code: 'INVALID' });
    return false;
  }

  // Gespeicherten SMB-Server suchen; sonst 404 senden und null liefern.
  function requireSmbServer(res, host) {
    const lower = typeof host === 'string' ? host.toLowerCase() : null;
    const server = lower === null ? undefined : (stateStore.load().smb ?? []).find((s) => s.host.toLowerCase() === lower);
    if (!server) {
      sendJson(res, 404, { error: 'Unbekannter SMB-Server.', code: 'UNKNOWN_SERVER' });
      return null;
    }
    return server;
  }

  // AUTH-Fehler nach Quelle zuordnen (SMB- und SSH-Routen).
  function sendAuthError(res, err, source) {
    if ((err.code === 'AUTH_FAILED' || err.code === 'AUTH_REQUIRED') && source === 'keyring') {
      sendJson(res, 401, { error: 'Gespeichertes Passwort wurde abgelehnt.', code: 'AUTH_FAILED' });
    } else if ((err.code === 'AUTH_FAILED' || err.code === 'AUTH_REQUIRED') && source === 'none') {
      sendJson(res, 401, { error: err.message, code: 'AUTH_REQUIRED' });
    } else {
      sendJson(res, STATUS_BY_CODE[err.code] ?? 502, { error: err.message, code: err.code });
    }
  }

  /**
   * Speichert ein Passwort im Schlüsselbund und setzt das Merkzeichen.
   * Gibt eine Hinweis-Meldung zurück, wenn das Speichern scheitert.
   */
  async function rememberPassword(kind, key, password) {
    try {
      await secrets.set({ kind, host: key, password });
      stateStore.save(setPasswordFlag(stateStore.load(), passwordKey(kind, key), true));
    } catch (err) {
      return `Passwort konnte nicht gespeichert werden: ${err.message}`;
    }
  }

  /**
   * Entfernt ein Passwort aus dem Schlüsselbund und löscht das Merkzeichen.
   * Merkzeichen wird immer entfernt; Schlüsselbund-Fehler werden durchgereicht.
   */
  async function forgetPassword(kind, key) {
    try {
      stateStore.save(setPasswordFlag(stateStore.load(), passwordKey(kind, key), false));
    } catch {
      // Zustand nicht beschreibbar
    }
    await secrets.remove({ kind, host: key });
  }

  // Nach erfolgreichem SMB-Mount oder -Auflisten: Benutzer/Domain merken und Passwort speichern.
  // memorize steuert beides: ohne Anmeldung (bereits eingehängt) wird weder gemerkt noch gespeichert.
  async function afterSmbSuccess(body, server, creds, { memorize = true } = {}) {
    if (!memorize) return;
    let note;
    if (body.user !== undefined || body.domain !== undefined) {
      try {
        stateStore.save(updateSmbServer(stateStore.load(), server.host, {
          user: creds.user,
          domain: creds.domain
        }));
      } catch (err) {
        if (err?.code !== 'UNKNOWN_SERVER') note = 'Zugangsdaten konnten nicht gespeichert werden.';
      }
    }
    if (creds.source === 'body' && body.save === true) {
      const pwNote = await rememberPassword('smb', server.host, creds.password);
      if (pwNote) note = note ?? pwNote;
    }
    return note;
  }

  const routes = new Map([
    ['GET /api/hosts', async (_req, res) => {
      const { hosts, groupHints, complete } = loadHosts();
      const loaded = stateStore.load();
      const before = JSON.stringify(loaded);
      // Die Migration der SMB-Gruppen läuft immer, Seeding und Pruning nur bei vollständiger SSH-Konfiguration.
      let state = migrateSmbGroups(loaded);
      if (complete) {
        const aliases = hosts.map((h) => h.alias);
        state = seedFromHints(state, groupHints, aliases);
        state = pruneState(state, aliases);
      }
      if (JSON.stringify(state) !== before) {
        // Ein nicht beschreibbarer Zustandsordner darf die Liste nicht blockieren; alles wird pro Request neu berechnet.
        try {
          stateStore.save(state);
        } catch {
          // Ansicht stimmt auch ohne erfolgreichen Save.
        }
      }
      let smbMounted = [];
      try {
        smbMounted = smb.list();
      } catch {
        smbMounted = [];
      }
      const view = buildView(hosts, state, mounts.list(), buildSmbHosts(state.smb ?? [], smbMounted));
      sendJson(res, 200, { ...view, pinned: state.pinned, recent: state.recent, persistent: state.persistent ?? [], complete, codeOpened: workspace.hasOpened() });
    }],

    ['GET /api/keys', async (_req, res) => {
      sendJson(res, 200, listKeys());
    }],

    ['GET /api/events', async (req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });
      res.write(': connected\n\n');
      onClientConnected();
      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        onClientDisconnected();
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
    }],

    ['POST /api/mount', async (_req, res, body) => {
      const { hosts } = loadHosts();
      const host = findHost(hosts, body.alias);
      if (!host) {
        sendJson(res, 404, { error: 'Unbekannter Host.' });
        return;
      }
      if (!passwordTypeOk(res, body)) return;
      if (body.password !== undefined && !isValidPassword(body.password)) {
        sendJson(res, 400, { error: 'Ungültiges Passwort.', code: 'INVALID' });
        return;
      }

      // Passwort auflösen: Body, Schlüsselbund oder keins
      let resolved;
      try {
        resolved = await resolveStoredPassword('ssh', host.alias, body, stateStore.load(), secrets);
      } catch {
        sendJson(res, 401, { error: 'Schlüsselbund nicht erreichbar.', code: 'AUTH_REQUIRED' });
        return;
      }
      const { password, source } = resolved;

      // Bereits eingehängt? Dann kein Speichern nach Erfolg.
      const wasMounted = mounts.list().some(
        (m) => m.alias.toLowerCase() === host.alias.toLowerCase()
      );

      try {
        const mount = await mounts.mount(host.alias, password !== undefined ? { password } : undefined);
        let note;
        if (!wasMounted && source === 'body' && body.save === true) {
          note = await rememberPassword('ssh', host.alias, password);
        }
        rememberRecent({ kind: 'ssh', alias: host.alias });
        sendJson(res, 200, { ok: true, mount, ...(note ? { note } : {}) });
      } catch (err) {
        sendAuthError(res, err, source);
      }
    }],

    ['POST /api/unmount', async (_req, res, body) => {
      const { hosts } = loadHosts();
      const host = findHost(hosts, body.alias);
      if (!host) {
        sendJson(res, 404, { error: 'Unbekannter Host.' });
        return;
      }
      try {
        await mounts.unmount(host.alias, { lazy: Boolean(body.lazy) });
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendJson(res, mapMountErrorStatus(err.code), { error: err.message, code: err.code });
      }
    }],

    ['POST /api/hosts', async (_req, res, body) => {
      const data = requireComplete(res);
      if (!data) return;

      const aliases = data.hosts.map((h) => h.alias);
      if (typeof body.alias === 'string' && aliases.some((a) => a.toLowerCase() === body.alias.toLowerCase())) {
        sendJson(res, 409, { error: 'Alias existiert bereits.', code: 'CONFIG_DUPLICATE' });
        return;
      }

      const validated = validateNewHost(body, aliases);
      if (!validated.ok) {
        sendJson(res, 400, { error: validated.error });
        return;
      }

      let state = stateStore.load();
      const group = body.group ?? '';
      if (group !== '' && !state.groups.includes(group)) {
        sendJson(res, 400, { error: 'Unbekannte Gruppe.' });
        return;
      }

      let result;
      try {
        result = await addHost(validated.value);
      } catch (err) {
        sendJson(res, mapConfigErrorStatus(err.code), { error: err.message, code: err.code });
        return;
      }

      try {
        if (group !== '') {
          state = setHostGroup(state, validated.value.alias, group);
          stateStore.save(state);
        }
      } catch {
        sendJson(res, 500, {
          error: 'Host angelegt, Gruppe konnte nicht gespeichert werden',
          code: 'STATE_FAILED'
        });
        return;
      }

      sendJson(res, 200, { ok: true, backupPath: result?.backupPath ?? null });
    }],

    ['POST /api/groups', async (_req, res, body) => {
      mutateState(res, (s) => createGroup(s, body.name));
    }],

    ['POST /api/groups/rename', async (_req, res, body) => {
      mutateState(res, (s) => renameGroup(s, body.name, body.newName));
    }],

    ['POST /api/groups/delete', async (_req, res, body) => {
      mutateState(res, (s) => deleteGroup(s, body.name));
    }],

    ['POST /api/layout', async (_req, res, body) => {
      mutateState(res, (s, data) =>
        applyLayout(s, body.groups, [
          ...data.hosts.map((h) => h.alias),
          ...(s.smb ?? []).map((server) => smbKey(server.host))
        ]));
    }],

    ['POST /api/groups/collapse', async (_req, res, body) => {
      mutateStateLocal(res, (s) => setGroupCollapsed(s, body.name, body.collapsed));
    }],

    ['POST /api/settings', async (_req, res, body) => {
      mutateStateLocal(res, (s) => setSettings(s, body), (next) => ({ settings: next.settings }));
    }],

    ['POST /api/favorites', async (_req, res, body) => {
      mutateState(res, (s, data) => {
        const host = findHost(data.hosts, body.alias);
        if (!host) {
          sendJson(res, 404, { error: 'Unbekannter Host.' });
          return null;
        }
        return setFavorite(s, host.alias, body.path, body.favorite);
      });
    }],

    ['POST /api/browse', async (_req, res, body) => {
      const { hosts } = loadHosts();
      const host = findHost(hosts, body.alias);
      if (!host) {
        sendJson(res, 404, { error: 'Unbekannter Host.' });
        return;
      }
      if (!ALIAS_RE.test(host.alias)) {
        sendJson(res, 400, { error: 'Ungültiger Alias.', code: 'INVALID_ALIAS' });
        return;
      }
      try {
        const result = await remote.listDirs(host.alias, body.path === undefined ? '' : body.path);
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, mapBrowseErrorStatus(err.code), { error: err.message, code: err.code });
      }
    }],

    ['GET /api/smb', async (_req, res) => {
      try {
        const state = stateStore.load();
        sendJson(res, 200, buildSmbView(
          state.smb ?? [],
          smb.list(),
          (h) => smb.cachedShares(h),
          (h) => smb.isLoaded(h),
          (h) => hasPasswordFlag(state, passwordKey('smb', h))
        ));
      } catch (err) {
        sendJson(res, 200, { servers: [], error: err?.message || 'SMB-Status nicht lesbar.' });
      }
    }],

    ['POST /api/smb/servers', async (_req, res, body) => {
      mutateStateLocal(res, (s) => addSmbServer(s, { host: body.host, user: body.user, domain: body.domain }));
    }],

    ['POST /api/pinned', async (_req, res, body) => {
      const entry = normalizeEntry(body.entry);
      if (!entry || typeof body.pinned !== 'boolean') {
        sendJson(res, 400, { error: 'Ungültiger Favorit.', code: 'INVALID' });
        return;
      }
      if (entry.kind === 'smb') {
        const server = requireSmbServer(res, entry.host);
        if (!server) return;
        mutateStateLocal(res, (s) => setPinned(s, { ...entry, host: server.host }, body.pinned));
        return;
      }
      mutateState(res, (s, data) => {
        const host = findHost(data.hosts, entry.alias);
        if (!host) {
          sendJson(res, 404, { error: 'Unbekannter Host.' });
          return null;
        }
        return setPinned(s, { kind: 'ssh', alias: host.alias }, body.pinned);
      });
    }],

    ['POST /api/persistent', async (_req, res, body) => {
      const entry = normalizeEntry(body.entry);
      if (!entry || typeof body.persistent !== 'boolean') {
        sendJson(res, 400, { error: 'Ungültiger Eintrag.', code: 'INVALID' });
        return;
      }
      // Passwort-Hinweis (nur beim Aktivieren, eingehängt und ohne Merkzeichen) plus Hinweis des Dienstes.
      const finish = (resolved) => async (next) => {
        const notes = [];
        if (body.persistent && isMountedNow(resolved) && !hasPasswordFlag(next, flagKeyOf(resolved))) {
          notes.push(PERSISTENT_PASSWORD_HINT);
        }
        const sync = await automountService.sync((next.persistent ?? []).length);
        if (sync?.note) notes.push(sync.note);
        return notes.length ? { note: notes.join(' ') } : {};
      };
      if (entry.kind === 'smb') {
        const server = requireSmbServer(res, entry.host);
        if (!server) return;
        const resolved = { ...entry, host: server.host };
        await mutateStateLocal(res, (s) => setPersistent(s, resolved, body.persistent), finish(resolved));
        return;
      }
      let resolved = null;
      await mutateState(res, (s, data) => {
        const host = findHost(data.hosts, entry.alias);
        if (!host) {
          sendJson(res, 404, { error: 'Unbekannter Host.' });
          return null;
        }
        resolved = { kind: 'ssh', alias: host.alias };
        return setPersistent(s, resolved, body.persistent);
      }, (next) => finish(resolved)(next));
    }],

    ['POST /api/pinned/order', async (_req, res, body) => {
      mutateStateLocal(res, (s) => setPinnedOrder(s, body.entries));
    }],

    ['POST /api/recent/delete', async (_req, res, body) => {
      mutateStateLocal(res, (s) => (body.all === true ? clearRecent(s) : removeRecent(s, body.entry)));
    }],

    ['POST /api/smb/servers/delete', async (_req, res, body) => {
      // Schlüsselbund-Eintrag entfernen (Fehler ignoriert)
      try { await secrets.remove({ kind: 'smb', host: body.host }); } catch {}
      mutateStateLocal(res, (s) => removeSmbServer(s, body.host));
    }],

    ['POST /api/smb/password', async (_req, res, body) => {
      const server = requireSmbServer(res, body.host);
      if (!server) return;
      if (!isValidPassword(body.password)) {
        sendJson(res, 400, { error: 'Ungültiges Passwort.', code: 'INVALID' });
        return;
      }
      if (body.user !== undefined && !isValidCredField(body.user)) {
        sendJson(res, 400, { error: 'Ungültiger Benutzername.', code: 'INVALID' });
        return;
      }
      if (body.domain !== undefined && !isValidCredField(body.domain)) {
        sendJson(res, 400, { error: 'Ungültige Domain.', code: 'INVALID' });
        return;
      }
      // Passwort ohne Benutzer nicht erlaubt
      const effectiveUser = body.user !== undefined ? body.user : server.user;
      if (!effectiveUser) {
        sendJson(res, 400, { error: 'Benutzername fehlt.', code: 'INVALID' });
        return;
      }
      try {
        await secrets.set({ kind: 'smb', host: server.host, password: body.password });
      } catch (err) {
        sendSmbError(res, err);
        return;
      }
      try {
        let st = stateStore.load();
        st = setPasswordFlag(st, passwordKey('smb', server.host), true);
        if (body.user !== undefined || body.domain !== undefined) {
          st = updateSmbServer(st, server.host, {
            user: body.user ?? server.user,
            domain: body.domain ?? server.domain
          });
        }
        stateStore.save(st);
      } catch {
        // Passwort ist im Schlüsselbund, Zustand konnte nicht aktualisiert werden
      }
      sendJson(res, 200, { ok: true });
    }],

    ['POST /api/smb/password/delete', async (_req, res, body) => {
      const server = requireSmbServer(res, body.host);
      if (!server) return;
      try {
        await forgetPassword('smb', server.host);
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendSmbError(res, err);
      }
    }],

    ['POST /api/hosts/password', async (_req, res, body) => {
      const { hosts } = loadHosts();
      const host = findHost(hosts, body.alias);
      if (!host) {
        sendJson(res, 404, { error: 'Unbekannter Host.' });
        return;
      }
      if (!isValidPassword(body.password)) {
        sendJson(res, 400, { error: 'Ungültiges Passwort.', code: 'INVALID' });
        return;
      }
      try {
        await secrets.set({ kind: 'ssh', host: host.alias, password: body.password });
      } catch (err) {
        sendJson(res, mapMountErrorStatus(err.code), { error: err.message, code: err.code });
        return;
      }
      try {
        stateStore.save(setPasswordFlag(stateStore.load(), passwordKey('ssh', host.alias), true));
      } catch {
        // Passwort ist im Schlüsselbund, Merkzeichen konnte nicht gespeichert werden
      }
      sendJson(res, 200, { ok: true });
    }],

    ['POST /api/hosts/password/delete', async (_req, res, body) => {
      const { hosts } = loadHosts();
      const host = findHost(hosts, body.alias);
      if (!host) {
        sendJson(res, 404, { error: 'Unbekannter Host.' });
        return;
      }
      try {
        await forgetPassword('ssh', host.alias);
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendJson(res, mapMountErrorStatus(err.code), { error: err.message, code: err.code });
      }
    }],

    ['POST /api/smb/shares', async (_req, res, body) => {
      const server = requireSmbServer(res, body.host);
      if (!server) return;
      if (!passwordTypeOk(res, body)) return;

      const state = stateStore.load();
      let creds;
      try {
        creds = await resolveSmbCreds(server, body, state, secrets);
      } catch (err) {
        sendJson(res, 401, { error: err.message, code: 'AUTH_REQUIRED' });
        return;
      }

      let shares;
      try {
        shares = await smb.listShares({
          host: server.host,
          user: creds.user,
          domain: creds.domain,
          password: creds.password
        });
      } catch (err) {
        sendAuthError(res, err, creds.source);
        return;
      }

      const note = await afterSmbSuccess(body, server, creds);
      sendJson(res, 200, { ok: true, shares, ...(note ? { note } : {}) });
    }],

    ['POST /api/smb/mount', async (_req, res, body) => {
      const server = requireSmbServer(res, body.host);
      if (!server) return;
      if (!passwordTypeOk(res, body)) return;

      const state = stateStore.load();
      let creds;
      try {
        creds = await resolveSmbCreds(server, body, state, secrets);
      } catch (err) {
        sendJson(res, 401, { error: err.message, code: 'AUTH_REQUIRED' });
        return;
      }

      const wasMounted = smb.list().some(
        (m) => m.host.toLowerCase() === server.host.toLowerCase() &&
          typeof body.share === 'string' && m.share.toLowerCase() === body.share.toLowerCase()
      );

      let mount;
      try {
        mount = await smb.mount({
          host: server.host,
          share: body.share,
          user: creds.user,
          domain: creds.domain,
          password: creds.password
        });
      } catch (err) {
        sendAuthError(res, err, creds.source);
        return;
      }

      const note = await afterSmbSuccess(body, server, creds, { memorize: !wasMounted });
      rememberRecent({ kind: 'smb', host: server.host, share: body.share });
      sendJson(res, 200, { ok: true, mount, ...(note ? { note } : {}) });
    }],

    ['POST /api/smb/unmount', async (_req, res, body) => {
      try {
        await smb.unmount({ host: body.host, share: body.share, lazy: Boolean(body.lazy) });
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendSmbError(res, err);
      }
    }],

    ['POST /api/smb/open', async (_req, res, body) => {
      // Art und Modus vor jedem Seiteneffekt prüfen (wie bei /api/open).
      const kind = body.kind ?? 'files';
      if (kind !== 'files' && kind !== 'code') {
        sendJson(res, 400, { error: 'Ungültige Öffnen-Art.', code: 'INVALID_KIND' });
        return;
      }
      const mode = body.mode ?? 'replace';
      if (kind === 'code' && !OPEN_MODES.includes(mode)) {
        sendJson(res, 400, { error: 'Ungültiger Öffnungsmodus.', code: 'INVALID' });
        return;
      }
      const server = requireSmbServer(res, body.host);
      if (!server) return;
      const share = typeof body.share === 'string' ? body.share.toLowerCase() : null;
      const mounted = smb.list().find(
        (m) => m.host.toLowerCase() === server.host.toLowerCase() && m.share.toLowerCase() === share
      );
      if (!mounted) {
        sendJson(res, 409, { error: 'Freigabe ist nicht eingehängt.', code: 'NOT_MOUNTED' });
        return;
      }
      const openPath = mounted.linkPath ?? mounted.mountpoint;
      try {
        if (kind === 'code') {
          await workspace.open(openPath, mode);
        } else {
          await launcher.openInFileManager(openPath);
        }
        sendJson(res, 200, { ok: true, path: openPath });
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
    }],

    ['POST /api/open', async (_req, res, body) => {
      const { hosts } = loadHosts();
      const host = findHost(hosts, body.alias);
      if (!host) {
        sendJson(res, 404, { error: 'Unbekannter Host.' });
        return;
      }

      const remotePath = body.path === undefined ? '' : normalizeRemotePath(body.path);
      if (remotePath === null) {
        sendJson(res, 400, { error: 'Ungültiger Pfad.', code: 'INVALID_PATH' });
        return;
      }

      const kind = body.kind;
      if (kind !== 'code' && kind !== 'files' && kind !== 'remote' && kind !== 'terminal') {
        sendJson(res, 400, { error: 'Ungültige Öffnen-Art.', code: 'INVALID_KIND' });
        return;
      }

      if ((kind === 'remote' || kind === 'terminal') && !ALIAS_RE.test(host.alias)) {
        sendJson(res, 400, { error: 'Ungültiger Alias.', code: 'INVALID_ALIAS' });
        return;
      }

      // Vor dem Start prüfen, damit ein ungültiger Modus ein 400 und kein 500 wird.
      const mode = body.mode ?? 'replace';
      if (kind === 'code' && !OPEN_MODES.includes(mode)) {
        sendJson(res, 400, { error: 'Ungültiger Öffnungsmodus.', code: 'INVALID' });
        return;
      }

      try {
        if (kind === 'remote') {
          await launcher.openRemoteSsh(host.alias, remotePath);
          sendJson(res, 200, { ok: true });
          return;
        }

        if (kind === 'terminal') {
          await launcher.openTerminal(host.alias, remotePath);
          sendJson(res, 200, { ok: true });
          return;
        }

        const mount = mounts.list().find((m) => m.alias.toLowerCase() === host.alias.toLowerCase());
        if (!mount) {
          sendJson(res, 409, { error: 'Host ist nicht eingehängt.', code: 'NOT_MOUNTED' });
          return;
        }
        const resolved = await resolveOpenPath(mount, remotePath, exists);
        if (kind === 'code') {
          await workspace.open(resolved.path, mode);
        } else {
          await launcher.openInFileManager(resolved.path);
        }
        sendJson(res, 200, {
          ok: true,
          path: resolved.path,
          ...(resolved.note ? { note: resolved.note } : {})
        });
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
    }]
  ]);

  function serveStatic(res, reqPath) {
    let decoded;
    try {
      decoded = decodeURIComponent(reqPath === '/' ? '/index.html' : reqPath);
    } catch {
      res.writeHead(400);
      res.end('Ungültiger Pfad');
      return;
    }

    const normalized = path.posix.normalize(decoded);
    let realUiDir;
    let realFile;
    try {
      realUiDir = fs.realpathSync(uiDir);
      const candidate = path.join(realUiDir, normalized.replace(/^\/+/, ''));
      realFile = fs.realpathSync(candidate);
    } catch {
      res.writeHead(404);
      res.end('Nicht gefunden');
      return;
    }

    if (!realFile.startsWith(realUiDir + path.sep) || !fs.statSync(realFile).isFile()) {
      res.writeHead(404);
      res.end('Nicht gefunden');
      return;
    }

    const ext = path.extname(realFile).toLowerCase();
    const contentType = CONTENT_TYPES[ext] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': contentType });
    fs.createReadStream(realFile).pipe(res);
  }

  return async (req, res) => {
    const method = req.method ?? 'GET';
    const urlPath = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;

    if (method === 'POST' && urlPath === '/auth') {
      try {
        const body = await readBodyText(req, AUTH_MAX_BYTES);
        guard.exchange(req, res, body);
      } catch (err) {
        res.writeHead(err.status ?? 400);
        res.end(err.message);
      }
      return;
    }

    const auth = guard.check(req, { mutating: method !== 'GET' && method !== 'HEAD' });
    if (!auth.ok) {
      sendJson(res, auth.status, { error: auth.message });
      return;
    }

    const handler = routes.get(`${method} ${urlPath}`);
    if (handler) {
      let body = {};
      if (method === 'POST' && urlPath.startsWith('/api/')) {
        try {
          const raw = await readBodyText(req, JSON_MAX_BYTES);
          try {
            body = raw ? JSON.parse(raw) : {};
          } catch {
            // Die Node-Meldung zitiert Teile des Bodys (ggf. ein Passwort).
            sendJson(res, 400, { error: 'Ungültiges JSON.' });
            return;
          }
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            sendJson(res, 400, { error: 'JSON-Objekt erwartet.' });
            return;
          }
        } catch (err) {
          sendJson(res, err.status ?? 400, { error: err.message });
          return;
        }
      }
      try {
        await handler(req, res, body);
      } catch (err) {
        if (res.headersSent) {
          res.destroy();
        } else {
          sendJson(res, 500, { error: err?.message || 'Interner Fehler.', code: 'INTERNAL' });
        }
      }
      return;
    }

    if (urlPath.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Unbekannte API-Route.' });
      return;
    }

    if (method === 'GET' || method === 'HEAD') {
      serveStatic(res, urlPath);
      return;
    }

    sendJson(res, 405, { error: 'Methode nicht erlaubt.' });
  };
}
