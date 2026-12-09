import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { createGuard } from '../server/security.js';
import { createApp } from '../server/api.js';
import { createSmb } from '../server/smb.js';
import { createMounts } from '../server/mounts.js';
import { normalizeRemotePath } from '../server/paths.js';
import { DEFAULT_TRAY } from '../server/state.js';
import { onAccessName } from '../server/onAccess.js';

const TRAY_KEY = 'k'.repeat(64);

function makeHarness(overrides = {}) {
  const { home, cleanup } = makeTempHome();
  const uiDir = path.join(home, 'ui-dist');
  fs.mkdirSync(path.join(uiDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(uiDir, 'index.html'), '<h1>UI</h1>', 'utf8');
  fs.writeFileSync(path.join(uiDir, 'assets/x.js'), 'export const x = 1;', 'utf8');
  fs.writeFileSync(path.join(uiDir, 'assets/x.css'), 'body {}', 'utf8');
  fs.writeFileSync(path.join(uiDir, 'assets/x.svg'), '<svg></svg>', 'utf8');

  let state = overrides.initialState ?? { seeded: true, groups: ['Docker'], hostGroup: { docker1: 'Docker' }, favorites: {} };
  let saveCalls = 0;
  const events = { connected: 0, disconnected: 0, log: [] };
  const mountCalls = [];
  const openCalls = [];
  const hostFileCalls = [];
  const workspaceCalls = [];
  const browseCalls = [];
  const smbCalls = [];
  let codeOpened = false;

  // Fake-Schlüsselbund mit Map-Speicher und Aufrufprotokoll
  const secretStore = overrides.secretStore ?? new Map();
  const secretCalls = [];
  const secrets = {
    get: async ({ kind, host }) => {
      secretCalls.push({ fn: 'get', kind, host });
      if (overrides.secretsGetError) throw overrides.secretsGetError;
      return secretStore.get(`${kind}:${host.toLowerCase()}`) ?? null;
    },
    set: async ({ kind, host, password }) => {
      secretCalls.push({ fn: 'set', kind, host, password });
      if (overrides.secretsSetError) throw overrides.secretsSetError;
      secretStore.set(`${kind}:${host.toLowerCase()}`, password);
    },
    remove: async ({ kind, host }) => {
      secretCalls.push({ fn: 'remove', kind, host });
      if (overrides.secretsRemoveError) throw overrides.secretsRemoveError;
      secretStore.delete(`${kind}:${host.toLowerCase()}`);
    },
    ...overrides.secrets
  };

  // Fake für Einhängen bei Zugriff (#15): Zustand je Name (Standard »off«), Aufrufprotokoll in onAccessCalls.
  // overrides.onAccess ersetzt einzelne Methoden; protokolliert wird trotzdem.
  const onAccessStates = new Map(Object.entries(overrides.onAccessStates ?? {}));
  const onAccessCalls = [];
  const onAccessImpl = {
    available: () => true,
    state: (name) => onAccessStates.get(name) ?? 'off',
    readProcMounts: () => '',
    readFstabText: () => '',
    fstabAt: () => null,
    checkConnection: async () => {},
    arm: async ({ name }) => { onAccessStates.set(name, 'waiting'); },
    disarm: async (name) => { onAccessStates.delete(name); },
    unmount: async (name) => { onAccessStates.set(name, 'waiting'); },
    mountNow: async ({ name }) => { onAccessStates.set(name, 'mounted'); },
    syncLink: () => {},
    ...overrides.onAccess
  };
  const onAccess = Object.fromEntries(Object.entries(onAccessImpl).map(([fn, impl]) => [
    fn,
    ['available', 'state', 'readProcMounts', 'readFstabText'].includes(fn) ? impl : (...args) => { onAccessCalls.push([fn, ...args]); return impl(...args); }
  ]));

  const deps = {
    guard: null,
    mounts: {
      list: () => overrides.mounted ?? [],
      mount: async (alias, opts) => {
        mountCalls.push(opts !== undefined ? { mount: alias, ...opts } : alias);
        if (overrides.mountError) throw overrides.mountError;
        // Hook für Tests, die das Einhängen offen halten.
        if (overrides.onMount) await overrides.onMount(alias);
        return { alias, remotePath: '/', mountpoint: `/m/${alias}` };
      },
      unmount: async (alias, opts) => {
        // Hook für Tests, die das Aushängen offen halten bzw. währenddessen den Zustand ändern.
        if (overrides.onUnmount) await overrides.onUnmount(alias);
        if (overrides.unmountError) throw overrides.unmountError;
        mountCalls.push({ unmount: alias, opts });
      }
    },
    launcher: {
      openTerminal: async (alias, rp) => { openCalls.push({ kind: 'terminal', alias, rp }); },
      openInFileManager: async (p) => { openCalls.push({ kind: 'files', p }); },
      openRemoteSsh: async (alias, rp) => { openCalls.push({ kind: 'remote', alias, rp }); }
    },
    workspace: {
      open: async (folder, mode) => {
        workspaceCalls.push({ folder, mode });
        if (overrides.workspaceError) throw overrides.workspaceError;
        codeOpened = true;
      },
      hasOpened: () => codeOpened
    },
    remote: {
      listDirs: async (alias, p) => {
        browseCalls.push({ alias, p });
        if (normalizeRemotePath(p) === null) throw Object.assign(new Error('Ungültiger Pfad.'), { code: 'INVALID_PATH' });
        if (overrides.browseError) throw overrides.browseError;
        return { path: p || '/', dirs: [{ name: 'etc', path: '/etc' }], truncated: false };
      }
    },
    smb: {
      list: () => { smbCalls.push({ fn: 'list' }); return []; },
      mount: async (a) => { smbCalls.push({ fn: 'mount', ...a }); return { host: a.host, share: a.share, mountpoint: `/r/${a.host}/${a.share}`, linkPath: `/m/${a.host}-${a.share}` }; },
      unmount: async (a) => { smbCalls.push({ fn: 'unmount', ...a }); },
      listShares: async (a) => { smbCalls.push({ fn: 'listShares', ...a }); return ['daten']; },
      cachedShares: () => [],
      isLoaded: () => false,
      forget: (host) => { smbCalls.push({ fn: 'forget', host }); },
      ...overrides.smb
    },
    // hostsResult darf eine Funktion sein, damit sich die Konfiguration während eines Tests ändern kann.
    loadHosts: () => (typeof overrides.hostsResult === 'function' ? overrides.hostsResult() : overrides.hostsResult) ?? {
      hosts: [{ alias: 'docker1', hostName: '10.0.0.1', sourceFile: 'c' }],
      groupHints: {},
      complete: true
    },
    // Fake der eigenen Host-Datei mit Aufrufprotokoll; Fehler per overrides.hostFileError
    hostFile: {
      managedPath: path.join(home, '.ssh/hostbuddy.config'),
      upsert: async (input) => {
        hostFileCalls.push({ fn: 'upsert', ...input });
        if (overrides.hostFileError) throw overrides.hostFileError;
        // Hook für Tests, die während des Schreibens etwas tun (z. B. die Ansicht laden).
        if (overrides.onUpsert) await overrides.onUpsert(input);
        return { backupPath: null };
      },
      remove: async (alias) => {
        hostFileCalls.push({ fn: 'remove', alias });
        if (overrides.hostFileError) throw overrides.hostFileError;
        if (overrides.onRemove) await overrides.onRemove(alias);
        return { backupPath: null };
      },
      // Fremde Hosts: protokolliert Alias und Blockgrenzen des übergebenen Hosts.
      adopt: async (host) => {
        hostFileCalls.push({ fn: 'adopt', alias: host.alias, block: host.block });
        if (overrides.hostFileError) throw overrides.hostFileError;
        return { backupPath: '/h/.ssh/config.bak-1' };
      },
      removeForeign: async (host) => {
        hostFileCalls.push({ fn: 'removeForeign', alias: host.alias, block: host.block });
        if (overrides.hostFileError) throw overrides.hostFileError;
        return { backupPath: '/h/.ssh/config.bak-1' };
      }
    },
    stateStore: {
      load: () => state,
      save: (next) => {
        saveCalls += 1;
        if (overrides.saveError) throw overrides.saveError;
        state = next;
      }
    },
    secrets,
    onAccess,
    listKeys: () => ['id_ed25519'],
    exists: overrides.exists ?? (async () => true),
    uiDir,
    onClientConnected: (client) => { events.connected += 1; events.log.push(`+${client}`); },
    onClientDisconnected: (client) => { events.disconnected += 1; events.log.push(`-${client}`); },
    home,
    mountsBase: path.join(home, 'mnt'),
    ...overrides.deps
  };

  let server;
  let hostHeader = '';

  return {
    home,
    uiDir,
    events,
    mountCalls,
    openCalls,
    hostFileCalls,
    workspaceCalls,
    browseCalls,
    smbCalls,
    secretStore,
    secretCalls,
    onAccessCalls,
    onAccessStates,
    getSaveCalls: () => saveCalls,
    getState: () => state,
    setState: (next) => { state = next; },
    async start() {
      await new Promise((resolve) => {
        server = http.createServer((req, res) => deps.app(req, res));
        server.listen(0, '127.0.0.1', () => {
          const { port } = server.address();
          hostHeader = `127.0.0.1:${port}`;
          deps.guard = createGuard({ bootstrapToken: 'tok123', hostHeader, clientKey: TRAY_KEY });
          deps.app = createApp(deps);
          resolve();
        });
      });
      return `http://${hostHeader}`;
    },
    async stop() {
      if (server) {
        server.closeAllConnections?.();
        await new Promise((r) => server.close(r));
      }
      cleanup();
    }
  };
}

async function authCookie(baseUrl) {
  const res = await fetch(`${baseUrl}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 't=tok123'
  });
  assert.equal(res.status, 200);
  return res.headers.get('set-cookie').split(';')[0];
}

describe('HTTP-Schnittstelle', () => {
  it('verlangt Authentifizierung, tauscht Token und prüft Host-Header', async () => {
    const h = makeHarness();
    const baseUrl = await h.start();
    try {
      const unauth = await fetch(`${baseUrl}/api/hosts`);
      assert.equal(unauth.status, 401);

      const badHost = await new Promise((resolve, reject) => {
        const u = new URL(baseUrl);
        const req = http.request({
          hostname: u.hostname,
          port: u.port,
          path: '/auth',
          method: 'POST',
          headers: { Host: 'evil.local:1234', 'Content-Length': '8' }
        }, (res) => resolve(res.statusCode));
        req.on('error', reject);
        req.end('t=tok123');
      });
      assert.equal(badHost, 403);

      const cookie = await authCookie(baseUrl);
      const ok = await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } });
      assert.equal(ok.status, 200);
      const data = await ok.json();
      assert.equal(data.complete, true);
      assert.equal(data.groups[0].name, 'Docker');

      const notFound = await fetch(`${baseUrl}/api/gibt-es-nicht`, { headers: { Cookie: cookie } });
      assert.equal(notFound.status, 404);
      assert.ok(notFound.headers.get('content-type').includes('application/json'));
    } finally {
      await h.stop();
    }
  });

  it('schützt statische Dateien vor Path-Traversal und Symlinks nach außen', async () => {
    const h = makeHarness();
    const outside = path.join(h.home, 'secret.txt');
    fs.writeFileSync(outside, 'geheim', 'utf8');
    fs.symlinkSync(outside, path.join(h.uiDir, 'leak.txt'));

    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/leak.txt']) {
        const res = await fetch(`${baseUrl}${p}`, { headers: { Cookie: cookie } });
        assert.equal(res.status, 404, `Pfad ${p} sollte 404 liefern`);
      }

      const idx = await fetch(`${baseUrl}/?x=1`, { headers: { Cookie: cookie } });
      assert.equal(idx.status, 200);
      assert.equal(idx.headers.get('content-type'), 'text/html; charset=utf-8');
      assert.equal(await idx.text(), '<h1>UI</h1>');

      const js = await fetch(`${baseUrl}/assets/x.js`, { headers: { Cookie: cookie } });
      assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8');
      const css = await fetch(`${baseUrl}/assets/x.css`, { headers: { Cookie: cookie } });
      assert.equal(css.headers.get('content-type'), 'text/css; charset=utf-8');
      const svg = await fetch(`${baseUrl}/assets/x.svg`, { headers: { Cookie: cookie } });
      assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
    } finally {
      await h.stop();
    }
  });

  it('HEAD auf statische Datei liefert Header ohne Inhalt', async () => {
    const h = makeHarness();
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const get = await fetch(`${baseUrl}/assets/x.js`, { headers: { Cookie: cookie } });
      const orig = fs.createReadStream;
      let streams = 0;
      fs.createReadStream = (...args) => { streams += 1; return orig(...args); };
      let head;
      try {
        head = await fetch(`${baseUrl}/assets/x.js`, { method: 'HEAD', headers: { Cookie: cookie } });
      } finally {
        fs.createReadStream = orig;
      }
      assert.equal(head.status, 200);
      assert.equal(head.headers.get('content-type'), get.headers.get('content-type'));
      assert.equal(await head.text(), '');
      assert.equal(streams, 0, 'HEAD darf keinen Dateistream öffnen');
    } finally {
      await h.stop();
    }
  });

  it('sperrt Änderungen bei complete: false und speichert nicht unnötig', async () => {
    const h = makeHarness({
      hostsResult: { hosts: [{ alias: 'docker1', sourceFile: 'c' }], groupHints: {}, complete: false },
      initialState: { seeded: true, groups: ['Docker'], hostGroup: { docker1: 'Docker' }, favorites: {}, smb: [], smbGrouped: true }
    });
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const r1 = await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } });
      assert.equal(r1.status, 200);
      assert.equal(h.getSaveCalls(), 0);

      const r2 = await fetch(`${baseUrl}/api/hosts`, {
        method: 'POST',
        headers: { Cookie: cookie, 'X-SSM': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias: 'neu', options: [{ key: 'HostName', value: '10.0.0.2' }] })
      });
      assert.equal(r2.status, 409);
      assert.equal((await r2.json()).code, 'CONFIG_INCOMPLETE');
      assert.equal(h.hostFileCalls.length, 0);
    } finally {
      await h.stop();
    }
  });

  it('prüft Gruppen, Favoriten, Host-Anlage und Fehlercodes', async () => {
    const h = makeHarness();
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const post = (p, body, extra = {}) =>
        fetch(`${baseUrl}${p}`, {
          method: 'POST',
          headers: { Cookie: cookie, 'X-SSM': '1', 'Content-Type': 'application/json', ...extra },
          body: JSON.stringify(body)
        });

      // Zwei GET /api/hosts ohne Änderung -> höchstens 1 Save
      await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } });
      await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } });
      assert.ok(h.getSaveCalls() <= 1);

      assert.deepEqual(await (await fetch(`${baseUrl}/api/keys`, { headers: { Cookie: cookie } })).json(), ['id_ed25519']);

      assert.equal((await post('/api/hosts/default-path', { alias: 'docker1', path: '/a' })).status, 404);

      assert.equal((await post('/api/groups', { name: '' })).status, 400);
      assert.equal((await post('/api/groups', { name: 'Docker' })).status, 400);
      assert.equal((await post('/api/groups/rename', { name: 'Fehlt', newName: 'X' })).status, 404);
      assert.equal((await post('/api/groups/delete', { name: 'Fehlt' })).status, 404);

      const beforeSaves = h.getSaveCalls();
      assert.equal((await post('/api/groups', { name: 'Neu' })).status, 200);
      assert.equal(h.getSaveCalls(), beforeSaves + 1);

      // Doppelter Alias (case-insensitive) -> 409 CONFIG_DUPLICATE, hostFile.upsert nicht aufgerufen
      const hn = (value) => [{ key: 'HostName', value }];
      const dup = await post('/api/hosts', { alias: 'Docker1', options: hn('10.0.0.2') });
      assert.equal(dup.status, 409);
      assert.deepEqual(await dup.json(), { error: 'Alias existiert bereits.', code: 'CONFIG_DUPLICATE', field: 'alias' });
      assert.equal(h.hostFileCalls.length, 0);

      // Ungültiger Alias oder ungültige Optionen -> 400 mit der Meldung aus validateHostInput
      // field/option: der Dialog zeigt den Fehler am Feld (Alias) bzw. an der Option mit diesem Index.
      const badAlias = await post('/api/hosts', { alias: '-bad', options: hn('10.0.0.2') });
      assert.equal(badAlias.status, 400);
      assert.deepEqual(await badAlias.json(), { error: 'Ungültiger Alias.', field: 'alias' });
      const badOption = await post('/api/hosts', { alias: 'ok1', options: [...hn('10.0.0.2'), { key: 'Include', value: 'x' }] });
      assert.equal(badOption.status, 400);
      assert.deepEqual(await badOption.json(), { error: 'Option Include ist hier nicht erlaubt.', option: 1 });
      const badGroup = await post('/api/hosts', { alias: 'ok1', options: hn('10.0.0.2'), newGroup: ' ' });
      assert.equal(badGroup.status, 400);
      assert.deepEqual(await badGroup.json(), { error: 'Name der neuen Gruppe fehlt.', field: 'group' });
      assert.equal((await post('/api/hosts', { alias: 'ok1', hostName: '10.0.0.2' })).status, 400);
      assert.equal(h.hostFileCalls.length, 0);

      // Gültiger Host mit Gruppe (ein mitgesendeter defaultPath wird ignoriert)
      const created = await post('/api/hosts', {
        alias: 'docker2',
        options: [{ key: 'HostName', value: ' 10.0.0.2 ' }, { key: 'Port', value: 2222 }],
        group: 'Docker',
        defaultPath: '/app'
      });
      assert.equal(created.status, 200);
      assert.deepEqual(h.hostFileCalls, [{
        fn: 'upsert',
        alias: 'docker2',
        options: [{ key: 'HostName', value: '10.0.0.2' }, { key: 'Port', value: '2222' }],
        group: 'Docker'
      }]);
      assert.equal(h.getState().hostGroup.docker2, 'Docker');
      assert.equal('defaultPath' in h.getState(), false);

      // newGroup legt die Gruppe gleich mit an und geht als group an upsert
      const withNew = await post('/api/hosts', { alias: 'neu1', options: hn('10.0.0.9'), newGroup: 'Labor' });
      assert.equal(withNew.status, 200);
      assert.equal(h.hostFileCalls.at(-1).group, 'Labor');
      assert.ok(h.getState().groups.includes('Labor'));
      assert.equal(h.getState().hostGroup.neu1, 'Labor');

      // newGroup mit bestehender Gruppe erzeugt kein Doppel
      const withOld = await post('/api/hosts', { alias: 'neu2', options: hn('10.0.0.10'), newGroup: 'Docker' });
      assert.equal(withOld.status, 200);
      assert.equal(h.getState().groups.filter((g) => g === 'Docker').length, 1);
      assert.equal(h.getState().hostGroup.neu2, 'Docker');

      // Ohne Gruppe: group '' an upsert, keine Zuordnung
      const noGroup = await post('/api/hosts', { alias: 'neu4', options: [] });
      assert.equal(noGroup.status, 200);
      assert.equal(h.hostFileCalls.at(-1).group, '');
      assert.equal(h.getState().hostGroup.neu4, undefined);

      // Ungültiger newGroup -> 400, Host wird nicht angelegt
      const calls = h.hostFileCalls.length;
      assert.equal((await post('/api/hosts', { alias: 'neu3', options: hn('10.0.0.11'), newGroup: 'x'.repeat(41) })).status, 400);
      assert.equal(h.hostFileCalls.length, calls);
    } finally {
      await h.stop();
    }
  });

  describe('POST /api/layout', () => {
    const hostsResult = {
      hosts: [
        { alias: 'docker1', sourceFile: 'c' },
        { alias: 'wrt', sourceFile: 'c' },
        { alias: 'nas', sourceFile: 'c' }
      ],
      groupHints: {},
      complete: true
    };
    const initialState = {
      seeded: true,
      groups: ['Docker', 'Netz'],
      hostGroup: { docker1: 'Docker', wrt: 'Netz' },
      favorites: {}
    };

    async function setup(overrides = {}) {
      const h = makeHarness({ hostsResult, initialState, ...overrides });
      const baseUrl = await h.start();
      const cookie = await authCookie(baseUrl);
      const post = (body, extra = {}) =>
        fetch(`${baseUrl}/api/layout`, {
          method: 'POST',
          headers: { Cookie: cookie, 'X-SSM': '1', 'Content-Type': 'application/json', ...extra },
          body: JSON.stringify(body)
        });
      const view = async () => (await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } })).json();
      return { h, baseUrl, cookie, post, view };
    }

    it('übernimmt Gruppenreihenfolge und Serverzuordnung', async () => {
      const { h, post, view } = await setup();
      try {
        const res = await post({
          groups: [
            { name: 'Netz', hosts: ['nas', 'wrt'] },
            { name: 'Docker', hosts: ['docker1'] },
            { name: '', hosts: [] }
          ]
        });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { ok: true });
        const data = await view();
        assert.deepEqual(data.groups.map((g) => g.name), ['Netz', 'Docker']);
        assert.deepEqual(data.groups[0].hosts.map((x) => x.alias), ['nas', 'wrt']);
        assert.deepEqual(data.groups[1].hosts.map((x) => x.alias), ['docker1']);
        assert.equal(data.groups.some((g) => g.name === ''), false);
      } finally {
        await h.stop();
      }
    });

    it('verschiebt einen Server nach »Ohne Gruppe«', async () => {
      const { h, post, view } = await setup();
      try {
        const res = await post({
          groups: [
            { name: 'Docker', hosts: [] },
            { name: 'Netz', hosts: ['wrt'] },
            { name: '', hosts: ['docker1', 'nas'] }
          ]
        });
        assert.equal(res.status, 200);
        const data = await view();
        assert.deepEqual(data.groups[0].hosts.map((x) => x.alias), []);
        assert.deepEqual(data.groups.find((g) => g.name === '').hosts.map((x) => x.alias), ['docker1', 'nas']);
      } finally {
        await h.stop();
      }
    });

    it('ignoriert unbekannte Aliase', async () => {
      const { h, post, view } = await setup();
      try {
        const res = await post({
          groups: [
            { name: 'Docker', hosts: ['gibtsnicht', 'docker1'] },
            { name: 'Netz', hosts: ['wrt'] }
          ]
        });
        assert.equal(res.status, 200);
        const data = await view();
        assert.deepEqual(data.groups[0].hosts.map((x) => x.alias), ['docker1']);
        assert.equal(JSON.stringify(h.getState()).includes('gibtsnicht'), false);
      } finally {
        await h.stop();
      }
    });

    it('antwortet 409 LAYOUT_STALE bei fehlender Gruppe, ohne zu speichern', async () => {
      const { h, post } = await setup();
      try {
        const before = h.getSaveCalls();
        const res = await post({ groups: [{ name: 'Docker', hosts: ['docker1'] }] });
        assert.equal(res.status, 409);
        assert.equal((await res.json()).code, 'LAYOUT_STALE');
        assert.equal(h.getSaveCalls(), before);
      } finally {
        await h.stop();
      }
    });

    it('antwortet 400 bei doppeltem Alias und bei Body ohne groups', async () => {
      const { h, post } = await setup();
      try {
        const dup = await post({
          groups: [
            { name: 'Docker', hosts: ['docker1'] },
            { name: 'Netz', hosts: ['docker1'] }
          ]
        });
        assert.equal(dup.status, 400);
        assert.equal((await dup.json()).code, 'INVALID');
        const none = await post({});
        assert.equal(none.status, 400);
        assert.equal((await none.json()).code, 'INVALID');
      } finally {
        await h.stop();
      }
    });

    it('antwortet 409 CONFIG_INCOMPLETE bei complete: false ohne Zustandsänderung', async () => {
      const { h, post } = await setup({ hostsResult: { ...hostsResult, complete: false } });
      try {
        const before = h.getSaveCalls();
        const res = await post({
          groups: [
            { name: 'Netz', hosts: ['wrt'] },
            { name: 'Docker', hosts: ['docker1'] }
          ]
        });
        assert.equal(res.status, 409);
        assert.equal((await res.json()).code, 'CONFIG_INCOMPLETE');
        assert.equal(h.getSaveCalls(), before);
        assert.deepEqual(h.getState().groups, ['Docker', 'Netz']);
      } finally {
        await h.stop();
      }
    });

    it('verlangt den Header X-SSM', async () => {
      const { h, baseUrl, cookie } = await setup();
      try {
        const res = await fetch(`${baseUrl}/api/layout`, {
          method: 'POST',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ groups: [] })
        });
        assert.equal(res.status, 403);
      } finally {
        await h.stop();
      }
    });

    it('kennt die entfernten Routen nicht mehr', async () => {
      const { h, post: _post, baseUrl, cookie } = await setup();
      try {
        for (const p of ['/api/groups/move', '/api/hosts/group']) {
          const res = await fetch(`${baseUrl}${p}`, {
            method: 'POST',
            headers: { Cookie: cookie, 'X-SSM': '1', 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Docker', delta: 1, alias: 'docker1', group: 'Netz' })
          });
          assert.equal(res.status, 404, p);
        }
      } finally {
        await h.stop();
      }
    });
  });

  it('liefert 500 STATE_FAILED bei Speicherfehler nach Host-Anlage und bildet Fehler der Host-Datei auf Statuswerte ab', async () => {
    const statusByCode = {
      CONFIG_OVERRIDDEN: 409,
      CONFIG_DUPLICATE: 409,
      CONFIG_CHANGED: 409,
      CONFIG_UNSUPPORTED: 409,
      NOT_MANAGED: 409,
      MOUNTED: 409,
      UNKNOWN_HOST: 404,
      CONFIG_INVALID: 400
    };
    for (const [code, status] of Object.entries(statusByCode)) {
      const err = new Error(code.toLowerCase());
      err.code = code;
      const h = makeHarness({ hostFileError: err });
      const u = await h.start();
      try {
        const c = await authCookie(u);
        const r = await fetch(`${u}/api/hosts`, {
          method: 'POST',
          headers: { Cookie: c, 'X-SSM': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ alias: 'x1', options: [{ key: 'HostName', value: '10.0.0.2' }], group: 'Docker' })
        });
        assert.equal(r.status, status, code);
        assert.deepEqual(await r.json(), { error: code.toLowerCase(), code });
        assert.equal(h.getState().hostGroup.x1, undefined);
      } finally {
        await h.stop();
      }
    }

    const h3 = makeHarness({ saveError: new Error('disk full') });
    const u3 = await h3.start();
    try {
      const c3 = await authCookie(u3);
      const r3 = await fetch(`${u3}/api/hosts`, {
        method: 'POST',
        headers: { Cookie: c3, 'X-SSM': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias: 'x3', options: [{ key: 'HostName', value: '10.0.0.2' }], group: 'Docker' })
      });
      assert.equal(r3.status, 500);
      assert.equal((await r3.json()).code, 'STATE_FAILED');
      assert.equal(h3.hostFileCalls.length, 1);
    } finally {
      await h3.stop();
    }
  });

  it('bildet Schreibfehler der Host-Datei ohne App-Code auf 500 CONFIG_WRITE_FAILED ab', async () => {
    const fsErr = (code, path) => Object.assign(new Error(`${code}: raw message`), { code, path });
    const cases = [
      { err: fsErr('EACCES', '/etc/ssh/x'), parts: ['keine Berechtigung', '/etc/ssh/x'] },
      { err: fsErr('EPERM', '/etc/ssh/x'), parts: ['keine Berechtigung'] },
      { err: fsErr('EROFS', '/etc/ssh/x'), parts: ['Dateisystem ist schreibgeschützt'] },
      { err: fsErr('ENOSPC', '/etc/ssh/x'), parts: ['kein Speicherplatz frei'] },
      { err: fsErr('EIO', '/etc/ssh/x'), parts: ['EIO'] },
      { err: new Error('kaputt'), parts: ['kaputt'] }
    ];
    for (const { err, parts } of cases) {
      const h = makeHarness({ hostFileError: err });
      const u = await h.start();
      try {
        const c = await authCookie(u);
        const headers = { Cookie: c, 'X-SSM': '1', 'Content-Type': 'application/json' };
        const requests = [
          fetch(`${u}/api/hosts`, { method: 'POST', headers, body: JSON.stringify({ alias: 'x1', options: [{ key: 'HostName', value: '10.0.0.2' }] }) }),
          fetch(`${u}/api/hosts/delete`, { method: 'POST', headers, body: JSON.stringify({ alias: 'docker1' }) })
        ];
        for (const r of await Promise.all(requests)) {
          const body = await r.json();
          assert.equal(r.status, 500, err.message);
          assert.equal(body.code, 'CONFIG_WRITE_FAILED');
          assert.match(body.error, /^SSH-Konfiguration konnte nicht geschrieben werden: /);
          for (const p of parts) assert.ok(body.error.includes(p), `${p} in ${body.error}`);
        }
      } finally {
        await h.stop();
      }
    }
  });

  it('mutateState-Fehler landen als 500 im zentralen Handler', { timeout: 2000 }, async () => {
    const rejections = [];
    const onRejection = (reason) => rejections.push(reason);
    process.once('unhandledRejection', onRejection);
    const h = makeHarness({ deps: { loadHosts: () => { throw new Error('kaputt'); } } });
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const res = await fetch(`${baseUrl}/api/groups`, {
        method: 'POST',
        headers: { Cookie: cookie, 'X-SSM': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'x' }),
        signal: AbortSignal.timeout(1000)
      });
      assert.equal(res.status, 500);
      assert.equal((await res.json()).code, 'INTERNAL');
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(rejections, []);
    } finally {
      process.removeListener('unhandledRejection', onRejection);
      await h.stop();
    }
  });

  it('fängt Ausnahmen in Handlern ab und antwortet mit 500 statt abzustürzen', async () => {
    const h = makeHarness({ deps: { loadHosts: () => { throw new Error('kaputt'); } } });
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const res = await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } });
      assert.equal(res.status, 500);
      assert.equal((await res.json()).code, 'INTERNAL');
      const again = await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } });
      assert.equal(again.status, 500);
    } finally {
      await h.stop();
    }
  });

  it('steuert Mount, Unmount, Open und SSE-Events', async () => {
    const busyErr = new Error('busy');
    busyErr.code = 'BUSY';
    const h = makeHarness({
      mounted: [{ alias: 'docker1', remotePath: '/', mountpoint: '/m/docker1' }],
      unmountError: busyErr
    });
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);

      const noSsm = await fetch(`${baseUrl}/api/mount`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias: 'docker1' })
      });
      assert.equal(noSsm.status, 403);

      const unknown = await fetch(`${baseUrl}/api/mount`, {
        method: 'POST',
        headers: { Cookie: cookie, 'X-SSM': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias: 'unbekannt' })
      });
      assert.equal(unknown.status, 404);
      assert.equal(h.mountCalls.length, 0);

      const mOk = await fetch(`${baseUrl}/api/mount`, {
        method: 'POST',
        headers: { Cookie: cookie, 'X-SSM': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias: 'docker1' })
      });
      assert.equal(mOk.status, 200);
      assert.deepEqual(h.mountCalls, ['docker1']);

      const uBusy = await fetch(`${baseUrl}/api/unmount`, {
        method: 'POST',
        headers: { Cookie: cookie, 'X-SSM': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias: 'docker1' })
      });
      assert.equal(uBusy.status, 409);
      assert.equal((await uBusy.json()).code, 'BUSY');

      const openCode = await fetch(`${baseUrl}/api/open`, {
        method: 'POST',
        headers: { Cookie: cookie, 'X-SSM': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias: 'docker1', kind: 'code', path: '/app' })
      });
      assert.equal(openCode.status, 200);
      const openData = await openCode.json();
      assert.equal(openData.ok, true);
      assert.equal(openData.path, '/m/docker1/app');
      assert.deepEqual(h.workspaceCalls, [{ folder: '/m/docker1/app', mode: 'replace' }]);

      // SSE-Verbindung öffnet und schließt
      const ac = new AbortController();
      const sse = await fetch(`${baseUrl}/api/events`, {
        headers: { Cookie: cookie },
        signal: ac.signal
      });
      assert.equal(sse.status, 200);
      assert.equal(h.events.connected, 1);
      ac.abort();
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(h.events.disconnected, 1);
    } finally {
      await h.stop();
    }

    // Remote-SSH und nicht eingehängtes code-Öffnen
    const hUnmounted = makeHarness({ mounted: [] });
    const uUnmounted = await hUnmounted.start();
    try {
      const c = await authCookie(uUnmounted);
      const rCode = await fetch(`${uUnmounted}/api/open`, {
        method: 'POST',
        headers: { Cookie: c, 'X-SSM': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias: 'docker1', kind: 'code' })
      });
      assert.equal(rCode.status, 409);

      const rRem = await fetch(`${uUnmounted}/api/open`, {
        method: 'POST',
        headers: { Cookie: c, 'X-SSM': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias: 'docker1', kind: 'remote' })
      });
      assert.equal(rRem.status, 200);
      assert.deepEqual(hUnmounted.openCalls, [{ kind: 'remote', alias: 'docker1', rp: '' }]);
    } finally {
      await hUnmounted.stop();
    }
  });

  const SETTINGS_STATE = () => ({
    seeded: true,
    groups: ['Docker'],
    hostGroup: { docker1: 'Docker' },
    favorites: {},
    settings: { view: 'columns', buttons: 'both', theme: 'system' },
    collapsed: []
  });

  const postJson = (baseUrl, cookie, route, body, extraHeaders = { 'X-SSM': '1' }) =>
    fetch(`${baseUrl}${route}`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', ...extraHeaders },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    });

  const FAV_POST = (baseUrl, cookie) => (route, body, extra) => postJson(baseUrl, cookie, route, body, extra);

  it('lehnt Pfade mit Backslash in favorites, browse und open ab', async () => {
    const h = makeHarness();
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const bs = '/a\\b';
      assert.equal((await postJson(baseUrl, cookie, '/api/favorites', { entry: { kind: 'ssh', alias: 'docker1', path: bs }, level: 1 })).status, 400);
      assert.equal((await postJson(baseUrl, cookie, '/api/browse', { alias: 'docker1', path: bs })).status, 400);
      assert.equal((await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'terminal', path: bs })).status, 400);
      assert.equal((await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'remote', path: bs })).status, 400);
    } finally {
      await h.stop();
    }
  });

  it('sperrt Favoriten bei complete: false', async () => {
    const h = makeHarness({
      hostsResult: { hosts: [{ alias: 'docker1', sourceFile: 'c' }], groupHints: {}, complete: false }
    });
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const r = await postJson(baseUrl, cookie, '/api/favorites', { entry: { kind: 'ssh', alias: 'docker1', path: '/a' }, level: 1 });
      assert.equal(r.status, 409);
      assert.equal(h.getSaveCalls(), 0);
    } finally {
      await h.stop();
    }
  });

  it('listet Ordner und bildet Fehlercodes auf Status ab', async () => {
    const h = makeHarness();
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const ok = await postJson(baseUrl, cookie, '/api/browse', { alias: 'Docker1', path: '/' });
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { path: '/', dirs: [{ name: 'etc', path: '/etc' }], truncated: false });
      assert.deepEqual(h.browseCalls, [{ alias: 'docker1', p: '/' }]);
      assert.equal((await postJson(baseUrl, cookie, '/api/browse', { alias: 'docker1' })).status, 200);
      assert.equal((await postJson(baseUrl, cookie, '/api/browse', { alias: 'gibtsnicht' })).status, 404);
      assert.equal((await postJson(baseUrl, cookie, '/api/browse', { alias: 'docker1' }, {})).status, 403);
    } finally {
      await h.stop();
    }

    for (const [code, status] of [['INVALID_PATH', 400], ['NOT_FOUND', 404], ['TIMEOUT', 504], ['HOSTKEY', 502], ['DENIED', 502], ['UNREACHABLE', 502], ['SSH_FAILED', 502]]) {
      const hh = makeHarness({ browseError: Object.assign(new Error('Fehler ' + code), { code }) });
      const u = await hh.start();
      try {
        const c = await authCookie(u);
        const r = await postJson(u, c, '/api/browse', { alias: 'docker1', path: '/x' });
        assert.equal(r.status, status, code);
        assert.deepEqual(await r.json(), { error: 'Fehler ' + code, code });
      } finally {
        await hh.stop();
      }
    }

    const hBad = makeHarness({
      hostsResult: { hosts: [{ alias: '-oProxyCommand=x', sourceFile: 'c' }], groupHints: {}, complete: true }
    });
    const uBad = await hBad.start();
    try {
      const c = await authCookie(uBad);
      const r = await postJson(uBad, c, '/api/browse', { alias: '-oProxyCommand=x' });
      assert.equal(r.status, 400);
      assert.equal((await r.json()).code, 'INVALID_ALIAS');
      assert.equal(hBad.browseCalls.length, 0);
    } finally {
      await hBad.stop();
    }
  });

  it('öffnet Terminal und Remote mit und ohne Pfad', async () => {
    const h = makeHarness();
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      assert.equal((await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'terminal' })).status, 200);
      assert.equal((await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'terminal', path: '/srv/a' })).status, 200);
      assert.equal((await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'remote', path: '/srv/a/' })).status, 200);
      assert.equal((await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'remote', path: '' })).status, 200);
      assert.deepEqual(h.openCalls, [
        { kind: 'terminal', alias: 'docker1', rp: '' },
        { kind: 'terminal', alias: 'docker1', rp: '/srv/a' },
        { kind: 'remote', alias: 'docker1', rp: '/srv/a' },
        { kind: 'remote', alias: 'docker1', rp: '' }
      ]);
      const bad = await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'terminal', path: '/a/../b' });
      assert.equal(bad.status, 400);
      assert.equal((await bad.json()).code, 'INVALID_PATH');
      assert.equal((await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'remote', path: 'rel' })).status, 400);
      const badKind = await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'xyz' });
      assert.equal(badKind.status, 400);
      assert.equal((await badKind.json()).code, 'INVALID_KIND');
      for (const route of ['/api/open', '/api/browse']) {
        const r = await postJson(baseUrl, cookie, route, { alias: 'docker1', kind: 'terminal', path: null });
        assert.equal(r.status, 400, route);
        assert.equal((await r.json()).code, 'INVALID_PATH');
      }
      assert.equal((await postJson(baseUrl, cookie, '/api/open', { alias: 'gibtsnicht', kind: 'terminal' })).status, 404);
      assert.equal((await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'terminal' }, {})).status, 403);
      assert.equal(h.openCalls.length, 4);
    } finally {
      await h.stop();
    }

    const hBad = makeHarness({
      hostsResult: { hosts: [{ alias: '-oProxyCommand=x', sourceFile: 'c' }], groupHints: {}, complete: true }
    });
    const uBad = await hBad.start();
    try {
      const c = await authCookie(uBad);
      for (const kind of ['terminal', 'remote']) {
        const r = await postJson(uBad, c, '/api/open', { alias: '-oProxyCommand=x', kind });
        assert.equal(r.status, 400);
        assert.equal((await r.json()).code, 'INVALID_ALIAS');
      }
      assert.equal(hBad.openCalls.length, 0);
    } finally {
      await hBad.stop();
    }
  });

  it('öffnet Code mit umgerechnetem Pfad, Modus und Fehlerfällen', async () => {
    const mounted = [{ alias: 'docker1', remotePath: '/srv', mountpoint: '/m/docker1' }];
    const h = makeHarness({ mounted });
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const r1 = await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'code', path: '/srv/app', mode: 'add' });
      assert.equal(r1.status, 200);
      assert.deepEqual(await r1.json(), { ok: true, path: '/m/docker1/app' });
      const r2 = await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'code', path: '/srv/app' });
      assert.equal(r2.status, 200);
      const r3 = await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'code' });
      assert.equal((await r3.json()).path, '/m/docker1');
      assert.deepEqual(h.workspaceCalls, [
        { folder: '/m/docker1/app', mode: 'add' },
        { folder: '/m/docker1/app', mode: 'replace' },
        { folder: '/m/docker1', mode: 'replace' }
      ]);

      const out = await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'code', path: '/etc' });
      assert.equal(out.status, 200);
      const outData = await out.json();
      assert.equal(outData.path, '/m/docker1');
      assert.ok(outData.note);
      assert.equal(h.workspaceCalls.at(-1).folder, '/m/docker1');

      const before = h.workspaceCalls.length;
      const badMode = await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'code', mode: 'kaputt' });
      assert.equal(badMode.status, 400);
      assert.equal((await badMode.json()).code, 'INVALID');
      assert.equal((await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'code', path: '/a/../b' })).status, 400);
      assert.equal(h.workspaceCalls.length, before);
    } finally {
      await h.stop();
    }

    const hNo = makeHarness({ mounted: [] });
    const uNo = await hNo.start();
    try {
      const c = await authCookie(uNo);
      for (const kind of ['code', 'files']) {
        const r = await postJson(uNo, c, '/api/open', { alias: 'docker1', kind, path: '/srv' });
        assert.equal(r.status, 409);
        assert.equal((await r.json()).code, 'NOT_MOUNTED');
      }
      assert.equal(hNo.workspaceCalls.length, 0);
      assert.equal(hNo.openCalls.length, 0);
    } finally {
      await hNo.stop();
    }
  });

  it('meldet einen Startfehler von Code als 500 und lässt codeOpened false', async () => {
    const h = makeHarness({
      mounted: [{ alias: 'docker1', remotePath: '/', mountpoint: '/m/docker1' }],
      workspaceError: new Error('code kaputt')
    });
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const r = await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'code', path: '/a' });
      assert.equal(r.status, 500);
      assert.deepEqual(await r.json(), { error: 'code kaputt' });
      const view = await (await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } })).json();
      assert.equal(view.codeOpened, false);
    } finally {
      await h.stop();
    }
  });

  it('öffnet Dateien im Dateimanager mit umgerechnetem Pfad oder Hinweis', async () => {
    const mounted = [{ alias: 'docker1', remotePath: '/srv', mountpoint: '/m/docker1' }];
    const h = makeHarness({ mounted });
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const r1 = await postJson(baseUrl, cookie, '/api/open', { alias: 'docker1', kind: 'files', path: '/srv/app' });
      assert.deepEqual(await r1.json(), { ok: true, path: '/m/docker1/app' });
      assert.deepEqual(h.openCalls, [{ kind: 'files', p: '/m/docker1/app' }]);
    } finally {
      await h.stop();
    }

    const hMissing = makeHarness({ mounted, exists: async () => false });
    const uMissing = await hMissing.start();
    try {
      const c = await authCookie(uMissing);
      const r = await postJson(uMissing, c, '/api/open', { alias: 'docker1', kind: 'files', path: '/srv/weg' });
      const data = await r.json();
      assert.equal(data.path, '/m/docker1');
      assert.ok(data.note);
      assert.deepEqual(hMissing.openCalls, [{ kind: 'files', p: '/m/docker1' }]);
    } finally {
      await hMissing.stop();
    }
  });

  it('liefert settings und collapsed', async () => {
    const h = makeHarness({ initialState: SETTINGS_STATE() });
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const res = await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } });
      const data = await res.json();
      assert.equal(data.settings.view, 'columns');
      assert.equal(data.groups.find((g) => g.name === 'Docker').collapsed, false);
    } finally {
      await h.stop();
    }
  });

  it('speichert Einstellungen und Zuklappen auch bei complete: false', async () => {
    const h = makeHarness({
      initialState: SETTINGS_STATE(),
      hostsResult: { hosts: [{ alias: 'docker1', sourceFile: 'c' }], groupHints: {}, complete: false }
    });
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const r1 = await postJson(baseUrl, cookie, '/api/settings', { theme: 'dark' });
      assert.equal(r1.status, 200);
      const b1 = await r1.json();
      assert.equal(b1.ok, true);
      assert.equal(b1.settings.theme, 'dark');
      assert.equal(h.getState().settings.theme, 'dark');
      const g1 = await (await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } })).json();
      assert.equal(g1.settings.theme, 'dark');

      const r2 = await postJson(baseUrl, cookie, '/api/groups/collapse', { name: 'Docker', collapsed: true });
      assert.equal(r2.status, 200);
      const g2 = await (await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } })).json();
      assert.equal(g2.groups.find((g) => g.name === 'Docker').collapsed, true);

      const expected = { ...SETTINGS_STATE(), settings: { view: 'columns', buttons: 'both', theme: 'dark', codeOpen: 'replace', recentLimit: 10, tray: DEFAULT_TRAY.map((e) => ({ ...e })) }, collapsed: ['Docker'], order: {}, smb: [], smbGrouped: true, passwords: [], noRemote: [], configOnly: [], presetChecked: [], persistent: [], targets: [], recent: [] };
      expected.favorites = [];
      assert.deepEqual(h.getState(), expected);
    } finally {
      await h.stop();
    }
  });

  it('lehnt ungültige Eingaben für Einstellungen und Zuklappen ab', async () => {
    const h = makeHarness({ initialState: SETTINGS_STATE() });
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const bad = await postJson(baseUrl, cookie, '/api/settings', { theme: 'blau' });
      assert.equal(bad.status, 400);
      assert.equal((await bad.json()).code, 'INVALID');
      assert.equal((await postJson(baseUrl, cookie, '/api/settings', [])).status, 400);
      assert.equal((await postJson(baseUrl, cookie, '/api/settings', { farbe: 'x' })).status, 400);
      assert.equal((await postJson(baseUrl, cookie, '/api/groups/collapse', { name: 'X', collapsed: true })).status, 404);
      assert.equal((await postJson(baseUrl, cookie, '/api/groups/collapse', { name: 'Docker', collapsed: 'ja' })).status, 400);
      assert.equal((await postJson(baseUrl, cookie, '/api/settings', { theme: 'dark' }, {})).status, 403);
    } finally {
      await h.stop();
    }
  });

  it('beantwortet Dateisystemfehler mit Code (ENOSPC) als 500 statt 400', async () => {
    const saveError = Object.assign(new Error('x'), { code: 'ENOSPC' });
    const h = makeHarness({ initialState: SETTINGS_STATE(), saveError });
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const r1 = await postJson(baseUrl, cookie, '/api/settings', { theme: 'dark' });
      assert.equal(r1.status, 500);
      assert.equal((await r1.json()).code, 'ENOSPC');
      const r2 = await postJson(baseUrl, cookie, '/api/groups/collapse', { name: 'Docker', collapsed: true });
      assert.equal(r2.status, 500);
      assert.equal((await r2.json()).code, 'ENOSPC');
      const r3 = await postJson(baseUrl, cookie, '/api/groups', { name: 'Neu' });
      assert.equal(r3.status, 500);
      assert.equal((await r3.json()).code, 'ENOSPC');
    } finally {
      await h.stop();
    }
  });

  it('meldet Speicherfehler bei Einstellungen als 500', async () => {
    const h = makeHarness({ initialState: SETTINGS_STATE(), saveError: new Error('Platte voll') });
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const res = await postJson(baseUrl, cookie, '/api/settings', { theme: 'dark' });
      assert.equal(res.status, 500);
      assert.ok((await res.json()).error);
    } finally {
      await h.stop();
    }
  });
});

const SMB_STATE = (extra = {}) => ({
  seeded: true, groups: [], hostGroup: {}, favorites: {},
  smb: [{ host: 'nas', user: 'alt', domain: 'WG' }],
  ...extra
});

async function withHarness(overrides, fn) {
  const h = makeHarness({ initialState: SMB_STATE(), ...overrides });
  const baseUrl = await h.start();
  try {
    const cookie = await authCookie(baseUrl);
    const post = (route, body, headers = { 'X-SSM': '1' }) =>
      fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body)
      });
    const get = (route) => fetch(`${baseUrl}${route}`, { headers: { Cookie: cookie } });
    await fn({ h, post, get, baseUrl, cookie });
  } finally {
    await h.stop();
  }
}

const smbErr = (code, message = 'Fehler') => Object.assign(new Error(message), { code });

describe('SMB-Routen', () => {

  it('GET /api/smb liefert leere Liste ohne Server', async () => {
    await withHarness({ initialState: SMB_STATE({ smb: [] }) }, async ({ get }) => {
      const res = await get('/api/smb');
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { servers: [] });
    });
  });

  it('GET /api/smb zeigt eingehängte Freigaben', async () => {
    const smb = {
      list: () => [{ host: 'nas', share: 'daten', mountpoint: '/g/x' }]
    };
    await withHarness({ smb }, async ({ get }) => {
      const data = await (await get('/api/smb')).json();
      assert.equal(data.servers[0].host, 'nas');
      assert.equal(data.servers[0].shares[0].name, 'daten');
      assert.equal(data.servers[0].shares[0].mounted, true);
    });
  });

  it('GET /api/smb liefert linkPath für eingehängte Freigaben', async () => {
    const smb = {
      list: () => [
        { host: 'nas', share: 'Musik', mountpoint: '/r/nas/Musik', linkPath: '/home/u/mnt/nas-Musik' },
        { host: 'nas', share: 'daten', mountpoint: '/r/nas/daten' }
      ]
    };
    await withHarness({ smb }, async ({ get }) => {
      const data = await (await get('/api/smb')).json();
      const musik = data.servers[0].shares.find((s) => s.name === 'Musik');
      const daten = data.servers[0].shares.find((s) => s.name === 'daten');
      assert.equal(musik.linkPath, '/home/u/mnt/nas-Musik');
      assert.ok(!daten.linkPath, 'daten darf kein linkPath haben');
    });
  });

  it('GET /api/smb: loaded unabhängig von eingehängten Freigaben', async () => {
    const list = () => [{ host: 'nas', share: 'incoming', mountpoint: '/g/x' }];
    await withHarness({ smb: { list } }, async ({ get }) => {
      assert.equal((await (await get('/api/smb')).json()).servers[0].loaded, false);
    });
    await withHarness({ smb: { list, isLoaded: () => true } }, async ({ get }) => {
      assert.equal((await (await get('/api/smb')).json()).servers[0].loaded, true);
    });
  });

  it('GET /api/smb scheitert nie, wenn smb.list wirft', async () => {
    const smb = { list: () => { throw new Error('kaputt'); } };
    await withHarness({ smb }, async ({ get }) => {
      const res = await get('/api/smb');
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.deepEqual(data.servers, []);
      assert.ok(data.error);
      assert.equal((await get('/api/hosts')).status, 200);
    });
  });

  it('POST /api/smb/servers legt an, lehnt Duplikate und fehlenden X-SSM ab', async () => {
    await withHarness({ initialState: SMB_STATE({ smb: [] }) }, async ({ post, get }) => {
      const ok = await post('/api/smb/servers', { host: 'nas', user: 'u' });
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { ok: true });
      assert.equal((await (await get('/api/smb')).json()).servers[0].host, 'nas');
      const dup = await post('/api/smb/servers', { host: 'NAS' });
      assert.equal(dup.status, 400);
      assert.deepEqual(await dup.json(), { error: 'SMB-Server "NAS" existiert bereits.', code: 'DUPLICATE', field: 'host' });
      // field: erstes ungültiges Feld (Host vor Benutzer vor Domain), der Text bleibt gemeinsam.
      const bad = await post('/api/smb/servers', { host: 'bad host' });
      assert.equal(bad.status, 400);
      assert.deepEqual(await bad.json(), { error: 'Ungültige SMB-Serverdaten.', code: 'INVALID', field: 'host' });
      assert.equal((await (await post('/api/smb/servers', { host: 'ok', user: 'a\nb' })).json()).field, 'user');
      assert.equal((await (await post('/api/smb/servers', { host: 'ok', domain: 'a\nb' })).json()).field, 'domain');
      assert.equal((await post('/api/smb/servers', { host: 'x' }, {})).status, 403);
    });
  });

  it('POST /api/smb/servers nimmt group/newGroup an, sonst Samba', async () => {
    await withHarness({ initialState: SMB_STATE({ smb: [] }) }, async ({ h, post }) => {
      assert.equal((await post('/api/smb/servers', { host: 'nas2', newGroup: 'Speicher' })).status, 200);
      assert.equal(h.getState().hostGroup['smb:nas2'], 'Speicher');
      assert.ok(h.getState().groups.includes('Speicher'));
      assert.equal((await post('/api/smb/servers', { host: 'nas3' })).status, 200);
      assert.equal(h.getState().hostGroup['smb:nas3'], 'Samba');
      const unknown = await post('/api/smb/servers', { host: 'nas4', group: 'Fehlt' });
      assert.equal(unknown.status, 400);
      assert.deepEqual(await unknown.json(), { error: 'Unbekannte Gruppe.', code: 'INVALID', field: 'group' });
      assert.equal(h.getState().hostGroup['smb:nas4'], undefined);
    });
  });

  it('POST /api/smb/servers/delete entfernt, ohne auszuhängen', async () => {
    await withHarness({}, async ({ h, post }) => {
      assert.equal((await post('/api/smb/servers/delete', { host: 'nas' })).status, 200);
      assert.deepEqual(h.getState().smb, []);
      assert.equal(h.smbCalls.filter((c) => c.fn === 'unmount').length, 0);
      assert.equal((await post('/api/smb/servers/delete', { host: 'nas' })).status, 404);
    });
  });

  it('R2: POST /api/smb/servers/delete lehnt ab, solange eine Freigabe des Servers eingehängt ist', async () => {
    const smb = { list: () => [{ host: 'NAS', share: 'daten', mountpoint: '/r/nas/daten' }] };
    await withHarness({ smb }, async ({ h, post }) => {
      const res = await post('/api/smb/servers/delete', { host: 'nas' });
      assert.equal(res.status, 409);
      assert.deepEqual(await res.json(), { error: 'Erst aushängen.', code: 'MOUNTED' });
      assert.equal(h.getState().smb.length, 1);
      assert.equal(h.secretCalls.filter((c) => c.fn === 'remove').length, 0);
      // Ein unbekannter Server bleibt ein 404.
      assert.equal((await post('/api/smb/servers/delete', { host: 'fremd' })).status, 404);
    });
  });

  it('POST /api/smb/servers/update ändert Host, Benutzer und Gruppe in einem Schritt', async () => {
    const initialState = SMB_STATE({ passwords: ['smb:nas'], favorites: [{ kind: 'smb', host: 'nas', share: 'daten', level: 1 }] });
    await withHarness({ initialState, secretStore: new Map([['smb:nas', 'geheim']]) }, async ({ h, post }) => {
      const res = await post('/api/smb/servers/update', { host: 'nas', newHost: 'nas2', user: 'neu', domain: 'D', newGroup: 'Speicher' });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });
      const st = h.getState();
      assert.deepEqual(st.smb, [{ host: 'nas2', user: 'neu', domain: 'D' }]);
      assert.equal(st.hostGroup['smb:nas2'], 'Speicher');
      assert.equal(st.hostGroup['smb:nas'], undefined);
      assert.ok(st.groups.includes('Speicher'));
      assert.equal(st.favorites[0].host, 'nas2');
      assert.deepEqual(st.passwords, ['smb:nas2']);
      assert.ok(h.smbCalls.some((c) => c.fn === 'forget' && c.host === 'nas'));
      assert.equal(h.secretStore.get('smb:nas2'), 'geheim');
      assert.equal(h.secretStore.has('smb:nas'), false);
    });
  });

  it('POST /api/smb/servers/update ohne Hostwechsel lässt Gruppe, Passwort und Cache unberührt', async () => {
    await withHarness({ initialState: SMB_STATE({ groups: ['Samba'], hostGroup: { 'smb:nas': 'Samba' }, passwords: ['smb:nas'] }) }, async ({ h, post }) => {
      const group = 'Samba';
      const res = await post('/api/smb/servers/update', { host: 'nas', newHost: 'NAS', user: 'x', domain: '' });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().smb, [{ host: 'NAS', user: 'x', domain: '' }]);
      assert.equal(h.getState().hostGroup['smb:nas'], group);
      assert.deepEqual(h.getState().passwords, ['smb:nas']);
      assert.equal(h.smbCalls.filter((c) => c.fn === 'forget').length, 0);
      assert.equal(h.secretCalls.length, 0);
    });
  });

  it('POST /api/smb/servers/update meldet Fehler beim Passwort-Umzug als note und entfernt das Merkzeichen', async () => {
    const initialState = SMB_STATE({ passwords: ['smb:nas'] });
    await withHarness({ initialState }, async ({ h, post }) => {
      const res = await post('/api/smb/servers/update', { host: 'nas', newHost: 'nas2', user: '', domain: '' });
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.note, 'Passwort konnte nicht übernommen werden: Kein Passwort im Schlüsselbund gefunden. Bitte neu eingeben.');
      assert.deepEqual(h.getState().passwords, []);
    });
  });

  it('POST /api/smb/servers/update lehnt eingehängte, unbekannte, doppelte und ungültige Angaben ab', async () => {
    const initialState = SMB_STATE({ smb: [{ host: 'nas', user: '', domain: '' }, { host: 'zwei', user: '', domain: '' }] });
    const mounted = { smb: { list: () => [{ host: 'NAS', share: 'daten', mountpoint: '/r/nas/daten', linkPath: '/m/x' }] } };
    await withHarness({ initialState, ...mounted }, async ({ h, post }) => {
      const res = await post('/api/smb/servers/update', { host: 'nas', newHost: 'nas2', user: '', domain: '' });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, 'MOUNTED');
      assert.equal(h.getState().smb[0].host, 'nas');
    });
    await withHarness({ initialState }, async ({ h, post }) => {
      assert.equal((await post('/api/smb/servers/update', { host: 'fehlt', newHost: 'x', user: '', domain: '' })).status, 404);
      const dup = await post('/api/smb/servers/update', { host: 'nas', newHost: 'ZWEI', user: '', domain: '' });
      assert.equal(dup.status, 400);
      assert.equal((await dup.json()).field, 'host');
      const field = async (body) => {
        const r = await post('/api/smb/servers/update', { host: 'nas', newHost: 'nas', user: '', domain: '', ...body });
        assert.equal(r.status, 400, JSON.stringify(body));
        return (await r.json()).field;
      };
      assert.equal(await field({ newHost: 'bad host' }), 'host');
      assert.equal(await field({ user: 'a b;' }), 'user');
      assert.equal(await field({ newGroup: '   ' }), 'group');
      assert.equal(await field({ group: 'Fehlt' }), 'group');
      assert.equal((await post('/api/smb/servers/update', { host: 'nas', newHost: 'x', user: '', domain: '' }, {})).status, 403);
      assert.equal(h.getState().smb[0].host, 'nas');
      assert.equal(h.smbCalls.filter((c) => c.fn === 'forget').length, 0);
    });
  });

  it('Löschen eines SMB-Servers vergisst seine Freigaben', async () => {
    const loaded = new Set();
    const smb = {
      listShares: async ({ host }) => { loaded.add(host.toLowerCase()); return ['daten']; },
      isLoaded: (host) => loaded.has(String(host).toLowerCase()),
      forget: (host) => { loaded.delete(String(host).toLowerCase()); }
    };
    await withHarness({ smb }, async ({ post, get }) => {
      await post('/api/smb/shares', { host: 'nas' });
      assert.equal((await (await get('/api/smb')).json()).servers[0].loaded, true);
      assert.equal((await post('/api/smb/servers/delete', { host: 'nas' })).status, 200);
      assert.equal((await post('/api/smb/servers', { host: 'nas' })).status, 200);
      assert.equal((await (await get('/api/smb')).json()).servers[0].loaded, false);
    });
  });

  it('Löschen eines unbekannten SMB-Servers ruft secrets.remove nicht auf', async () => {
    await withHarness({}, async ({ h, post }) => {
      assert.equal((await post('/api/smb/servers/delete', { host: 'fremd' })).status, 404);
      assert.equal(h.secretCalls.filter((c) => c.fn === 'remove').length, 0);
      assert.equal((await post('/api/smb/servers/delete', { host: 'nas' })).status, 200);
      assert.equal(h.secretCalls.filter((c) => c.fn === 'remove').length, 1);
    });
  });

  it('ordnet SMB-Fehler HTTP-Status zu', async () => {
    const table = [
      ['AUTH_REQUIRED', 401], ['AUTH_FAILED', 401], ['UNREACHABLE', 502],
      ['TIMEOUT', 504], ['MOUNT_FAILED', 502], ['INVALID', 400], ['SONST', 502]
    ];
    for (const [code, status] of table) {
      const smb = { mount: async () => { throw smbErr(code); } };
      await withHarness({ smb }, async ({ post }) => {
        // AUTH_FAILED braucht ein Passwort im Body, damit die Quelle »body« ist
        const body = code === 'AUTH_FAILED'
          ? { host: 'nas', share: 'daten', user: 'u', password: 'pw' }
          : { host: 'nas', share: 'daten' };
        const res = await post('/api/smb/mount', body);
        assert.equal(res.status, status, code);
        assert.equal((await res.json()).code, code);
      });
    }
  });

  it('mount mit unbekanntem Host: 404 ohne Aufruf', async () => {
    await withHarness({}, async ({ h, post }) => {
      const res = await post('/api/smb/mount', { host: 'fremd', share: 'daten' });
      assert.equal(res.status, 404);
      assert.equal(h.smbCalls.length, 0);
    });
  });

  it('mount speichert Benutzer, ergänzt die Domain und gibt kein Passwort zurück', async () => {
    await withHarness({}, async ({ h, post }) => {
      const res = await post('/api/smb/mount', { host: 'nas', share: 'daten', user: 'neu', password: 'geheim-pw' });
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.equal(JSON.parse(text).ok, true);
      assert.ok(!text.includes('geheim-pw'));
      assert.ok(!/"password"\s*:/.test(text));
      assert.deepEqual(h.getState().smb, [{ host: 'nas', user: 'neu', domain: 'WG' }]);
      assert.ok(!JSON.stringify(h.getState()).includes('geheim-pw'));
      assert.ok(!/"password"\s*:/.test(JSON.stringify(h.getState())));
      assert.equal(h.smbCalls.find((c) => c.fn === 'mount').password, 'geheim-pw');
    });
  });

  it('mount ohne user/domain im Body ändert den Server nicht', async () => {
    await withHarness({}, async ({ h, post }) => {
      await post('/api/smb/mount', { host: 'nas', share: 'daten' });
      // Gespeichert wird nur der Verlaufseintrag, der Server bleibt unverändert.
      assert.equal(h.getSaveCalls(), 1);
      assert.deepEqual(h.getState().smb, [{ host: 'nas', user: 'alt', domain: 'WG' }]);
    });
  });

  it('shares nutzt gespeicherte Zugangsdaten und liefert die Liste', async () => {
    await withHarness({}, async ({ h, post }) => {
      const res = await post('/api/smb/shares', { host: 'nas', password: 'pw-x' });
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.deepEqual(JSON.parse(text), { ok: true, shares: ['daten'] });
      assert.ok(!text.includes('pw-x'));
      const call = h.smbCalls.find((c) => c.fn === 'listShares');
      assert.equal(call.user, 'alt');
      assert.equal(call.domain, 'WG');
      assert.equal(call.password, 'pw-x');
      assert.equal((await post('/api/smb/shares', { host: 'fremd' })).status, 404);
    });
  });

  it('unmount reicht an smb weiter und bildet NOT_MOUNTED auf 409 ab', async () => {
    await withHarness({}, async ({ h, post }) => {
      assert.equal((await post('/api/smb/unmount', { host: 'nas', share: 'daten' })).status, 200);
      assert.equal(h.smbCalls.filter((c) => c.fn === 'unmount').length, 1);
    });
    const smb = { unmount: async () => { throw smbErr('NOT_MOUNTED'); } };
    await withHarness({ smb }, async ({ post }) => {
      const res = await post('/api/smb/unmount', { host: 'nas', share: 'daten' });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, 'NOT_MOUNTED');
    });
  });

  it('open öffnet den Mountpoint im Dateimanager oder meldet 409', async () => {
    const smb = { list: () => [{ host: 'nas', share: 'daten', mountpoint: '/g/mp' }] };
    await withHarness({ smb }, async ({ h, post }) => {
      const res = await post('/api/smb/open', { host: 'nas', share: 'DATEN' });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true, path: '/g/mp' });
      assert.deepEqual(h.openCalls, [{ kind: 'files', p: '/g/mp' }]);
      const miss = await post('/api/smb/open', { host: 'nas', share: 'andere' });
      assert.equal(miss.status, 409);
      assert.equal((await miss.json()).code, 'NOT_MOUNTED');
      assert.equal((await post('/api/smb/open', { host: 'fremd', share: 'daten' })).status, 404);
    });
  });

  it('open mit kind code startet VS Code mit dem Mountpoint', async () => {
    const smb = { list: () => [{ host: 'nas', share: 'daten', mountpoint: '/g/mp' }] };
    await withHarness({ smb }, async ({ h, post }) => {
      const res = await post('/api/smb/open', { host: 'nas', share: 'daten', kind: 'code', mode: 'add' });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true, path: '/g/mp' });
      assert.deepEqual(h.workspaceCalls, [{ folder: '/g/mp', mode: 'add' }]);
      assert.deepEqual(h.openCalls, []);
    });
  });

  it('open mit kind code nutzt ohne mode replace', async () => {
    const smb = { list: () => [{ host: 'nas', share: 'daten', mountpoint: '/g/mp' }] };
    await withHarness({ smb }, async ({ h, post }) => {
      const res = await post('/api/smb/open', { host: 'nas', share: 'daten', kind: 'code' });
      assert.equal(res.status, 200);
      assert.deepEqual(h.workspaceCalls, [{ folder: '/g/mp', mode: 'replace' }]);
    });
  });

  it('open prüft kind und mode vor jedem Start', async () => {
    const smb = { list: () => [{ host: 'nas', share: 'daten', mountpoint: '/g/mp' }] };
    await withHarness({ smb }, async ({ h, post }) => {
      const badMode = await post('/api/smb/open', { host: 'nas', share: 'daten', kind: 'code', mode: 'x' });
      assert.equal(badMode.status, 400);
      assert.equal((await badMode.json()).code, 'INVALID');
      const badKind = await post('/api/smb/open', { host: 'nas', share: 'daten', kind: 'zip' });
      assert.equal(badKind.status, 400);
      assert.equal((await badKind.json()).code, 'INVALID_KIND');
      assert.deepEqual(h.workspaceCalls, []);
      assert.deepEqual(h.openCalls, []);
    });
  });

  it('open mit kind code meldet 409 bei nicht eingehängter Freigabe', async () => {
    await withHarness({}, async ({ h, post }) => {
      const res = await post('/api/smb/open', { host: 'nas', share: 'daten', kind: 'code' });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, 'NOT_MOUNTED');
      assert.deepEqual(h.workspaceCalls, []);
    });
  });

  it('open mit kind code meldet Starterfehler als 500', async () => {
    const smb = { list: () => [{ host: 'nas', share: 'daten', mountpoint: '/g/mp' }] };
    await withHarness({ smb, workspaceError: new Error('code kaputt') }, async ({ post }) => {
      const res = await post('/api/smb/open', { host: 'nas', share: 'daten', kind: 'code' });
      assert.equal(res.status, 500);
      assert.equal((await res.json()).error, 'code kaputt');
    });
  });

  it('meldet ein Speicherproblem nach erfolgreichem Mount per note', async () => {
    await withHarness({ saveError: new Error('Platte voll') }, async ({ post }) => {
      const res = await post('/api/smb/mount', { host: 'nas', share: 'daten', user: 'neu' });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.ok, true);
      assert.equal(data.note, 'Zugangsdaten konnten nicht gespeichert werden.');
    });
  });

  it('speichert Zugangsdaten nicht, wenn die Freigabe schon eingehängt war', async () => {
    const smb = { list: () => [{ host: 'nas', share: 'daten', mountpoint: '/g/mp' }] };
    await withHarness({ smb }, async ({ h, post }) => {
      const res = await post('/api/smb/mount', { host: 'nas', share: 'daten', user: 'neu' });
      assert.equal(res.status, 200);
      assert.equal(h.getSaveCalls(), 1); // nur der Verlaufseintrag
      assert.equal(h.getState().recent.length, 1);
      assert.equal(h.getState().smb[0].user, 'alt');
    });
  });

  it('mount ohne user/domain nutzt die gespeicherten Werte', async () => {
    await withHarness({}, async ({ h, post }) => {
      const res = await post('/api/smb/mount', { host: 'nas', share: 'daten' });
      assert.equal(res.status, 200);
      const call = h.smbCalls.find((c) => c.fn === 'mount');
      assert.equal(call.user, 'alt');
      assert.equal(call.domain, 'WG');
    });
  });

  it('mount nur mit domain behält den gespeicherten Benutzer', async () => {
    await withHarness({}, async ({ h, post }) => {
      await post('/api/smb/mount', { host: 'nas', share: 'daten', domain: 'NEU' });
      assert.deepEqual(h.getState().smb, [{ host: 'nas', user: 'alt', domain: 'NEU' }]);
    });
  });

  it('shares mit AUTH_REQUIRED liefert 401', async () => {
    const smb = { listShares: async () => { throw smbErr('AUTH_REQUIRED'); } };
    await withHarness({ smb }, async ({ post }) => {
      const res = await post('/api/smb/shares', { host: 'nas' });
      assert.equal(res.status, 401);
      assert.equal((await res.json()).code, 'AUTH_REQUIRED');
    });
  });

  it('weist falsche Typen für host und password ab', async () => {
    await withHarness({}, async ({ h, post }) => {
      assert.equal((await post('/api/smb/mount', { host: 123, share: 'daten' })).status, 404);
      const res = await post('/api/smb/mount', { host: 'nas', share: 'daten', password: 123 });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).code, 'INVALID');
      const res2 = await post('/api/smb/shares', { host: 'nas', password: 123 });
      assert.equal(res2.status, 400);
      assert.equal(h.smbCalls.length, 0);
    });
  });

});

describe('JSON-Fehlertext', () => {
  it('zitiert bei ungültigem JSON den Body nicht', async () => {
    const h = makeHarness();
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const res = await fetch(`${baseUrl}/api/smb/mount`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-SSM': '1' },
        body: '{"password":geheim-pw}'
      });
      assert.equal(res.status, 400);
      const text = await res.text();
      assert.ok(!text.includes('geheim-pw'));
      assert.equal(JSON.parse(text).error, 'Ungültiges JSON.');
    } finally {
      await h.stop();
    }
  });
});

describe('SMB-Server in der Serverliste', () => {
  const NAS = { host: 'nas.local', user: '', domain: '' };
  const state = (extra = {}) => ({
    seeded: true, groups: ['Docker'], hostGroup: { docker1: 'Docker' }, favorites: {}, smb: [NAS], ...extra
  });

  async function setup(overrides = {}) {
    const h = makeHarness({ initialState: state(), ...overrides });
    const baseUrl = await h.start();
    const cookie = await authCookie(baseUrl);
    const post = (route, body, headers = { 'X-SSM': '1' }) =>
      fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body)
      });
    const get = (route) => fetch(`${baseUrl}${route}`, { headers: { Cookie: cookie } });
    return { h, post, get };
  }

  const samba = (view) => view.groups.find((g) => g.name === 'Samba');

  it('GET /api/hosts liefert SMB-Server in der Gruppe Samba und speichert die Migration einmalig', async () => {
    const { h, get } = await setup();
    try {
      const view = await (await get('/api/hosts')).json();
      assert.deepEqual(samba(view).hosts, [{
        kind: 'smb-server', alias: 'smb:nas.local', host: 'nas.local', domain: '', hostName: 'nas.local', group: 'Samba',
        mounted: false, mountedCount: 0, hasPassword: false, pinned: false
      }]);
      assert.equal(h.getState().smbGrouped, true);
      assert.equal(h.getState().hostGroup['smb:nas.local'], 'Samba');
      const saves = h.getSaveCalls();
      assert.equal(saves, 1);
      await get('/api/hosts');
      assert.equal(h.getSaveCalls(), saves);
    } finally {
      await h.stop();
    }
  });

  it('zählt eingehängte Freigaben und übersteht einen Fehler von smb.list', async () => {
    const mountedSmb = { list: () => [{ host: 'NAS.local', share: 'a', mountpoint: '/g/a' }] };
    const a = await setup({ smb: mountedSmb });
    try {
      const host = samba(await (await a.get('/api/hosts')).json()).hosts[0];
      assert.equal(host.mounted, true);
      assert.equal(host.mountedCount, 1);
    } finally {
      await a.h.stop();
    }
    const b = await setup({ smb: { list: () => { throw new Error('kaputt'); } } });
    try {
      const res = await b.get('/api/hosts');
      assert.equal(res.status, 200);
      const view = await res.json();
      assert.ok(view.groups.find((g) => g.name === 'Docker'));
      assert.equal(samba(view).hosts[0].mounted, false);
    } finally {
      await b.h.stop();
    }
  });

  it('zeigt SMB-Server auch bei unvollständiger SSH-Konfiguration', async () => {
    const { h, get } = await setup({ hostsResult: { hosts: [], groupHints: {}, complete: false } });
    try {
      const view = await (await get('/api/hosts')).json();
      assert.equal(view.complete, false);
      assert.equal(samba(view).hosts[0].alias, 'smb:nas.local');
      assert.equal(h.getState().smbGrouped, true);
      assert.equal(h.getState().hostGroup.docker1, 'Docker');
    } finally {
      await h.stop();
    }
  });

  it('liefert die Serverliste auch wenn das Speichern scheitert', async () => {
    const { h, get } = await setup({ saveError: new Error('Platte voll') });
    try {
      const res = await get('/api/hosts');
      assert.equal(res.status, 200);
      const view = await res.json();
      assert.ok(view.groups.find((g) => g.name === 'Docker'));
      assert.equal(samba(view).hosts[0].alias, 'smb:nas.local');
    } finally {
      await h.stop();
    }
  });

  it('POST /api/layout kennt SMB-Schlüssel und ignoriert unbekannte', async () => {
    const { h, post } = await setup();
    try {
      const ok = await post('/api/layout', {
        groups: [{ name: 'Docker', hosts: ['docker1', 'smb:nas.local', 'smb:x.local'] }, { name: '', hosts: [] }]
      });
      assert.equal(ok.status, 200);
      assert.equal(h.getState().hostGroup['smb:nas.local'], 'Docker');
      assert.equal('smb:x.local' in h.getState().hostGroup, false);
      // Erneutes Layout mit denselben Gruppen: weiterhin 200.
      const stale = await post('/api/layout', {
        groups: [{ name: 'Docker', hosts: ['docker1', 'smb:nas.local'] }, { name: '', hosts: [] }]
      });
      assert.equal(stale.status, 200);
    } finally {
      await h.stop();
    }
  });

  it('POST /api/layout nach der Migration mit leerer Samba-Gruppe liefert 200', async () => {
    const { h, post, get } = await setup();
    try {
      await get('/api/hosts');
      await post('/api/layout', {
        groups: [{ name: 'Docker', hosts: ['docker1', 'smb:nas.local'] }, { name: 'Samba', hosts: [] }, { name: '', hosts: [] }]
      });
      const res = await post('/api/layout', {
        groups: [{ name: 'Docker', hosts: ['docker1', 'smb:nas.local'] }, { name: '', hosts: [] }]
      });
      assert.equal(res.status, 200);
    } finally {
      await h.stop();
    }
  });

  it('POST /api/settings lehnt das entfallene mountedView ab', async () => {
    const { h, post } = await setup();
    try {
      const bad = await post('/api/settings', { mountedView: 'single' });
      assert.equal(bad.status, 400);
      assert.equal((await bad.json()).code, 'INVALID');
    } finally {
      await h.stop();
    }
  });
});

describe('Schlüsselbund-Verdrahtung', () => {
  it('neue Passwort-Routen verlangen X-SSM, JSON und Host', async () => {
    await withHarness({}, async ({ post, baseUrl, cookie }) => {
      const routes = ['/api/smb/password', '/api/smb/password/delete', '/api/hosts/password', '/api/hosts/password/delete'];
      for (const route of routes) {
        // Ohne X-SSM → 403
        assert.equal((await post(route, {}, {})).status, 403, `${route} ohne X-SSM`);
        // Falscher Content-Type → 403 (Guard lehnt ab)
        const badCt = await fetch(`${baseUrl}${route}`, {
          method: 'POST',
          headers: { Cookie: cookie, 'X-SSM': '1', 'Content-Type': 'text/plain' },
          body: 'kein json'
        });
        assert.equal(badCt.status, 403, `${route} mit falschem Content-Type`);
        // Falscher Host-Header → 403
        const u = new URL(baseUrl);
        const badHost = await new Promise((resolve, reject) => {
          const req = http.request({
            hostname: u.hostname,
            port: u.port,
            path: route,
            method: 'POST',
            headers: {
              Host: 'evil.local:1234',
              Cookie: cookie,
              'X-SSM': '1',
              'Content-Type': 'application/json'
            }
          }, (res) => resolve(res.statusCode));
          req.on('error', reject);
          req.end('{}');
        });
        assert.equal(badHost, 403, `${route} mit falschem Host`);
      }
    });
  });

  it('GET /api/hosts und /api/smb liefern hasPassword aus state.passwords', async () => {
    const initialState = SMB_STATE({ passwords: ['docker1', 'smb:nas'] });
    await withHarness({ initialState }, async ({ get }) => {
      const hosts = await (await get('/api/hosts')).json();
      const ssh = hosts.groups.flatMap((g) => g.hosts).find((h) => h.alias === 'docker1');
      assert.equal(ssh.hasPassword, true);
      const smbHost = hosts.groups.flatMap((g) => g.hosts).find((h) => h.host === 'nas');
      assert.equal(smbHost.hasPassword, true);

      const smb = await (await get('/api/smb')).json();
      assert.equal(smb.servers[0].hasPassword, true);
    });
  });

  it('smb/password speichert, setzt das Merkzeichen und aktualisiert Benutzer/Domain', async () => {
    await withHarness({}, async ({ h, post }) => {
      const res = await post('/api/smb/password', { host: 'nas', password: 'geheim', user: 'neu', domain: 'NEU' });
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.ok(!text.includes('geheim'), 'Passwort darf nicht in der Antwort stehen');
      // Schlüsselbund-Einträge
      assert.equal(h.secretStore.get('smb:nas'), 'geheim');
      assert.ok(h.secretCalls.some((c) => c.fn === 'set' && c.kind === 'smb'));
      // Merkzeichen gesetzt
      assert.ok(h.getState().passwords.includes('smb:nas'));
      // Benutzer/Domain aktualisiert
      assert.equal(h.getState().smb[0].user, 'neu');
      assert.equal(h.getState().smb[0].domain, 'NEU');
    });
  });

  it('smb/password ohne Benutzer bei gesetztem Passwort → 400', async () => {
    const initialState = SMB_STATE();
    initialState.smb = [{ host: 'nas', user: '', domain: '' }];
    await withHarness({ initialState }, async ({ h, post }) => {
      const res = await post('/api/smb/password', { host: 'nas', password: 'geheim' });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).code, 'INVALID');
      assert.equal(h.secretCalls.length, 0, 'Kein Schlüsselbund-Zugriff');
    });
  });

  it('smb/password/delete entfernt Eintrag und Merkzeichen', async () => {
    const initialState = SMB_STATE({ passwords: ['smb:nas'] });
    const secretStore = new Map([['smb:nas', 'geheim']]);
    await withHarness({ initialState, secretStore }, async ({ h, post }) => {
      const res = await post('/api/smb/password/delete', { host: 'nas' });
      assert.equal(res.status, 200);
      assert.ok(!h.getState().passwords.includes('smb:nas'));
      assert.ok(h.secretCalls.some((c) => c.fn === 'remove' && c.kind === 'smb'));
      assert.equal(h.secretStore.has('smb:nas'), false);
    });
  });

  it('smb/password/delete bei Schlüsselbund-Fehler: Merkzeichen trotzdem gelöscht', async () => {
    const initialState = SMB_STATE({ passwords: ['smb:nas'] });
    const err = Object.assign(new Error('Schlüsselbund-Fehler.'), { code: 'KEYRING_FAILED' });
    await withHarness({ initialState, secretsRemoveError: err }, async ({ h, post }) => {
      const res = await post('/api/smb/password/delete', { host: 'nas' });
      // Fehlerantwort, aber Merkzeichen gelöscht
      assert.equal(res.status, 502);
      assert.ok(!h.getState().passwords.includes('smb:nas'));
    });
  });

  it('hosts/password speichert für Aliase, 404 für Unbekannte', async () => {
    await withHarness({}, async ({ h, post }) => {
      const ok = await post('/api/hosts/password', { alias: 'docker1', password: 'ssh-pw' });
      assert.equal(ok.status, 200);
      const text = await ok.text();
      assert.ok(!text.includes('ssh-pw'));
      assert.equal(h.secretStore.get('ssh:docker1'), 'ssh-pw');
      assert.ok(h.getState().passwords.includes('docker1'));

      const nf = await post('/api/hosts/password', { alias: 'gibtsnicht', password: 'x' });
      assert.equal(nf.status, 404);
    });
  });

  it('hosts/password/delete entfernt Eintrag und Merkzeichen, 404 für Unbekannte', async () => {
    const initialState = SMB_STATE({ passwords: ['docker1'] });
    const secretStore = new Map([['ssh:docker1', 'ssh-pw']]);
    await withHarness({ initialState, secretStore }, async ({ h, post }) => {
      const ok = await post('/api/hosts/password/delete', { alias: 'docker1' });
      assert.equal(ok.status, 200);
      assert.ok(!h.getState().passwords.includes('docker1'));
      assert.equal(h.secretStore.has('ssh:docker1'), false);

      const nf = await post('/api/hosts/password/delete', { alias: 'gibtsnicht' });
      assert.equal(nf.status, 404);
    });
  });

  it('servers/delete entfernt auch den Schlüsselbund-Eintrag', async () => {
    const initialState = SMB_STATE({ passwords: ['smb:nas'] });
    const secretStore = new Map([['smb:nas', 'geheim']]);
    await withHarness({ initialState, secretStore }, async ({ h, post }) => {
      const res = await post('/api/smb/servers/delete', { host: 'nas' });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().smb, []);
      assert.ok(!h.getState().passwords.includes('smb:nas'));
      assert.ok(h.secretCalls.some((c) => c.fn === 'remove' && c.kind === 'smb'));
      assert.equal(h.secretStore.has('smb:nas'), false);
    });
  });

  it('smb/mount ohne Body-Passwort und mit Merkzeichen nutzt den Schlüsselbund', async () => {
    const initialState = SMB_STATE({ passwords: ['smb:nas'] });
    const secretStore = new Map([['smb:nas', 'schluessel']]);
    await withHarness({ initialState, secretStore }, async ({ h, post }) => {
      const res = await post('/api/smb/mount', { host: 'nas', share: 'daten' });
      assert.equal(res.status, 200);
      const call = h.smbCalls.find((c) => c.fn === 'mount');
      assert.equal(call.password, 'schluessel');
      assert.equal(call.user, 'alt');
      assert.equal(call.domain, 'WG');
      assert.ok(h.secretCalls.some((c) => c.fn === 'get'));
      // Passwort nie in der Antwort
      const text = JSON.stringify(await res.clone().json());
      assert.ok(!text.includes('schluessel'));
    });
  });

  it('smb/mount ohne Merkzeichen fragt den Schlüsselbund nicht', async () => {
    await withHarness({}, async ({ h, post }) => {
      const res = await post('/api/smb/mount', { host: 'nas', share: 'daten' });
      assert.equal(res.status, 200);
      assert.equal(h.secretCalls.length, 0, 'Kein Schlüsselbund-Zugriff ohne Merkzeichen');
      const call = h.smbCalls.find((c) => c.fn === 'mount');
      assert.equal(call.password, undefined, 'Gast-Mount ohne Passwort');
    });
  });

  it('smb/mount mit Body-Passwort speichert nur bei save:true', async () => {
    // Ohne save: kein Speichern
    await withHarness({}, async ({ h, post }) => {
      await post('/api/smb/mount', { host: 'nas', share: 'daten', user: 'u', password: 'pw' });
      assert.ok(!h.secretCalls.some((c) => c.fn === 'set'));
      assert.ok(!h.getState().passwords.includes('smb:nas'));
    });
    // Mit save: true
    await withHarness({}, async ({ h, post }) => {
      const res = await post('/api/smb/mount', { host: 'nas', share: 'daten', user: 'u', password: 'pw', save: true });
      assert.equal(res.status, 200);
      assert.ok(h.secretCalls.some((c) => c.fn === 'set' && c.password === 'pw'));
      assert.ok(h.getState().passwords.includes('smb:nas'));
      assert.equal(h.secretStore.get('smb:nas'), 'pw');
    });
  });

  it('smb/mount speichert Benutzer/Domain auch ohne save', async () => {
    await withHarness({}, async ({ h, post }) => {
      await post('/api/smb/mount', { host: 'nas', share: 'daten', user: 'neu', domain: 'NEU' });
      assert.equal(h.getState().smb[0].user, 'neu');
      assert.equal(h.getState().smb[0].domain, 'NEU');
      // Die tatsächlich benutzten Zugangsdaten stimmen mit den gemerkten überein
      const call = h.smbCalls.find((c) => c.fn === 'mount');
      assert.equal(call.user, 'neu');
      assert.equal(call.domain, 'NEU');
      // Kein Passwort-Speichern
      assert.ok(!h.secretCalls.some((c) => c.fn === 'set'));
    });
  });

  it('smb/shares merkt Benutzer/Domain nach Erfolg', async () => {
    await withHarness({}, async ({ h, post }) => {
      const res = await post('/api/smb/shares', { host: 'nas', user: 'neu', domain: 'NEU', password: 'pw' });
      assert.equal(res.status, 200);
      assert.equal(h.getState().smb[0].user, 'neu');
      assert.equal(h.getState().smb[0].domain, 'NEU');
    });
  });

  it('smb/shares speichert Passwort bei save:true', async () => {
    await withHarness({}, async ({ h, post }) => {
      const res = await post('/api/smb/shares', { host: 'nas', user: 'u', password: 'pw', save: true });
      assert.equal(res.status, 200);
      assert.ok(h.secretCalls.some((c) => c.fn === 'set' && c.password === 'pw'));
      assert.ok(h.getState().passwords.includes('smb:nas'));
    });
  });

  it('smb/mount speichert nicht bei bereits eingehängter Freigabe', async () => {
    const smb = { list: () => [{ host: 'nas', share: 'daten', mountpoint: '/g/mp' }] };
    await withHarness({ smb }, async ({ h, post }) => {
      const res = await post('/api/smb/mount', { host: 'nas', share: 'daten', user: 'u', password: 'pw', save: true });
      assert.equal(res.status, 200);
      assert.ok(!h.secretCalls.some((c) => c.fn === 'set'), 'Kein Speichern bei bereits eingehängter Freigabe');
      assert.ok(!(h.getState().passwords ?? []).includes('smb:nas'));
    });
  });

  it('mount (SSH) speichert nicht bei bereits eingehängtem Host', async () => {
    await withHarness({ mounted: [{ alias: 'docker1', remotePath: '/', mountpoint: '/m/docker1' }] }, async ({ h, post }) => {
      const res = await post('/api/mount', { alias: 'docker1', password: 'pw', save: true });
      assert.equal(res.status, 200);
      assert.ok(!h.secretCalls.some((c) => c.fn === 'set'), 'Kein Speichern bei bereits eingehängtem Host');
      assert.ok(!(h.getState().passwords ?? []).includes('docker1'));
    });
  });

  it('smb/mount mit abgelehntem Schlüsselbund-Passwort → 401 mit Hinweis', async () => {
    const initialState = SMB_STATE({ passwords: ['smb:nas'] });
    const secretStore = new Map([['smb:nas', 'falsch']]);
    const smb = { mount: async () => { throw smbErr('AUTH_FAILED', 'Anmeldung fehlgeschlagen.'); } };
    await withHarness({ initialState, secretStore, smb }, async ({ post }) => {
      const res = await post('/api/smb/mount', { host: 'nas', share: 'daten' });
      assert.equal(res.status, 401);
      const data = await res.json();
      assert.equal(data.code, 'AUTH_FAILED');
      assert.ok(data.error.includes('Gespeichertes Passwort wurde abgelehnt'));
    });
  });

  it('smb/mount mit werfendem secrets.get → 401 AUTH_REQUIRED', async () => {
    const initialState = SMB_STATE({ passwords: ['smb:nas'] });
    const getError = Object.assign(new Error('Schlüsselbund-Fehler.'), { code: 'KEYRING_FAILED' });
    await withHarness({ initialState, secretsGetError: getError }, async ({ post }) => {
      const res = await post('/api/smb/mount', { host: 'nas', share: 'daten' });
      assert.equal(res.status, 401);
      const data = await res.json();
      assert.equal(data.code, 'AUTH_REQUIRED');
      assert.ok(data.error.includes('Schlüsselbund nicht erreichbar'));
    });
  });

  it('smb/mount bei fehlgeschlagenem Speichern → 200 mit note', async () => {
    const setError = Object.assign(new Error('Schlüsselbund-Fehler.'), { code: 'KEYRING_FAILED' });
    await withHarness({ secretsSetError: setError }, async ({ post }) => {
      const res = await post('/api/smb/mount', { host: 'nas', share: 'daten', user: 'u', password: 'pw', save: true });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.ok, true);
      assert.ok(data.note.includes('Passwort konnte nicht gespeichert werden'));
      assert.ok(!data.note.includes('stderr'), 'Kein stderr in der Meldung');
    });
  });

  it('mount (SSH) nutzt den Schlüsselbund nur bei Merkzeichen und reicht das Passwort weiter', async () => {
    // Ohne Merkzeichen: kein Schlüsselbund
    await withHarness({}, async ({ h, post }) => {
      const res = await post('/api/mount', { alias: 'docker1' });
      assert.equal(res.status, 200);
      assert.equal(h.secretCalls.length, 0);
      assert.deepEqual(h.mountCalls, ['docker1']);
    });
    // Mit Merkzeichen: Schlüsselbund-Passwort wird an mounts.mount durchgereicht
    const initialState = SMB_STATE({ passwords: ['docker1'] });
    const secretStore = new Map([['ssh:docker1', 'ssh-pw']]);
    await withHarness({ initialState, secretStore }, async ({ h, post }) => {
      const res = await post('/api/mount', { alias: 'docker1' });
      assert.equal(res.status, 200);
      assert.ok(h.secretCalls.some((c) => c.fn === 'get' && c.kind === 'ssh'));
      assert.deepEqual(h.mountCalls, [{ mount: 'docker1', password: 'ssh-pw' }]);
      // Passwort nie in der Antwort
      assert.ok(!(await res.clone().text()).includes('ssh-pw'));
    });
  });

  it('mount (SSH) mit Body-Passwort speichert bei save:true', async () => {
    await withHarness({}, async ({ h, post }) => {
      const res = await post('/api/mount', { alias: 'docker1', password: 'body-pw', save: true });
      assert.equal(res.status, 200);
      assert.deepEqual(h.mountCalls, [{ mount: 'docker1', password: 'body-pw' }]);
      assert.ok(h.secretCalls.some((c) => c.fn === 'set' && c.kind === 'ssh' && c.password === 'body-pw'));
      assert.ok(h.getState().passwords.includes('docker1'));
    });
    // Ohne save: kein Speichern
    await withHarness({}, async ({ h, post }) => {
      await post('/api/mount', { alias: 'docker1', password: 'body-pw' });
      assert.ok(!h.secretCalls.some((c) => c.fn === 'set'));
    });
  });

  it('mount (SSH) mit ungültigem Passwort → 400 ohne mounts.mount', async () => {
    await withHarness({}, async ({ h, post }) => {
      const res = await post('/api/mount', { alias: 'docker1', password: 'a\nb' });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).code, 'INVALID');
      assert.equal(h.mountCalls.length, 0);
    });
  });

  it('mount (SSH) mit abgelehntem Schlüsselbund-Passwort → 401 AUTH_FAILED', async () => {
    const initialState = SMB_STATE({ passwords: ['docker1'] });
    const secretStore = new Map([['ssh:docker1', 'falsch']]);
    const mountError = Object.assign(new Error('Anmeldung fehlgeschlagen.'), { code: 'AUTH_FAILED' });
    await withHarness({ initialState, secretStore, mountError }, async ({ post }) => {
      const res = await post('/api/mount', { alias: 'docker1' });
      assert.equal(res.status, 401);
      const data = await res.json();
      assert.equal(data.code, 'AUTH_FAILED');
      assert.ok(data.error.includes('Gespeichertes Passwort wurde abgelehnt'));
    });
  });

  it('mount (SSH) mit werfendem secrets.get → 401 AUTH_REQUIRED', async () => {
    const initialState = SMB_STATE({ passwords: ['docker1'] });
    const getError = Object.assign(new Error('x'), { code: 'KEYRING_FAILED' });
    await withHarness({ initialState, secretsGetError: getError }, async ({ post }) => {
      const res = await post('/api/mount', { alias: 'docker1' });
      assert.equal(res.status, 401);
      const data = await res.json();
      assert.equal(data.code, 'AUTH_REQUIRED');
      assert.ok(data.error.includes('Schlüsselbund nicht erreichbar'));
    });
  });

  it('NOT_INSTALLED → 503, BUSY (SMB) → 409, KEYRING_FAILED → 502', async () => {
    for (const [code, status] of [['NOT_INSTALLED', 503], ['BUSY', 409], ['KEYRING_FAILED', 502], ['NO_KEYRING', 503]]) {
      const smb = { mount: async () => { throw smbErr(code); } };
      await withHarness({ smb }, async ({ post }) => {
        const res = await post('/api/smb/mount', { host: 'nas', share: 'daten' });
        assert.equal(res.status, status, code);
        assert.equal((await res.json()).code, code);
      });
    }
  });

  it('fehlendes Programm (echter Fehler aus dem Modul) → 503', async () => {
    const enoent = async () => ({ code: null, signal: null, stdout: '', stderr: '', timedOut: false, spawnError: 'ENOENT' });
    const err = await createSmb({ base: '/b', mountRoot: '/r', probe: async () => true, run: enoent })
      .listShares({ host: 'nas' }).catch((e) => e);
    await withHarness({ smb: { listShares: async () => { throw err; } } }, async ({ post }) => {
      const res = await post('/api/smb/shares', { host: 'nas' });
      assert.equal(res.status, 503);
      assert.equal((await res.json()).code, 'NOT_INSTALLED');
    });
  });

  it('smb/unmount reicht lazy durch', async () => {
    await withHarness({}, async ({ h, post }) => {
      await post('/api/smb/unmount', { host: 'nas', share: 'daten', lazy: true });
      const call = h.smbCalls.find((c) => c.fn === 'unmount');
      assert.equal(call.lazy, true);

      await post('/api/smb/unmount', { host: 'nas', share: 'daten' });
      const call2 = h.smbCalls.filter((c) => c.fn === 'unmount')[1];
      assert.equal(call2.lazy, false);
    });
  });

  it('Antworten enthalten nie das Passwort', async () => {
    const pw = 'topsecret-123-pw';
    await withHarness({}, async ({ post }) => {
      for (const [route, body] of [
        ['/api/smb/password', { host: 'nas', password: pw, user: 'u' }],
        ['/api/smb/mount', { host: 'nas', share: 'daten', user: 'u', password: pw }],
        ['/api/smb/shares', { host: 'nas', password: pw }],
        ['/api/hosts/password', { alias: 'docker1', password: pw }],
        ['/api/mount', { alias: 'docker1', password: pw }]
      ]) {
        const res = await post(route, body);
        const text = await res.text();
        assert.ok(!text.includes(pw), `${route} darf das Passwort nicht enthalten`);
      }
    });
  });
});

describe('Favoriten und Verlauf', () => {
  const NAS = { host: 'nas.local', user: '', domain: '' };
  const FIXED = new Date('2026-11-28T10:00:00.000Z');
  const state = (extra = {}) => ({
    seeded: true, groups: ['Docker'], hostGroup: { docker1: 'Docker' }, favorites: [], smb: [NAS], ...extra
  });

  async function setup(overrides = {}) {
    const h = makeHarness({ initialState: state(), deps: { now: () => FIXED }, ...overrides });
    const baseUrl = await h.start();
    const cookie = await authCookie(baseUrl);
    const post = (route, body, headers = { 'X-SSM': '1' }) =>
      fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body)
      });
    const get = (route) => fetch(`${baseUrl}${route}`, { headers: { Cookie: cookie } });
    return { h, post, get, baseUrl, cookie };
  }

  it('neue Favoriten- und Verlaufsrouten verlangen X-SSM, JSON und Host', async () => {
    const { h, post, baseUrl, cookie } = await setup();
    try {
      for (const route of ['/api/favorites', '/api/favorites/order', '/api/recent/delete']) {
        assert.equal((await post(route, {}, {})).status, 403, `${route} ohne X-SSM`);
        const badCt = await fetch(`${baseUrl}${route}`, {
          method: 'POST',
          headers: { Cookie: cookie, 'X-SSM': '1', 'Content-Type': 'text/plain' },
          body: 'kein json'
        });
        assert.equal(badCt.status, 403, `${route} mit falschem Content-Type`);
        const u = new URL(baseUrl);
        const badHost = await new Promise((resolve, reject) => {
          const req = http.request({
            hostname: u.hostname,
            port: u.port,
            path: route,
            method: 'POST',
            headers: { Host: 'evil.local:1234', Cookie: cookie, 'X-SSM': '1', 'Content-Type': 'application/json' }
          }, (res) => resolve(res.statusCode));
          req.on('error', reject);
          req.end('{}');
        });
        assert.equal(badHost, 403, `${route} mit falschem Host`);
      }
    } finally {
      await h.stop();
    }
  });

  it('POST /api/favorites setzt Stufen in kanonischer Schreibweise', async () => {
    const { h, post } = await setup();
    try {
      let res = await post('/api/favorites', { entry: { kind: 'ssh', alias: 'DOCKER1', path: '/srv' }, level: 1 });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });
      assert.deepEqual(h.getState().favorites, [{ kind: 'ssh', alias: 'docker1', path: '/srv', level: 1 }]);

      res = await post('/api/favorites', { entry: { kind: 'smb', host: 'NAS.local' }, level: 1 });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().favorites.at(-1), { kind: 'smb', host: 'nas.local', level: 1 });

      res = await post('/api/favorites', { entry: { kind: 'smb', host: 'nas.local', share: 'Filme' }, level: 2 });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().favorites.at(-1), { kind: 'smb', host: 'nas.local', share: 'Filme', level: 2 });

      res = await post('/api/favorites', { entry: { kind: 'ssh', alias: 'docker1', path: '/srv' }, level: 0 });
      assert.equal(res.status, 200);
      assert.equal(h.getState().favorites.some((e) => e.alias === 'docker1'), false);
    } finally {
      await h.stop();
    }
  });

  it('POST /api/favorites prüft Stufe und Eintrag vor dem Zugriff auf das Ziel', async () => {
    const { h, post } = await setup();
    try {
      const expectStatus = async (body, status, code) => {
        const res = await post('/api/favorites', body);
        assert.equal(res.status, status, JSON.stringify(body));
        if (code) assert.equal((await res.json()).code, code);
      };
      await expectStatus({ entry: { kind: 'ssh', alias: 'docker1' }, level: 2 }, 400, 'INVALID');
      await expectStatus({ entry: { kind: 'smb', host: 'nas.local' }, level: 2 }, 400, 'INVALID');
      await expectStatus({ entry: { kind: 'ssh', alias: 'docker1', path: 'C:\\x' }, level: 2 }, 400, 'INVALID');
      await expectStatus({ entry: { kind: 'ssh', alias: 'gibtsnicht' }, level: 2 }, 400, 'INVALID');
      await expectStatus({ entry: { kind: 'ssh', alias: 'gibtsnicht' }, level: 9 }, 400, 'INVALID');
      await expectStatus({ entry: { kind: 'ssh', alias: 'docker1' }, level: '1' }, 400, 'INVALID');
      await expectStatus({ entry: { kind: 'foo' }, level: 1 }, 400, 'INVALID');
      await expectStatus({ entry: { kind: 'ssh', alias: 'gibtsnicht' }, level: 1 }, 404);
      await expectStatus({ entry: { kind: 'smb', host: 'fremd' }, level: 1 }, 404, 'UNKNOWN_SERVER');
      await expectStatus({ entry: { kind: 'smb', host: 'fremd', share: 'x' }, level: 2 }, 404, 'UNKNOWN_SERVER');
      assert.deepEqual(h.getState().favorites, []);
    } finally {
      await h.stop();
    }
  });

  it('POST /api/favorites bei unvollständiger SSH-Konfiguration', async () => {
    const hostsResult = { hosts: [{ alias: 'docker1', hostName: '10.0.0.1', sourceFile: 'c' }], groupHints: {}, complete: false };
    const { h, post } = await setup({ hostsResult });
    try {
      const ssh = await post('/api/favorites', { entry: { kind: 'ssh', alias: 'docker1' }, level: 1 });
      assert.equal(ssh.status, 409);
      assert.equal((await ssh.json()).code, 'CONFIG_INCOMPLETE');
      const smb = await post('/api/favorites', { entry: { kind: 'smb', host: 'nas.local' }, level: 1 });
      assert.equal(smb.status, 200);
    } finally {
      await h.stop();
    }
  });

  it('POST /api/favorites/order übernimmt Permutation, 409 bei anderer Menge', async () => {
    const a = { kind: 'ssh', alias: 'docker1', level: 1 };
    const b = { kind: 'smb', host: 'nas.local', level: 1 };
    const { h, post } = await setup({ initialState: state({ favorites: [a, b] }) });
    try {
      let res = await post('/api/favorites/order', { entries: [b, a] });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().favorites, [b, a]);

      res = await post('/api/favorites/order', { entries: [a] });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, 'FAVORITES_STALE');
      assert.deepEqual(h.getState().favorites, [b, a]);

      res = await post('/api/favorites/order', { entries: 'x' });
      assert.equal(res.status, 400);
    } finally {
      await h.stop();
    }
  });

  it('POST /api/recent/delete entfernt einzeln und alles', async () => {
    const recent = [
      { kind: 'ssh', alias: 'docker1', at: '2026-11-28T09:00:00.000Z' },
      { kind: 'smb', host: 'nas.local', share: 'Filme', at: '2026-11-28T08:00:00.000Z' }
    ];
    const { h, post } = await setup({ initialState: state({ recent }) });
    try {
      let res = await post('/api/recent/delete', { entry: { kind: 'ssh', alias: 'DOCKER1' } });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().recent, [recent[1]]);

      res = await post('/api/recent/delete', { entry: { kind: 'ssh', alias: 'unbekannt' } });
      assert.equal(res.status, 200);
      assert.equal(h.getState().recent.length, 1);

      res = await post('/api/recent/delete', { all: true });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().recent, []);

      res = await post('/api/recent/delete', { entry: { kind: 'x' } });
      assert.equal(res.status, 400);
    } finally {
      await h.stop();
    }
  });

  it('GET /api/hosts liefert favorites statt pinned', async () => {
    const favorites = [{ kind: 'ssh', alias: 'docker1', level: 1 }];
    const recent = [{ kind: 'smb', host: 'nas.local', share: 'Filme', at: '2026-11-28T08:00:00.000Z' }];
    const { h, get } = await setup({ initialState: state({ favorites, recent }) });
    try {
      const view = await (await get('/api/hosts')).json();
      assert.deepEqual(view.favorites, favorites);
      assert.equal(Object.hasOwn(view, 'pinned'), false);
      assert.deepEqual(view.recent, recent);
    } finally {
      await h.stop();
    }
  });

  it('erfolgreiches Einhängen zeichnet den Verlauf auf', async () => {
    const at = FIXED.toISOString();
    const { h, post } = await setup();
    try {
      assert.equal((await post('/api/mount', { alias: 'docker1' })).status, 200);
      assert.deepEqual(h.getState().recent, [{ kind: 'ssh', alias: 'docker1', at }]);

      assert.equal((await post('/api/smb/mount', { host: 'NAS.local', share: 'Filme' })).status, 200);
      assert.deepEqual(h.getState().recent[0], { kind: 'smb', host: 'nas.local', share: 'Filme', at });
      assert.equal(h.getState().recent.length, 2);
    } finally {
      await h.stop();
    }
  });

  it('bereits eingehängt zählt ebenfalls für den Verlauf', async () => {
    const mounted = [{ alias: 'docker1', mountpoint: '/m/docker1' }];
    const { h, post } = await setup({ mounted });
    try {
      assert.equal((await post('/api/mount', { alias: 'docker1' })).status, 200);
      assert.equal(h.getState().recent.length, 1);
    } finally {
      await h.stop();
    }
  });

  it('bereits eingehängte SMB-Freigabe zählt ebenfalls für den Verlauf', async () => {
    const smb = { list: () => [{ host: 'nas.local', share: 'Filme', mountpoint: '/g/mp' }] };
    const { h, post } = await setup({ smb });
    try {
      assert.equal((await post('/api/smb/mount', { host: 'nas.local', share: 'Filme' })).status, 200);
      assert.deepEqual(h.getState().recent.map(({ kind, host, share }) => ({ kind, host, share })), [
        { kind: 'smb', host: 'nas.local', share: 'Filme' }
      ]);
    } finally {
      await h.stop();
    }
  });

  it('SMB: 401 ohne Zugangsdaten zeichnet nichts auf, der Erfolg danach genau einen Eintrag', async () => {
    const smb = {
      list: () => [],
      mount: async (a) => {
        if (!a.password) throw Object.assign(new Error('Passwort nötig'), { code: 'AUTH_REQUIRED' });
        return { host: a.host, share: a.share, mountpoint: `/r/${a.host}/${a.share}`, linkPath: `/m/${a.host}-${a.share}` };
      },
      unmount: async () => {}
    };
    const { h, post } = await setup({ smb });
    try {
      assert.equal((await post('/api/smb/mount', { host: 'nas.local', share: 'Filme' })).status, 401);
      assert.deepEqual(h.getState().recent ?? [], []);
      const res = await post('/api/smb/mount', { host: 'nas.local', share: 'Filme', user: 'u', password: 'geheim' });
      assert.equal(res.status, 200);
      assert.equal(h.getState().recent.length, 1);
      assert.equal(h.getState().recent[0].kind, 'smb');
    } finally {
      await h.stop();
    }
  });

  it('fehlgeschlagenes Einhängen zeichnet nichts auf', async () => {
    const mountError = Object.assign(new Error('Passwort nötig'), { code: 'AUTH_REQUIRED' });
    const { h, post } = await setup({ mountError });
    try {
      const res = await post('/api/mount', { alias: 'docker1' });
      assert.equal(res.status, 401);
      assert.deepEqual(h.getState().recent ?? [], []);
    } finally {
      await h.stop();
    }
    const second = await setup({
      deps: {
        now: () => FIXED,
        mounts: {
          list: () => [],
          mount: async (alias, opts) => {
            if (!opts?.password) throw Object.assign(new Error('Passwort nötig'), { code: 'AUTH_REQUIRED' });
            return { alias, remotePath: '/', mountpoint: `/m/${alias}` };
          },
          unmount: async () => {}
        }
      }
    });
    try {
      assert.equal((await second.post('/api/mount', { alias: 'docker1' })).status, 401);
      assert.deepEqual(second.h.getState().recent ?? [], []);
      assert.equal((await second.post('/api/mount', { alias: 'docker1', password: 'geheim' })).status, 200);
      assert.equal(second.h.getState().recent.length, 1);
    } finally {
      await second.h.stop();
    }
  });

  it('Einhängen bleibt 200, wenn das Speichern des Verlaufs scheitert', async () => {
    let current = state();
    const stateStore = {
      load: () => current,
      save: (next) => {
        if ((next.recent ?? []).length > 0) throw new Error('Platte voll');
        current = next;
      }
    };
    const { h, post } = await setup({ deps: { now: () => FIXED, stateStore } });
    try {
      const res = await post('/api/mount', { alias: 'docker1' });
      assert.equal(res.status, 200);
      assert.equal((await res.json()).ok, true);
      assert.deepEqual(current.recent ?? [], []);
    } finally {
      await h.stop();
    }
  });
});

describe('Dauerhafte Mounts', () => {
  const NAS = { host: 'nas.local', user: '', domain: '' };
  const state = (extra = {}) => ({
    seeded: true, groups: ['Docker'], hostGroup: { docker1: 'Docker' }, favorites: {}, smb: [NAS], ...extra
  });

  async function setup(overrides = {}) {
    const syncCalls = [];
    const syncResult = overrides.syncResult ?? {};
    const automountService = { sync: async (count) => { syncCalls.push(count); return syncResult; } };
    const h = makeHarness({ initialState: state(), ...overrides, deps: { automountService, ...overrides.deps } });
    const baseUrl = await h.start();
    const cookie = await authCookie(baseUrl);
    const post = (route, body, headers = { 'X-SSM': '1' }) =>
      fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body)
      });
    const get = (route) => fetch(`${baseUrl}${route}`, { headers: { Cookie: cookie } });
    return { h, post, get, baseUrl, cookie, syncCalls };
  }

  it('verlangt X-SSM, JSON und Host', async () => {
    const { h, post, baseUrl, cookie } = await setup();
    try {
      const route = '/api/persistent';
      assert.equal((await post(route, {}, {})).status, 403, 'ohne X-SSM');
      const badCt = await fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { Cookie: cookie, 'X-SSM': '1', 'Content-Type': 'text/plain' },
        body: 'kein json'
      });
      assert.equal(badCt.status, 403, 'falscher Content-Type');
      const u = new URL(baseUrl);
      const badHost = await new Promise((resolve, reject) => {
        const req = http.request({
          hostname: u.hostname,
          port: u.port,
          path: route,
          method: 'POST',
          headers: { Host: 'evil.local:1234', Cookie: cookie, 'X-SSM': '1', 'Content-Type': 'application/json' }
        }, (res) => resolve(res.statusCode));
        req.on('error', reject);
        req.end('{}');
      });
      assert.equal(badHost, 403, 'falscher Host');
    } finally {
      await h.stop();
    }
  });

  it('setzt und entfernt SSH- und SMB-Einträge mit gespeicherter Schreibweise', async () => {
    const { h, post, syncCalls } = await setup();
    try {
      let res = await post('/api/persistent', { entry: { kind: 'ssh', alias: 'DOCKER1' }, persistent: true });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });
      assert.deepEqual(h.getState().persistent, [{ kind: 'ssh', alias: 'docker1' }]);

      res = await post('/api/persistent', { entry: { kind: 'smb', host: 'NAS.local', share: 'Filme' }, persistent: true });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().persistent[1], { kind: 'smb', host: 'nas.local', share: 'Filme' });

      res = await post('/api/persistent', { entry: { kind: 'ssh', alias: 'docker1' }, persistent: false });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().persistent, [{ kind: 'smb', host: 'nas.local', share: 'Filme' }]);

      res = await post('/api/persistent', { entry: { kind: 'smb', host: 'nas.local', share: 'Filme' }, persistent: false });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().persistent, []);
      assert.deepEqual(syncCalls, [1, 2, 1, 0]);
    } finally {
      await h.stop();
    }
  });

  it('gleicht den Dienst beim Umschalten von »Nur Konfiguration« ab (#18)', async () => {
    const { h, post, syncCalls } = await setup({ initialState: state({ persistent: [{ kind: 'ssh', alias: 'docker1' }] }) });
    try {
      let res = await post('/api/hosts/config-only', { alias: 'docker1', configOnly: true });
      assert.equal(res.status, 200);
      res = await post('/api/hosts/config-only', { alias: 'docker1', configOnly: false });
      assert.equal(res.status, 200);
      assert.deepEqual(syncCalls, [0, 1], 'gekennzeichnet zählt nicht, danach wieder');
      assert.deepEqual(h.getState().persistent, [{ kind: 'ssh', alias: 'docker1' }], 'Eintrag bleibt erhalten');
    } finally {
      await h.stop();
    }
  });

  it('antwortet mit 400 und 404 wie bei Favoriten', async () => {
    const { h, post, syncCalls } = await setup();
    try {
      let res = await post('/api/persistent', { entry: { kind: 'ssh', alias: 'docker1' }, persistent: 'ja' });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).code, 'INVALID');
      res = await post('/api/persistent', { entry: { kind: 'foo' }, persistent: true });
      assert.equal(res.status, 400);
      res = await post('/api/persistent', { entry: { kind: 'ssh', alias: 'gibtsnicht' }, persistent: true });
      assert.equal(res.status, 404);
      res = await post('/api/persistent', { entry: { kind: 'smb', host: 'fremd', share: 'x' }, persistent: true });
      assert.equal(res.status, 404);
      assert.equal((await res.json()).code, 'UNKNOWN_SERVER');
      assert.deepEqual(syncCalls, []);
    } finally {
      await h.stop();
    }
  });

  it('antwortet bei unvollständiger SSH-Konfiguration mit 409, SMB geht weiter', async () => {
    const hostsResult = { hosts: [{ alias: 'docker1', hostName: '10.0.0.1', sourceFile: 'c' }], groupHints: {}, complete: false };
    const { h, post } = await setup({ hostsResult });
    try {
      const ssh = await post('/api/persistent', { entry: { kind: 'ssh', alias: 'docker1' }, persistent: true });
      assert.equal(ssh.status, 409);
      assert.equal((await ssh.json()).code, 'CONFIG_INCOMPLETE');
      const smb = await post('/api/persistent', { entry: { kind: 'smb', host: 'nas.local', share: 'Filme' }, persistent: true });
      assert.equal(smb.status, 200);
    } finally {
      await h.stop();
    }
  });

  it('gibt keinen Passwort-Hinweis aus, auch nicht bei eingehängtem Eintrag ohne Merkzeichen', async () => {
    // Die App kann nicht wissen, ob ein Eintrag ein Passwort braucht (SSH mit Schlüssel, SMB als Gast).
    const mounted = [{ alias: 'docker1', remotePath: '/', mountpoint: '/m/docker1' }];
    const smb = { list: () => [{ host: 'nas.local', share: 'Filme', mountpoint: '/g/x' }] };
    const { h, post } = await setup({ mounted, smb });
    try {
      let res = await post('/api/persistent', { entry: { kind: 'ssh', alias: 'docker1' }, persistent: true });
      assert.deepEqual(await res.json(), { ok: true });
      res = await post('/api/persistent', { entry: { kind: 'smb', host: 'NAS.local', share: 'Filme' }, persistent: true });
      assert.deepEqual(await res.json(), { ok: true });
    } finally {
      await h.stop();
    }
  });

  it('reicht den Hinweis des Dienstes durch', async () => {
    const { h, post } = await setup({ syncResult: { note: 'Dienst-Hinweis.' } });
    try {
      let res = await post('/api/persistent', { entry: { kind: 'ssh', alias: 'docker1' }, persistent: true });
      assert.deepEqual(await res.json(), { ok: true, note: 'Dienst-Hinweis.' });
      res = await post('/api/persistent', { entry: { kind: 'smb', host: 'nas.local', share: 'Filme' }, persistent: true });
      assert.deepEqual(await res.json(), { ok: true, note: 'Dienst-Hinweis.' });
    } finally {
      await h.stop();
    }
  });

  it('GET /api/hosts enthält persistent', async () => {
    const entry = { kind: 'ssh', alias: 'docker1' };
    const { h, get } = await setup({ initialState: state({ persistent: [entry] }) });
    try {
      const body = await (await get('/api/hosts')).json();
      assert.deepEqual(body.persistent, [entry]);
    } finally {
      await h.stop();
    }
  });
});

describe('Teilmounts (path)', () => {
  const whole = { alias: 'docker1', remotePath: '/', mountpoint: '/m/docker1', partial: false };
  const part = { alias: 'docker1', remotePath: '/srv/app', mountpoint: '/m/docker1.srv-app', partial: true };

  it('POST /api/mount mit path hängt den Ordner ein und merkt ihn nicht im Verlauf', async () => {
    await withHarness({}, async ({ h, post }) => {
      const res = await post('/api/mount', { alias: 'docker1', path: '/srv/app/' });
      assert.equal(res.status, 200);
      assert.deepEqual(h.mountCalls, [{ mount: 'docker1', path: '/srv/app' }]);
      assert.deepEqual(h.getState().recent ?? [], []);
      await post('/api/mount', { alias: 'docker1' });
      assert.equal(h.getState().recent.length, 1);
    });
  });

  it('POST /api/mount: ungültiger path → 400 INVALID_PATH; path / wie ohne path', async () => {
    await withHarness({}, async ({ h, post }) => {
      for (const bad of ['/a/../b', 'rel', '', 5]) {
        const res = await post('/api/mount', { alias: 'docker1', path: bad });
        assert.equal(res.status, 400, String(bad));
        assert.equal((await res.json()).code, 'INVALID_PATH');
      }
      assert.deepEqual(h.mountCalls, []);
      assert.equal((await post('/api/mount', { alias: 'docker1', path: '/' })).status, 200);
      assert.deepEqual(h.mountCalls, ['docker1']);
    });
  });

  it('POST /api/mount: Passwort und path gehen gemeinsam an mounts.mount', async () => {
    await withHarness({}, async ({ h, post }) => {
      await post('/api/mount', { alias: 'docker1', path: '/srv/app', password: 'pw' });
      assert.deepEqual(h.mountCalls, [{ mount: 'docker1', password: 'pw', path: '/srv/app' }]);
    });
  });

  it('POST /api/mount: ein eingehängter Ganz-Host zählt nicht als »schon eingehängt« für einen Ordner', async () => {
    await withHarness({ mounted: [whole] }, async ({ h, post }) => {
      const res = await post('/api/mount', { alias: 'docker1', path: '/srv/app', password: 'pw', save: true });
      assert.equal(res.status, 200);
      assert.ok(h.secretCalls.some((c) => c.fn === 'set'), 'Passwort wird gespeichert, weil der Ordner noch nicht eingehängt war');
    });
  });

  it('POST /api/unmount reicht path durch', async () => {
    await withHarness({}, async ({ h, post }) => {
      assert.equal((await post('/api/unmount', { alias: 'docker1', path: '/srv/app', lazy: true })).status, 200);
      assert.deepEqual(h.mountCalls, [{ unmount: 'docker1', opts: { lazy: true, path: '/srv/app' } }]);
      assert.equal((await post('/api/unmount', { alias: 'docker1', path: '../x' })).status, 400);
    });
  });

  it('POST /api/open nimmt den abdeckenden Mount', async () => {
    await withHarness({ mounted: [whole, part] }, async ({ h, post }) => {
      const r1 = await post('/api/open', { alias: 'docker1', kind: 'files', path: '/srv/app/sub' });
      assert.equal((await r1.json()).path, '/m/docker1.srv-app/sub');
      const r2 = await post('/api/open', { alias: 'docker1', kind: 'files', path: '/etc' });
      assert.equal((await r2.json()).path, '/m/docker1/etc');
      const r3 = await post('/api/open', { alias: 'docker1', kind: 'files' });
      assert.equal((await r3.json()).path, '/m/docker1');
      assert.equal(h.openCalls.length, 3);
    });
  });

  it('POST /api/open: nur Teilmount – Pfad außerhalb und Host ohne Pfad → 409 NOT_MOUNTED', async () => {
    await withHarness({ mounted: [part] }, async ({ post }) => {
      const out = await post('/api/open', { alias: 'docker1', kind: 'files', path: '/etc' });
      assert.equal(out.status, 409);
      assert.equal((await out.json()).code, 'NOT_MOUNTED');
      assert.equal((await post('/api/open', { alias: 'docker1', kind: 'code' })).status, 409);
      assert.equal((await post('/api/open', { alias: 'docker1', kind: 'files', path: '/srv/app' })).status, 200);
    });
  });

  it('POST /api/persistent speichert Ordner-Einträge getrennt vom Host-Eintrag', async () => {
    await withHarness({}, async ({ h, post }) => {
      let res = await post('/api/persistent', { entry: { kind: 'ssh', alias: 'DOCKER1', path: '/srv/app/' }, persistent: true });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().persistent, [{ kind: 'ssh', alias: 'docker1', path: '/srv/app' }]);
      await post('/api/persistent', { entry: { kind: 'ssh', alias: 'docker1' }, persistent: true });
      assert.equal(h.getState().persistent.length, 2);
      res = await post('/api/persistent', { entry: { kind: 'ssh', alias: 'docker1', path: '/srv/app' }, persistent: false });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().persistent, [{ kind: 'ssh', alias: 'docker1' }]);
    });
  });

  it('POST /api/persistent: ungültiger Pfad → 400, unbekannter Alias → 404', async () => {
    await withHarness({}, async ({ post }) => {
      let res = await post('/api/persistent', { entry: { kind: 'ssh', alias: 'docker1', path: '/a/../b' }, persistent: true });
      assert.equal(res.status, 400);
      res = await post('/api/persistent', { entry: { kind: 'ssh', alias: 'gibtsnicht', path: '/srv' }, persistent: true });
      assert.equal(res.status, 404);
    });
  });
});

describe('Routen über die Adapter', () => {
  it('unbekannter SSH-Host: 404 mit code UNKNOWN_HOST auf allen Host-Routen', async () => {
    const UNKNOWN = { error: 'Unbekannter Host.', code: 'UNKNOWN_HOST' };
    await withHarness({}, async ({ h, post }) => {
      const calls = [
        ['/api/mount', { alias: 'gibtsnicht' }],
        ['/api/open', { alias: 'gibtsnicht', kind: 'files' }],
        ['/api/browse', { alias: 'gibtsnicht' }],
        ['/api/favorites', { entry: { kind: 'ssh', alias: 'gibtsnicht', path: '/x' }, level: 2 }],
        ['/api/persistent', { entry: { kind: 'ssh', alias: 'gibtsnicht' }, persistent: true }],
        ['/api/hosts/password', { alias: 'gibtsnicht', password: 'pw' }],
        ['/api/hosts/password/delete', { alias: 'gibtsnicht' }]
      ];
      for (const [route, body] of calls) {
        const res = await post(route, body);
        assert.equal(res.status, 404, route);
        assert.deepEqual(await res.json(), UNKNOWN, route);
      }
      assert.deepEqual(h.mountCalls, []);
      assert.deepEqual(h.secretCalls, []);
    });
  });

  // Echtes Backend mit Fake-Prozessen: Aushängen prüft nur Eingaben und /proc/mounts, nicht ~/.ssh/config.
  function realMounts(home, runCalls) {
    const base = path.join(home, 'mnt');
    return createMounts({
      base,
      readProcMounts: () => `alt:/ ${base}/alt fuse.sshfs rw 0 0\n`,
      mkdir: async () => {},
      rmdir: async () => {},
      run: async (cmd, args) => {
        runCalls.push([cmd, ...args]);
        return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false };
      }
    });
  }

  it('/api/unmount hängt einen nicht konfigurierten, aber eingehängten Alias aus', async () => {
    const runCalls = [];
    const { home: mntHome, cleanup } = makeTempHome();
    try {
      await withHarness({ deps: { mounts: realMounts(mntHome, runCalls) } }, async ({ post }) => {
        const res = await post('/api/unmount', { alias: 'alt' });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { ok: true });
        assert.deepEqual(runCalls, [['fusermount3', '-u', path.join(mntHome, 'mnt', 'alt')]]);

        const missing = await post('/api/unmount', { alias: 'weg' });
        assert.equal(missing.status, 409);
        assert.equal((await missing.json()).code, 'NOT_MOUNTED');
        assert.equal(runCalls.length, 1);
      });
    } finally {
      cleanup();
    }
  });

  it('/api/unmount: ungültige Eingaben → 400 ohne Aushängen', async () => {
    await withHarness({}, async ({ h, post }) => {
      for (const alias of [5, '', 'a/b', undefined]) {
        const res = await post('/api/unmount', { alias });
        assert.equal(res.status, 400, String(alias));
        assert.equal((await res.json()).code, 'INVALID_ALIAS', String(alias));
      }
      const badPath = await post('/api/unmount', { alias: 'gibtsnicht', path: '../x' });
      assert.equal(badPath.status, 400);
      assert.equal((await badPath.json()).code, 'INVALID_PATH');
      assert.deepEqual(h.mountCalls, []);
    });
  });

  it('/api/smb/unmount ohne gespeicherten Server bleibt 200; ungültige Eingaben → 400', async () => {
    await withHarness({ initialState: SMB_STATE({ smb: [] }) }, async ({ h, post }) => {
      const res = await post('/api/smb/unmount', { host: 'nas', share: 'daten' });
      assert.equal(res.status, 200);
      assert.deepEqual(h.smbCalls.filter((c) => c.fn === 'unmount'), [{ fn: 'unmount', host: 'nas', share: 'daten', lazy: false }]);

      const bad = await post('/api/smb/unmount', { host: 'nas', share: '' });
      assert.equal(bad.status, 400);
      assert.deepEqual(await bad.json(), { error: 'Ungültiger Host oder Freigabename.', code: 'INVALID' });
      assert.equal(h.smbCalls.filter((c) => c.fn === 'unmount').length, 1);
    });
  });
});

describe('Tray-Schnittstelle', () => {
  const trayHeaders = { 'X-SSM-Key': TRAY_KEY };
  const trayPost = { ...trayHeaders, 'X-SSM': '1', 'Content-Type': 'application/json' };

  it('liefert das Menümodell mit Cookie und mit Client-Schlüssel', async () => {
    const h = makeHarness({ mounted: [{ alias: 'docker1', remotePath: '/', mountpoint: '/m/docker1' }] });
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const r1 = await fetch(`${baseUrl}/api/tray`, { headers: { Cookie: cookie } });
      assert.equal(r1.status, 200);
      const m1 = await r1.json();
      assert.deepEqual(Object.keys(m1).sort(), ['groups', 'mounted', 'pinned']);
      assert.deepEqual(m1.mounted.map((r) => r.label), ['docker1']);
      assert.deepEqual(m1.groups.map((g) => g.name), ['Docker']);

      const r2 = await fetch(`${baseUrl}/api/tray`, { headers: trayHeaders });
      assert.equal(r2.status, 200);
      assert.deepEqual(await r2.json(), m1);

      const r3 = await fetch(`${baseUrl}/api/tray`, { headers: { 'X-SSM-Key': 'falsch' } });
      assert.equal(r3.status, 401);
    } finally {
      await h.stop();
    }
  });

  it('POST /api/settings mit tray blendet Pinned im Tray-Menü aus', async () => {
    const h = makeHarness({
      initialState: {
        seeded: true, groups: ['Docker'], hostGroup: { docker1: 'Docker' },
        favorites: [{ kind: 'ssh', alias: 'docker1', level: 1 }]
      },
      hostsResult: { hosts: [{ alias: 'docker1', sourceFile: 'c' }], groupHints: {}, complete: true }
    });
    const baseUrl = await h.start();
    try {
      const before = await (await fetch(`${baseUrl}/api/tray`, { headers: trayHeaders })).json();
      assert.equal(before.pinned.length, 1);
      const cookie = await authCookie(baseUrl);
      const r = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: { Cookie: cookie, 'X-SSM': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ tray: [{ kind: 'section', id: 'pinned', visible: false }] })
      });
      assert.equal(r.status, 200);
      const after = await (await fetch(`${baseUrl}/api/tray`, { headers: trayHeaders })).json();
      assert.deepEqual(after.pinned, []);
      assert.equal(after.groups.length, 1);
      assert.equal(h.getState().settings.tray.find((e) => e.id === 'pinned').visible, false);
    } finally {
      await h.stop();
    }
  });

  it('nutzt dieselbe Ladekette wie /api/hosts (neue Hosts landen in der Hinweis-Gruppe)', async () => {
    const h = makeHarness({
      initialState: { seeded: false, groups: [], hostGroup: {}, favorites: [] },
      hostsResult: { hosts: [{ alias: 'docker1', sourceFile: 'c' }], groupHints: { docker1: 'Docker' }, complete: true }
    });
    const baseUrl = await h.start();
    try {
      const r = await fetch(`${baseUrl}/api/tray`, { headers: trayHeaders });
      assert.equal(r.status, 200);
      assert.deepEqual((await r.json()).groups.map((g) => g.name), ['Docker']);
      assert.equal(h.getState().seeded, true);
      assert.deepEqual(h.getState().groups, ['Docker']);
    } finally {
      await h.stop();
    }
  });

  it('liefert bei unvollständiger SSH-Konfiguration trotzdem ein Modell und beschneidet nichts', async () => {
    const h = makeHarness({
      hostsResult: { hosts: [{ alias: 'docker1', sourceFile: 'c' }], groupHints: {}, complete: false },
      initialState: {
        seeded: true,
        groups: ['Docker'],
        hostGroup: { docker1: 'Docker', verschwunden: 'Docker' },
        favorites: [{ kind: 'ssh', alias: 'verschwunden', level: 1 }],
        smb: [],
        smbGrouped: true
      }
    });
    const baseUrl = await h.start();
    try {
      const r = await fetch(`${baseUrl}/api/tray`, { headers: trayHeaders });
      assert.equal(r.status, 200);
      const m = await r.json();
      assert.deepEqual(m.groups.map((g) => g.rows.map((x) => x.label)), [['docker1']]);
      assert.equal(h.getSaveCalls(), 0);
      assert.equal(h.getState().hostGroup.verschwunden, 'Docker');
    } finally {
      await h.stop();
    }
  });

  it('öffnet Fenster nur, wenn keins verbunden ist oder force gesetzt ist', async () => {
    let opened = 0;
    let windowOpen = true;
    const h = makeHarness({ deps: { openWindow: async () => { opened += 1; }, hasWindow: () => windowOpen } });
    const baseUrl = await h.start();
    try {
      const post = (body) => fetch(`${baseUrl}/api/window`, { method: 'POST', headers: trayPost, body: JSON.stringify(body) });
      const r1 = await post({});
      assert.equal(r1.status, 200);
      assert.deepEqual(await r1.json(), { ok: true, alreadyOpen: true });
      assert.equal(opened, 0);

      const r2 = await post({ force: true });
      assert.deepEqual(await r2.json(), { ok: true });
      assert.equal(opened, 1);

      windowOpen = false;
      const r3 = await post({});
      assert.deepEqual(await r3.json(), { ok: true });
      assert.equal(opened, 2);
    } finally {
      await h.stop();
    }
  });

  it('meldet einen Fehler beim Fensteröffnen als WINDOW_FAILED', async () => {
    const h = makeHarness({
      deps: { openWindow: async () => { throw new Error('Kein unterstützter Browser gefunden.'); }, hasWindow: () => false }
    });
    const baseUrl = await h.start();
    try {
      const r = await fetch(`${baseUrl}/api/window`, { method: 'POST', headers: trayPost, body: '{}' });
      assert.equal(r.status, 500);
      assert.deepEqual(await r.json(), { error: 'Kein unterstützter Browser gefunden.', code: 'WINDOW_FAILED' });
    } finally {
      await h.stop();
    }
  });

  it('beendet nach der Antwort genau einmal', async () => {
    let quits = 0;
    const h = makeHarness({ deps: { quit: () => { quits += 1; } } });
    const baseUrl = await h.start();
    try {
      const r = await fetch(`${baseUrl}/api/quit`, { method: 'POST', headers: trayPost, body: '{}' });
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { ok: true });
      await new Promise((res) => setTimeout(res, 30));
      assert.equal(quits, 1);
    } finally {
      await h.stop();
    }
  });

  it('meldet SSE-Clients mit ihrer Art', async () => {
    const h = makeHarness();
    const baseUrl = await h.start();
    try {
      const cookie = await authCookie(baseUrl);
      const acW = new AbortController();
      await fetch(`${baseUrl}/api/events`, { headers: { Cookie: cookie }, signal: acW.signal });
      const acT = new AbortController();
      await fetch(`${baseUrl}/api/events`, { headers: trayHeaders, signal: acT.signal });
      acT.abort();
      await new Promise((r) => setTimeout(r, 30));
      acW.abort();
      await new Promise((r) => setTimeout(r, 30));
      assert.deepEqual(h.events.log, ['+window', '+tray', '-tray', '-window']);
    } finally {
      await h.stop();
    }
  });
});

describe('Eigene Mount-Ziele (#9)', () => {
  const NAS = { host: 'nas.local', user: '', domain: '' };
  const folder = { kind: 'ssh', alias: 'docker1', path: '/opt/app' };

  async function setup(overrides = {}) {
    const h = makeHarness({ initialState: { seeded: true, groups: [], hostGroup: {}, favorites: [], smb: [NAS] }, ...overrides });
    const baseUrl = await h.start();
    const cookie = await authCookie(baseUrl);
    const post = (route, body) =>
      fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-SSM': '1' },
        body: JSON.stringify(body)
      });
    const get = (route) => fetch(`${baseUrl}${route}`, { headers: { Cookie: cookie } });
    return { h, post, get };
  }

  it('lehnt einen Ordner mit Inhalt schon beim Speichern ab (409 NOT_EMPTY am Feld), leer und neu geht', async () => {
    const { h, post } = await setup();
    try {
      fs.mkdirSync(path.join(h.home, 'Dokumente/alt'), { recursive: true });
      fs.mkdirSync(path.join(h.home, 'leer'));
      let res = await post('/api/targets', { entry: folder, target: '~/Dokumente', shared: false });
      assert.equal(res.status, 409);
      assert.deepEqual(await res.json(), {
        error: '~/Dokumente ist nicht leer: Ein Mount würde den Inhalt verdecken. Einen leeren oder neuen Ordner angeben, etwa einen Unterordner davon.',
        code: 'NOT_EMPTY',
        field: 'target'
      });
      assert.deepEqual(h.getState().targets ?? [], []);
      res = await post('/api/targets', { entry: folder, target: '~/leer', shared: false });
      assert.equal(res.status, 200);
      res = await post('/api/targets', { entry: folder, target: '~/Dokumente/neu', shared: false });
      assert.equal(res.status, 200);
    } finally {
      await h.stop();
    }
  });

  it('setzt ein Ziel, liefert es in GET /api/hosts und entfernt es mit null oder leer', async () => {
    const { h, post, get } = await setup();
    try {
      let res = await post('/api/targets', { entry: folder, target: '~/projekte/app', shared: false });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().targets, [{ ...folder, target: '~/projekte/app' }]);
      assert.deepEqual((await (await get('/api/hosts')).json()).targets, [{ ...folder, target: '~/projekte/app', onAccess: null, fstabUnit: null }]);

      res = await post('/api/targets', { entry: folder, target: `${h.home}/projekte/app2`, shared: true });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().targets, [{ ...folder, target: '~/projekte/app2', shared: true }]);

      res = await post('/api/targets', { entry: folder, target: null, shared: false });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().targets, []);

      await post('/api/targets', { entry: folder, target: '~/x', shared: false });
      res = await post('/api/targets', { entry: folder, target: '', shared: false });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().targets, []);
    } finally {
      await h.stop();
    }
  });

  it('Review Focus 4: lehnt Änderungen bei eingehängtem Eintrag mit 409 ab', async () => {
    const { h, post } = await setup({ mounted: [{ alias: 'docker1', remotePath: '/opt/app', mountpoint: '/m/x', partial: true }] });
    try {
      const res = await post('/api/targets', { entry: folder, target: '~/projekte/app', shared: false });
      assert.equal(res.status, 409);
      assert.deepEqual(await res.json(), { error: 'Zum Ändern des Ziels erst aushängen.', code: 'MOUNTED' });
      assert.equal(h.getState().targets, undefined);
    } finally {
      await h.stop();
    }
  });

  it('meldet ungültige Ziele, Konflikte und den Haken bei SMB mit 400', async () => {
    const { h, post } = await setup();
    try {
      let res = await post('/api/targets', { entry: folder, target: '/etc/x', shared: false });
      assert.equal(res.status, 400);
      // field: der Dialog zeigt den Fehler unter dem Feld, zu dem er gehört.
      assert.deepEqual(await res.json(), { error: 'Das Ziel muss im Home-Verzeichnis liegen.', code: 'INVALID', field: 'target' });

      res = await post('/api/targets', { entry: folder, target: '~/mnt/x', shared: false });
      assert.equal(res.status, 400);

      await post('/api/targets', { entry: folder, target: '~/p', shared: false });
      res = await post('/api/targets', { entry: { kind: 'ssh', alias: 'docker1' }, target: '~/p/', shared: false });
      assert.equal(res.status, 400);
      assert.deepEqual(await res.json(), { error: 'Ziel ist schon vergeben an docker1: /opt/app.', code: 'CONFLICT', field: 'target' });

      res = await post('/api/targets', { entry: { kind: 'smb', host: 'nas.local', share: 'F' }, target: '~/f', shared: true });
      assert.equal(res.status, 400);

      res = await post('/api/targets', { entry: { kind: 'ssh' }, target: '~/y', shared: false });
      assert.equal(res.status, 400);
      res = await post('/api/targets', { entry: folder, target: 42, shared: false });
      assert.equal(res.status, 400);
      res = await post('/api/targets', { entry: folder, target: '~/y' });
      assert.equal(res.status, 400);
    } finally {
      await h.stop();
    }
  });

  it('R1: lehnt verschachtelte Ziele mit 400 INVALID ab, das eigene bisherige Ziel zählt nicht', async () => {
    const { h, post } = await setup();
    try {
      const other = { kind: 'ssh', alias: 'docker1' };
      assert.equal((await post('/api/targets', { entry: folder, target: '~/p/ha', shared: false })).status, 200);
      for (const target of ['~/p/ha/sub', '~/p', '~/p/ha/a/b']) {
        const res = await post('/api/targets', { entry: other, target, shared: false });
        assert.equal(res.status, 400, target);
        assert.deepEqual(await res.json(), { error: 'Ziel überschneidet sich mit dem Ziel von docker1: /opt/app.', code: 'INVALID', field: 'target' });
      }
      assert.equal((await post('/api/targets', { entry: other, target: '~/p/hb', shared: false })).status, 200);
      assert.equal((await post('/api/targets', { entry: other, target: '~/p/hax', shared: false })).status, 200);
      // Das eigene bisherige Ziel desselben Eintrags zählt nicht.
      assert.equal((await post('/api/targets', { entry: folder, target: '~/p/ha/sub', shared: false })).status, 200);
      assert.deepEqual(h.getState().targets.map((t) => t.target).sort(), ['~/p/ha/sub', '~/p/hax']);
    } finally {
      await h.stop();
    }
  });

  it('übergibt beim Einhängen das aufgelöste Ziel, ohne Ziel keines', async () => {
    const { h, post } = await setup();
    try {
      await post('/api/targets', { entry: folder, target: '~/projekte/app', shared: true });
      let res = await post('/api/mount', { alias: 'docker1', path: '/opt/app' });
      assert.equal(res.status, 200);
      assert.deepEqual(h.mountCalls.at(-1), {
        mount: 'docker1',
        path: '/opt/app',
        target: { path: path.join(h.home, 'projekte/app'), shared: true }
      });
      res = await post('/api/mount', { alias: 'docker1' });
      assert.equal(res.status, 200);
      assert.equal(h.mountCalls.at(-1), 'docker1');
    } finally {
      await h.stop();
    }
  });
});

describe('Basisverzeichnis wechseln (#8)', () => {
  async function setup(overrides = {}) {
    const box = { proc: '' };
    // opts ist das Objekt, das der Harness liest: Tests ändern darüber z. B. unmountError nachträglich.
    const opts = {
      initialState: { seeded: true, groups: [], hostGroup: {}, favorites: [] },
      ...overrides,
      deps: { readProcMounts: () => box.proc, mountRoot: '/r', ...overrides.deps }
    };
    const h = makeHarness(opts);
    const baseUrl = await h.start();
    const cookie = await authCookie(baseUrl);
    const post = (route, body) =>
      fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-SSM': '1' },
        body: JSON.stringify(body)
      });
    const get = (route) => fetch(`${baseUrl}${route}`, { headers: { Cookie: cookie } });
    box.proc = `docker1:/ ${fs.realpathSync(h.home)}/mnt/docker1 fuse.sshfs rw 0 0\n`;
    return { h, post, get, box, opts };
  }

  it('wechselt, zieht um und liefert das neue Verzeichnis in GET /api/hosts', async () => {
    const { h, post, get } = await setup();
    try {
      const res = await post('/api/mount-base', { mountBase: '~/netz' });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.pending, false);
      assert.deepEqual(body.results.map((r) => [r.key, r.status]), [['docker1', 'moved']]);
      assert.deepEqual(h.mountCalls, [{ unmount: 'docker1', opts: { path: undefined } }, 'docker1']);
      assert.equal(h.getState().mountBase, '~/netz');
      assert.equal('mountBaseMigration' in h.getState(), false);
      assert.ok(fs.statSync(path.join(h.home, 'netz')).isDirectory());
      const hosts = await (await get('/api/hosts')).json();
      assert.equal(hosts.mountBase, '~/netz');
      assert.equal(hosts.mountBaseMigration, null);
    } finally {
      await h.stop();
    }
  });

  it('Review Focus 1: belegt → offener Umzug, Erneut versuchen räumt ihn ab', async () => {
    const { h, post, get, opts } = await setup({ unmountError: Object.assign(new Error('belegt'), { code: 'BUSY' }) });
    try {
      let body = await (await post('/api/mount-base', { mountBase: '~/netz' })).json();
      assert.equal(body.pending, true);
      assert.deepEqual(body.results.map((r) => [r.status, r.from]), [['busy', '~/mnt']]);
      assert.equal(h.getState().mountBase, '~/netz');
      assert.deepEqual(h.getState().mountBaseMigration, { from: ['~/mnt'] });
      assert.deepEqual((await (await get('/api/hosts')).json()).mountBaseMigration, { from: ['~/mnt'] });

      opts.unmountError = undefined;
      body = await (await post('/api/mount-base/retry', {})).json();
      assert.equal(body.pending, false);
      assert.deepEqual(body.results.map((r) => r.status), ['moved']);
      assert.equal('mountBaseMigration' in h.getState(), false);
    } finally {
      await h.stop();
    }
  });

  it('Review I-1: Rückwechsel in ein leeres altes Verzeichnis hinterlässt keinen falschen offenen Umzug', async () => {
    const { h, post, box, opts } = await setup({ unmountError: Object.assign(new Error('belegt'), { code: 'BUSY' }) });
    try {
      let body = await (await post('/api/mount-base', { mountBase: '~/netz' })).json();
      assert.equal(body.pending, true);
      // Der Nutzer gibt frei und hängt normal aus; danach hängt docker1 im neuen Verzeichnis.
      opts.unmountError = undefined;
      box.proc = `docker1:/ ${fs.realpathSync(h.home)}/netz/docker1 fuse.sshfs rw 0 0\n`;
      body = await (await post('/api/mount-base', { mountBase: '~/mnt' })).json();
      assert.equal(body.pending, false);
      assert.equal(h.getState().mountBase, '~/mnt');
      assert.equal('mountBaseMigration' in h.getState(), false);
      // Ein offener Eintrag für das aktuelle Verzeichnis wird beim erneuten Versuch verworfen, ohne umzuziehen.
      h.getState().mountBaseMigration = { from: ['~/mnt'] };
      const calls = h.mountCalls.length;
      body = await (await post('/api/mount-base/retry', {})).json();
      assert.deepEqual(body, { ok: true, results: [], pending: false });
      assert.equal(h.mountCalls.length, calls);
      assert.equal('mountBaseMigration' in h.getState(), false);
    } finally {
      await h.stop();
    }
  });

  it('lehnt ungültige Verzeichnisse mit 400 ab und ändert nichts; gleicher Pfad ist kein Umzug', async () => {
    const { h, post } = await setup();
    try {
      let res = await post('/api/mount-base', { mountBase: '/etc' });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).error, 'Das Basisverzeichnis muss im Home-Verzeichnis liegen.');
      res = await post('/api/mount-base', { mountBase: 42 });
      assert.equal(res.status, 400);
      assert.equal(h.getState().mountBase, undefined);
      res = await post('/api/mount-base', { mountBase: '~/mnt' });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true, results: [], pending: false });
      assert.deepEqual(h.mountCalls, []);
    } finally {
      await h.stop();
    }
  });

  it('R8: zweiter Umzug während eines laufenden → 409 BUSY, Sperre wird danach frei', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let entered;
    const started = new Promise((resolve) => { entered = resolve; });
    const { h, post, opts } = await setup({ onUnmount: async () => { entered(); await gate; } });
    try {
      const first = post('/api/mount-base', { mountBase: '~/netz' });
      await started;
      for (const route of ['/api/mount-base', '/api/mount-base/retry']) {
        const res = await post(route, { mountBase: '~/andere' });
        assert.equal(res.status, 409);
        assert.deepEqual(await res.json(), { error: 'Umzug läuft bereits.', code: 'BUSY' });
      }
      release();
      assert.equal((await first).status, 200);
      assert.equal(h.getState().mountBase, '~/netz');
      // Frei: ein weiterer Aufruf wird angenommen.
      opts.onUnmount = undefined;
      assert.equal((await post('/api/mount-base/retry', {})).status, 200);
    } finally {
      release();
      await h.stop();
    }
  });

  it('R8: Sperre wird auch nach einem Fehler frei', async () => {
    let fail = true;
    const { h, post } = await setup({
      deps: { readProcMounts: () => { if (fail) { fail = false; throw new Error('kaputt'); } return ''; } }
    });
    try {
      const res = await post('/api/mount-base', { mountBase: '~/netz' });
      assert.notEqual(res.status, 200);
      const again = await post('/api/mount-base/retry', {});
      assert.equal(again.status, 200);
    } finally {
      await h.stop();
    }
  });

  it('R8: Zustand wird vor dem Speichern neu geladen – parallele Änderungen bleiben erhalten', async () => {
    let h;
    let proc = '';
    let changed = false;
    // Während der Prüfung des neuen Verzeichnisses (vor dem ersten Speichern) kommt ein Favorit dazu ...
    const readProcMounts = () => {
      if (!changed) {
        changed = true;
        h.setState({ ...h.getState(), favorites: [{ kind: 'ssh', alias: 'docker1', level: 1 }] });
      }
      return proc;
    };
    const ctx = await setup({
      deps: { readProcMounts },
      // ... und während des Umzugs (zwischen den awaits) ein weiterer.
      onUnmount: async () => {
        h.setState({ ...h.getState(), favorites: [...h.getState().favorites, { kind: 'ssh', alias: 'docker2', level: 1 }] });
      }
    });
    h = ctx.h;
    proc = `docker1:/ ${fs.realpathSync(h.home)}/mnt/docker1 fuse.sshfs rw 0 0\n`;
    try {
      const res = await ctx.post('/api/mount-base', { mountBase: '~/netz' });
      assert.equal(res.status, 200);
      const st = h.getState();
      assert.equal(st.mountBase, '~/netz');
      assert.deepEqual(st.favorites.map((f) => f.alias), ['docker1', 'docker2']);
    } finally {
      await h.stop();
    }
  });

  it('antwortet bei unvollständiger SSH-Konfiguration mit 409', async () => {
    const { h, post } = await setup({ hostsResult: { hosts: [], groupHints: {}, complete: false } });
    try {
      assert.equal((await post('/api/mount-base', { mountBase: '~/netz' })).status, 409);
      assert.equal((await post('/api/mount-base/retry', {})).status, 409);
    } finally {
      await h.stop();
    }
  });
});

describe('Hosts bearbeiten und löschen', () => {
  const hn = (value) => [{ key: 'HostName', value }];
  const managedHost = (alias, extra = {}) => ({
    alias,
    sourceFile: '/h/.ssh/hostbuddy.config',
    options: hn('10.0.0.1'),
    block: { file: '/h/.ssh/hostbuddy.config', start: 2, end: 4 },
    sharedBlock: false,
    managed: true,
    ...extra
  });
  const hostsOf = (...hosts) => ({ hosts, groupHints: {}, complete: true });
  const foreignHost = (alias) => managedHost(alias, {
    sourceFile: '/h/.ssh/config',
    block: { file: '/h/.ssh/config', start: 7, end: 9 },
    managed: false
  });

  async function setup(overrides = {}) {
    const h = makeHarness({ hostsResult: hostsOf(managedHost('docker1')), ...overrides });
    const baseUrl = await h.start();
    const cookie = await authCookie(baseUrl);
    const post = (route, body) => fetch(`${baseUrl}${route}`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-SSM': '1' },
      body: JSON.stringify(body)
    });
    const get = (route) => fetch(`${baseUrl}${route}`, { headers: { Cookie: cookie } });
    return { h, post, get };
  }

  it('Update ohne Umbenennen schreibt mit previousAlias und behält die Gruppe', async () => {
    const { h, post } = await setup();
    try {
      const res = await post('/api/hosts/update', { alias: 'docker1', options: hn(' 10.0.0.5 ') });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true, backupPath: null });
      assert.deepEqual(h.hostFileCalls, [{
        fn: 'upsert', previousAlias: 'docker1', alias: 'docker1', options: hn('10.0.0.5'), group: undefined
      }]);
      assert.equal(h.getState().hostGroup.docker1, 'Docker');
    } finally {
      await h.stop();
    }
  });

  it('Update setzt eine gewählte oder neue Gruppe und lehnt Ungültiges ab', async () => {
    const { h, post } = await setup();
    try {
      let res = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1'), group: '' });
      assert.equal(res.status, 200);
      assert.equal(h.hostFileCalls.at(-1).group, '');
      assert.equal(h.getState().hostGroup.docker1, undefined);

      res = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1'), newGroup: 'Labor' });
      assert.equal(res.status, 200);
      assert.equal(h.hostFileCalls.at(-1).group, 'Labor');
      assert.ok(h.getState().groups.includes('Labor'));
      assert.equal(h.getState().hostGroup.docker1, 'Labor');

      const calls = h.hostFileCalls.length;
      assert.equal((await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1'), group: 'Fehlt' })).status, 400);
      assert.equal((await post('/api/hosts/update', { alias: 'docker1', options: [{ key: 'Include', value: 'x' }] })).status, 400);
      assert.equal((await post('/api/hosts/update', { alias: 'docker1', newAlias: '-x', options: [] })).status, 400);
      assert.equal(h.hostFileCalls.length, calls);
    } finally {
      await h.stop();
    }
  });

  it('Umbenennen zieht Favorit und Gruppe mit, auch wenn die Ansicht währenddessen geladen wird', async () => {
    let current = hostsOf(managedHost('docker1'));
    let midView = null;
    let get;
    const { h, post, get: g } = await setup({
      hostsResult: () => current,
      initialState: {
        seeded: true,
        groups: ['Docker'],
        hostGroup: { docker1: 'Docker' },
        favorites: [{ kind: 'ssh', alias: 'docker1', level: 1 }]
      },
      // Die Konfiguration nennt den Host schon neu, der Zustand ist noch nicht umgeschrieben.
      onUpsert: async () => {
        current = hostsOf(managedHost('docker9'));
        midView = await (await get('/api/hosts')).json();
      }
    });
    get = g;
    try {
      const res = await post('/api/hosts/update', { alias: 'docker1', newAlias: 'docker9', options: hn('10.0.0.1') });
      assert.equal(res.status, 200);
      assert.ok(midView, 'Ansicht wurde während des Schreibens geladen');
      assert.equal(h.hostFileCalls[0].previousAlias, 'docker1');
      assert.equal(h.hostFileCalls[0].alias, 'docker9');
      const state = h.getState();
      assert.equal(state.hostGroup.docker9, 'Docker');
      assert.equal(state.hostGroup.docker1, undefined);
      assert.deepEqual(state.favorites, [{ kind: 'ssh', alias: 'docker9', level: 1 }]);

      // Nach dem Schreiben räumt das nächste Laden nichts Gültiges weg.
      const view = await (await get('/api/hosts')).json();
      assert.equal(view.groups.find((gr) => gr.name === 'Docker').hosts[0].alias, 'docker9');
      assert.deepEqual(h.getState().favorites, [{ kind: 'ssh', alias: 'docker9', level: 1 }]);
    } finally {
      await h.stop();
    }
  });

  it('Update speichert remote, behält es ohne Angabe und lehnt Fremdtypen ab', async () => {
    const { h, post } = await setup();
    try {
      let res = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1'), remote: false });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().noRemote, ['docker1']);
      res = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.2') });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().noRemote, ['docker1']);

      const calls = h.hostFileCalls.length;
      assert.equal((await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1'), remote: 'nein' })).status, 400);
      assert.equal(h.hostFileCalls.length, calls);

      res = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1'), remote: true });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().noRemote, []);
    } finally {
      await h.stop();
    }
  });

  it('Umbenennen mit remote-Wechsel landet unter dem neuen Alias', async () => {
    const { h, post } = await setup({
      initialState: { seeded: true, groups: ['Docker'], hostGroup: { docker1: 'Docker' }, favorites: [], noRemote: ['docker1'] }
    });
    try {
      let res = await post('/api/hosts/update', { alias: 'docker1', newAlias: 'docker9', options: hn('10.0.0.1') });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().noRemote, ['docker9']);
    } finally {
      await h.stop();
    }
    const second = await setup();
    try {
      const res = await second.post('/api/hosts/update', { alias: 'docker1', newAlias: 'docker9', options: hn('10.0.0.1'), remote: false });
      assert.equal(res.status, 200);
      assert.deepEqual(second.h.getState().noRemote, ['docker9']);
    } finally {
      await second.h.stop();
    }
  });

  it('Anlegen behält Zustandsänderungen, die während des Schreibens gespeichert werden', async () => {
    let post2;
    const { h, post } = await setup({
      onUpsert: async () => {
        assert.equal((await post2('/api/groups', { name: 'WährendDessen' })).status, 200);
      }
    });
    post2 = post;
    try {
      const res = await post('/api/hosts', { alias: 'neu1', options: hn('10.0.0.9'), newGroup: 'Neu' });
      assert.equal(res.status, 200);
      const state = h.getState();
      assert.deepEqual(state.groups.sort(), ['Docker', 'Neu', 'WährendDessen']);
      assert.equal(state.hostGroup.neu1, 'Neu');
    } finally {
      await h.stop();
    }
  });

  it('Anlegen ohne remote schaltet Remote an und räumt einen alten noRemote-Eintrag ab', async () => {
    const { h, post } = await setup({
      initialState: { seeded: true, groups: [], hostGroup: {}, favorites: [], noRemote: ['alt1'] }
    });
    try {
      const res = await post('/api/hosts', { alias: 'alt1', options: hn('10.0.0.9') });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().noRemote, []);
    } finally {
      await h.stop();
    }
  });

  it('Bearbeiten lehnt ein newGroup ab, das kein String ist', async () => {
    const { h, post } = await setup();
    try {
      const calls = h.hostFileCalls.length;
      const res = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1'), newGroup: null });
      assert.equal(res.status, 400);
      assert.deepEqual(await res.json(), { error: 'Name der neuen Gruppe muss Text sein.', field: 'group' });
      assert.equal(h.hostFileCalls.length, calls);
    } finally {
      await h.stop();
    }
  });

  it('Anlegen nimmt remote an und lehnt Fremdtypen mit 400 ab', async () => {
    const { h, post } = await setup();
    try {
      let res = await post('/api/hosts', { alias: 'neu1', options: hn('10.0.0.9'), remote: false });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().noRemote, ['neu1']);
      res = await post('/api/hosts', { alias: 'neu2', options: hn('10.0.0.9') });
      assert.equal(res.status, 200);
      assert.deepEqual(h.getState().noRemote, ['neu1']);
      const calls = h.hostFileCalls.length;
      assert.equal((await post('/api/hosts', { alias: 'neu3', options: hn('10.0.0.9'), remote: 1 })).status, 400);
      assert.equal(h.hostFileCalls.length, calls);
    } finally {
      await h.stop();
    }
  });

  it('POST /api/open mit kind remote liefert 409 bei ausgeschaltetem Remote', async () => {
    const { h, post } = await setup({
      initialState: { seeded: true, groups: [], hostGroup: {}, favorites: [], noRemote: ['docker1'] }
    });
    try {
      const res = await post('/api/open', { alias: 'docker1', kind: 'remote' });
      assert.equal(res.status, 409);
      assert.deepEqual(await res.json(), { error: 'VS Code Remote ist für diesen Host ausgeschaltet.', code: 'REMOTE_DISABLED' });
      assert.equal((await post('/api/open', { alias: 'docker1', kind: 'terminal' })).status, 200);
      assert.deepEqual(h.openCalls.map((c) => c.kind), ['terminal']);
    } finally {
      await h.stop();
    }
  });

  it('Umbenennen zieht ein gemerktes Passwort im Schlüsselbund um', async () => {
    const secretStore = new Map([['ssh:docker1', 'geheim']]);
    const { h, post } = await setup({
      secretStore,
      initialState: { seeded: true, groups: ['Docker'], hostGroup: { docker1: 'Docker' }, favorites: [], passwords: ['docker1'] }
    });
    try {
      const res = await post('/api/hosts/update', { alias: 'docker1', newAlias: 'docker9', options: hn('10.0.0.1') });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true, backupPath: null });
      assert.deepEqual(h.secretCalls, [
        { fn: 'get', kind: 'ssh', host: 'docker1' },
        { fn: 'set', kind: 'ssh', host: 'docker9', password: 'geheim' },
        { fn: 'remove', kind: 'ssh', host: 'docker1' }
      ]);
      assert.deepEqual([...secretStore], [['ssh:docker9', 'geheim']]);
      assert.deepEqual(h.getState().passwords, ['docker9']);
    } finally {
      await h.stop();
    }
  });

  it('nur andere Schreibweise: Passwort bleibt, wo es ist', async () => {
    const secretStore = new Map([['ssh:docker1', 'geheim']]);
    const { h, post } = await setup({
      secretStore,
      initialState: { seeded: true, groups: ['Docker'], hostGroup: { docker1: 'Docker' }, favorites: [], passwords: ['docker1'] }
    });
    try {
      const res = await post('/api/hosts/update', { alias: 'docker1', newAlias: 'Docker1', options: hn('10.0.0.1') });
      assert.equal(res.status, 200);
      assert.deepEqual(h.secretCalls, []);
      assert.deepEqual([...secretStore], [['ssh:docker1', 'geheim']]);
      assert.equal(h.getState().hostGroup.Docker1, 'Docker');
    } finally {
      await h.stop();
    }
  });

  it('scheitert der Umzug vor dem Speichern am neuen Alias, fällt das Merkzeichen weg', async () => {
    const withFlag = { seeded: true, groups: ['Docker'], hostGroup: { docker1: 'Docker' }, favorites: [], passwords: ['docker1'] };
    const cases = [
      {
        overrides: { secretStore: new Map([['ssh:docker1', 'geheim']]), secretsSetError: Object.assign(new Error('Schlüsselbund gesperrt.'), { code: 'KEYRING_FAILED' }) },
        reason: 'Schlüsselbund gesperrt.'
      },
      {
        overrides: { secretsGetError: Object.assign(new Error('Schlüsselbund nicht erreichbar.'), { code: 'KEYRING_FAILED' }) },
        reason: 'Schlüsselbund nicht erreichbar.'
      },
      // get liefert null: nichts im Schlüsselbund
      { overrides: {}, reason: 'Kein Passwort im Schlüsselbund gefunden.' }
    ];
    for (const { overrides, reason } of cases) {
      const { h, post } = await setup({ ...overrides, initialState: { ...withFlag } });
      try {
        const res = await post('/api/hosts/update', { alias: 'docker1', newAlias: 'docker9', options: hn('10.0.0.1') });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), {
          ok: true,
          backupPath: null,
          note: `Passwort konnte nicht übernommen werden: ${reason} Bitte neu eingeben.`
        });
        // Das alte Passwort bleibt, solange das neue nicht gespeichert ist.
        assert.equal(h.secretCalls.some((c) => c.fn === 'remove'), false, reason);
        assert.deepEqual(h.getState().passwords, [], reason);
        assert.equal(h.getState().hostGroup.docker9, 'Docker');
      } finally {
        await h.stop();
      }
    }
  });

  it('scheitert nur das Entfernen am alten Alias, bleibt das Merkzeichen', async () => {
    const secretStore = new Map([['ssh:docker1', 'geheim']]);
    const { h, post } = await setup({
      secretStore,
      secretsRemoveError: Object.assign(new Error('Schlüsselbund gesperrt.'), { code: 'KEYRING_FAILED' }),
      initialState: { seeded: true, groups: ['Docker'], hostGroup: { docker1: 'Docker' }, favorites: [], passwords: ['docker1'] }
    });
    try {
      const res = await post('/api/hosts/update', { alias: 'docker1', newAlias: 'docker9', options: hn('10.0.0.1') });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {
        ok: true,
        backupPath: null,
        note: 'Passwort übernommen, der alte Eintrag im Schlüsselbund konnte aber nicht entfernt werden: Schlüsselbund gesperrt.'
      });
      assert.equal(secretStore.get('ssh:docker9'), 'geheim');
      assert.deepEqual(h.getState().passwords, ['docker9']);
    } finally {
      await h.stop();
    }
  });

  it('Update lehnt Unbekanntes, Fremdes, Eingehängtes und doppelte Aliase ab', async () => {
    const { h, post } = await setup({
      hostsResult: hostsOf(managedHost('docker1'), managedHost('fremd', { managed: false, sourceFile: '/h/.ssh/config' }), managedHost('docker2')),
      mounted: [{ alias: 'docker1', partial: true, remotePath: '/x', mountpoint: '/m' }]
    });
    try {
      let res = await post('/api/hosts/update', { alias: 'fehlt', options: [] });
      assert.equal(res.status, 404);
      assert.equal((await res.json()).code, 'UNKNOWN_HOST');

      res = await post('/api/hosts/update', { alias: 'fremd', options: [] });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, 'NOT_MANAGED');

      res = await post('/api/hosts/update', { alias: 'docker1', options: [] });
      assert.equal(res.status, 409);
      assert.deepEqual(await res.json(), { error: 'Erst aushängen.', code: 'MOUNTED' });

      res = await post('/api/hosts/update', { alias: 'docker2', newAlias: 'DOCKER1', options: [] });
      assert.equal(res.status, 400);
      assert.deepEqual(await res.json(), { error: 'Alias existiert bereits.', field: 'alias' });

      assert.deepEqual(h.hostFileCalls, []);
    } finally {
      await h.stop();
    }
  });

  it('Umbenennen: nicht speicherbarer Zustand nennt, was nicht übernommen wurde (#22)', async () => {
    const saveError = new Error('Platte voll');
    let { h, post } = await setup({ saveError });
    try {
      const res = await post('/api/hosts/update', { alias: 'docker1', newAlias: 'docker9', options: hn('10.0.0.1') });
      assert.equal(res.status, 500);
      assert.deepEqual(await res.json(), {
        error: 'Host umbenannt, aber der Zustand konnte nicht gespeichert werden: Favoriten, Pins, Gruppe und ein gemerktes Passwort sind nicht übernommen. Bitte neu setzen.',
        code: 'STATE_FAILED'
      });
    } finally {
      await h.stop();
    }

    ({ h, post } = await setup({ saveError }));
    try {
      const res = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1') });
      assert.equal(res.status, 500);
      assert.deepEqual(await res.json(), {
        error: 'Host geändert, aber Gruppe und Einstellungen konnten nicht gespeichert werden.',
        code: 'STATE_FAILED'
      });
    } finally {
      await h.stop();
    }
  });

  // Hält einen Hook offen, bis `release()` aufgerufen wird; `started` wird beim Eintritt aufgelöst.
  function gate() {
    let release;
    let signal;
    const started = new Promise((r) => { signal = r; });
    const wait = new Promise((r) => { release = r; });
    return { started, release, enter: async () => { signal(); await wait; } };
  }

  it('Update während laufendem Einhängen: 409 MOUNTED, danach wieder frei (#23)', async () => {
    const g = gate();
    const { h, post } = await setup({ onMount: g.enter });
    try {
      const mounting = post('/api/mount', { alias: 'docker1' });
      await g.started;
      let res = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1') });
      assert.equal(res.status, 409);
      assert.deepEqual(await res.json(), { error: 'Host wird gerade eingehängt.', code: 'MOUNTED' });
      res = await post('/api/hosts/delete', { alias: 'docker1' });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, 'MOUNTED');
      assert.deepEqual(h.hostFileCalls, []);

      g.release();
      assert.equal((await mounting).status, 200);
      res = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1') });
      assert.equal(res.status, 200);
    } finally {
      g.release();
      await h.stop();
    }
  });

  it('zwei gleichzeitige Einhängungen desselben Hosts sperren, bis beide fertig sind (#23)', async () => {
    const gates = [gate(), gate()];
    let n = 0;
    const { h, post } = await setup({ onMount: () => gates[n++].enter() });
    try {
      const first = post('/api/mount', { alias: 'docker1', path: '/a' });
      await gates[0].started;
      const second = post('/api/mount', { alias: 'docker1', path: '/b' });
      await gates[1].started;
      gates[0].release();
      await first;
      let res = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1') });
      assert.equal(res.status, 409);
      gates[1].release();
      await second;
      res = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1') });
      assert.equal(res.status, 200);
    } finally {
      gates.forEach((x) => x.release());
      await h.stop();
    }
  });

  it('Einhängen während laufendem Update: 409 HOST_BUSY, danach wieder frei (#23)', async () => {
    const g = gate();
    const { h, post } = await setup({ onUpsert: g.enter });
    try {
      const updating = post('/api/hosts/update', { alias: 'docker1', newAlias: 'docker9', options: hn('10.0.0.1') });
      await g.started;
      let res = await post('/api/mount', { alias: 'docker1' });
      assert.equal(res.status, 409);
      assert.deepEqual(await res.json(), { error: 'Host wird gerade gespeichert. Bitte gleich noch einmal versuchen.', code: 'HOST_BUSY' });
      assert.deepEqual(h.mountCalls, []);

      g.release();
      assert.equal((await updating).status, 200);
      res = await post('/api/mount', { alias: 'docker1' });
      assert.equal(res.status, 200);
    } finally {
      g.release();
      await h.stop();
    }
  });

  it('Einhängen während laufendem Löschen: 409 HOST_BUSY, danach wieder frei (#23)', async () => {
    const g = gate();
    const { h, post } = await setup({ onRemove: g.enter });
    try {
      const deleting = post('/api/hosts/delete', { alias: 'docker1' });
      await g.started;
      let res = await post('/api/mount', { alias: 'DOCKER1' });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, 'HOST_BUSY');

      g.release();
      assert.equal((await deleting).status, 200);
      res = await post('/api/mount', { alias: 'docker1' });
      assert.equal(res.status, 200);
    } finally {
      g.release();
      await h.stop();
    }
  });

  it('Validierungsfehler im Update sperrt den Alias nicht dauerhaft (#23)', async () => {
    const { h, post } = await setup();
    try {
      assert.equal((await post('/api/hosts/update', { alias: 'docker1', newAlias: '-x', options: [] })).status, 400);
      assert.equal((await post('/api/mount', { alias: 'docker1' })).status, 200);
    } finally {
      await h.stop();
    }
  });

  it('Update reicht Fehler der Host-Datei mit Status durch', async () => {
    const { h, post } = await setup({
      hostFileError: Object.assign(new Error('Geändert.'), { code: 'CONFIG_CHANGED' })
    });
    try {
      const res = await post('/api/hosts/update', { alias: 'docker1', newAlias: 'docker9', options: [] });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, 'CONFIG_CHANGED');
      assert.equal(h.getState().hostGroup.docker1, 'Docker');
    } finally {
      await h.stop();
    }
  });

  it('Update und Delete verlangen eine vollständige Konfiguration', async () => {
    const { h, post } = await setup({ hostsResult: { ...hostsOf(managedHost('docker1')), complete: false } });
    try {
      assert.equal((await post('/api/hosts/update', { alias: 'docker1', options: [] })).status, 409);
      assert.equal((await post('/api/hosts/delete', { alias: 'docker1' })).status, 409);
      assert.deepEqual(h.hostFileCalls, []);
    } finally {
      await h.stop();
    }
  });

  it('Delete entfernt Host und Passwort', async () => {
    const secretStore = new Map([['ssh:docker1', 'geheim']]);
    const { h, post } = await setup({
      secretStore,
      initialState: { seeded: true, groups: ['Docker'], hostGroup: { docker1: 'Docker' }, favorites: [], passwords: ['docker1'] }
    });
    try {
      const res = await post('/api/hosts/delete', { alias: 'Docker1' });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true, backupPath: null });
      assert.deepEqual(h.hostFileCalls, [{ fn: 'remove', alias: 'docker1' }]);
      assert.deepEqual(h.secretCalls, [{ fn: 'remove', kind: 'ssh', host: 'docker1' }]);
      assert.equal(secretStore.size, 0);
    } finally {
      await h.stop();
    }
  });

  it('Delete: Schlüsselbund-Fehler wird zum Hinweis, wenn ein Passwort gemerkt war', async () => {
    const { h, post } = await setup({
      secretsRemoveError: Object.assign(new Error('Schlüsselbund gesperrt.'), { code: 'KEYRING_FAILED' }),
      initialState: { seeded: true, groups: ['Docker'], hostGroup: { docker1: 'Docker' }, favorites: [], passwords: ['docker1'] }
    });
    try {
      const res = await post('/api/hosts/delete', { alias: 'docker1' });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {
        ok: true,
        backupPath: null,
        note: 'Passwort konnte nicht entfernt werden: Schlüsselbund gesperrt.'
      });
    } finally {
      await h.stop();
    }
  });

  it('Delete: ohne gemerktes Passwort bleibt ein Schlüsselbund-Fehler still', async () => {
    const { h, post } = await setup({
      secretsRemoveError: Object.assign(new Error('secret-tool fehlt.'), { code: 'NOT_INSTALLED' })
    });
    try {
      const res = await post('/api/hosts/delete', { alias: 'docker1' });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true, backupPath: null });
      assert.deepEqual(h.secretCalls, [{ fn: 'remove', kind: 'ssh', host: 'docker1' }]);
    } finally {
      await h.stop();
    }
  });

  it('Delete lehnt Unbekanntes und Eingehängtes ab, auch fremd', async () => {
    const { h, post } = await setup({
      hostsResult: hostsOf(managedHost('docker1'), foreignHost('fremd')),
      mounted: [
        { alias: 'docker1', remotePath: '/', mountpoint: '/m/docker1' },
        { alias: 'fremd', remotePath: '/', mountpoint: '/m/fremd' }
      ]
    });
    try {
      assert.equal((await post('/api/hosts/delete', { alias: 'fehlt' })).status, 404);
      for (const alias of ['docker1', 'fremd']) {
        const mounted = await post('/api/hosts/delete', { alias });
        assert.equal(mounted.status, 409);
        assert.equal((await mounted.json()).code, 'MOUNTED');
      }
      assert.deepEqual(h.hostFileCalls, []);
      assert.deepEqual(h.secretCalls, []);
    } finally {
      await h.stop();
    }
  });

  it('Delete entfernt einen fremden Host aus seiner Datei', async () => {
    const { h, post } = await setup({ hostsResult: hostsOf(managedHost('docker1'), foreignHost('fremd')) });
    try {
      const res = await post('/api/hosts/delete', { alias: 'Fremd' });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true, backupPath: '/h/.ssh/config.bak-1' });
      assert.deepEqual(h.hostFileCalls, [{ fn: 'removeForeign', alias: 'fremd', block: foreignHost('fremd').block }]);
      assert.deepEqual(h.secretCalls, [{ fn: 'remove', kind: 'ssh', host: 'fremd' }]);
    } finally {
      await h.stop();
    }
  });

  it('Delete reicht SHARED_BLOCK und CONFIG_CHANGED bei fremden Hosts als 409 durch', async () => {
    for (const code of ['SHARED_BLOCK', 'CONFIG_CHANGED']) {
      const { h, post } = await setup({
        hostsResult: hostsOf(foreignHost('fremd')),
        hostFileError: Object.assign(new Error(`Meldung ${code}`), { code })
      });
      try {
        const res = await post('/api/hosts/delete', { alias: 'fremd' });
        assert.equal(res.status, 409, code);
        assert.deepEqual(await res.json(), { error: `Meldung ${code}`, code });
        assert.deepEqual(h.secretCalls, []);
      } finally {
        await h.stop();
      }
    }
  });

  it('Adopt übernimmt einen fremden Host, auch eingehängt, und lässt den Zustand unverändert', async () => {
    const initialState = { seeded: true, groups: ['Docker'], hostGroup: { docker1: 'Docker', fremd: 'Docker' }, favorites: [] };
    const { h, post } = await setup({
      initialState,
      hostsResult: hostsOf(managedHost('docker1'), foreignHost('fremd')),
      mounted: [{ alias: 'fremd', remotePath: '/', mountpoint: '/m/fremd' }]
    });
    try {
      const res = await post('/api/hosts/adopt', { alias: 'FREMD' });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true, backupPath: '/h/.ssh/config.bak-1' });
      assert.deepEqual(h.hostFileCalls, [{ fn: 'adopt', alias: 'fremd', block: foreignHost('fremd').block }]);
      assert.deepEqual(h.getState(), initialState);
      assert.deepEqual(h.secretCalls, []);
    } finally {
      await h.stop();
    }
  });

  it('Adopt lehnt Unbekanntes, schon Verwaltetes und unvollständige Konfiguration ab', async () => {
    const { h, post } = await setup({ hostsResult: hostsOf(managedHost('docker1'), foreignHost('fremd')) });
    try {
      let res = await post('/api/hosts/adopt', { alias: 'fehlt' });
      assert.equal(res.status, 404);
      assert.equal((await res.json()).code, 'UNKNOWN_HOST');
      res = await post('/api/hosts/adopt', { alias: 'docker1' });
      assert.equal(res.status, 409);
      assert.deepEqual(await res.json(), { error: 'Host wird bereits von HostBuddy verwaltet.', code: 'ALREADY_MANAGED' });
      assert.deepEqual(h.hostFileCalls, []);
    } finally {
      await h.stop();
    }
    const incomplete = await setup({ hostsResult: { ...hostsOf(foreignHost('fremd')), complete: false } });
    try {
      assert.equal((await incomplete.post('/api/hosts/adopt', { alias: 'fremd' })).status, 409);
      assert.deepEqual(incomplete.h.hostFileCalls, []);
    } finally {
      await incomplete.h.stop();
    }
  });

  it('Adopt reicht Fehler der Host-Datei mit Status durch', async () => {
    const message = 'Dieser Eintrag teilt sich seinen Block mit anderen Aliasen (Host fremd b) und lässt sich deshalb nicht übernehmen. Bitte von Hand trennen.';
    for (const [code, status] of [['SHARED_BLOCK', 409], ['CONFIG_UNSUPPORTED', 409], ['CONFIG_CHANGED', 409], ['CONFIG_INVALID', 400]]) {
      const { h, post } = await setup({
        hostsResult: hostsOf(foreignHost('fremd')),
        hostFileError: Object.assign(new Error(message), { code })
      });
      try {
        const res = await post('/api/hosts/adopt', { alias: 'fremd' });
        assert.equal(res.status, status, code);
        assert.deepEqual(await res.json(), { error: message, code });
      } finally {
        await h.stop();
      }
    }
  });

  it('GET /api/hosts sendet options, managed und sharedBlock, aber keinen block', async () => {
    const { h, get } = await setup();
    try {
      const data = await (await get('/api/hosts')).json();
      const host = data.groups.find((gr) => gr.name === 'Docker').hosts[0];
      assert.deepEqual(host.options, hn('10.0.0.1'));
      assert.equal(host.managed, true);
      assert.equal(host.sharedBlock, false);
      assert.equal('block' in host, false);
    } finally {
      await h.stop();
    }
  });

  it('parseGroupChoice lehnt einen leeren newGroup ab', async () => {
    const { h, post } = await setup();
    try {
      for (const newGroup of ['', '   ']) {
        const created = await post('/api/hosts', { alias: 'neu1', options: hn('10.0.0.9'), newGroup });
        assert.equal(created.status, 400, `POST /api/hosts mit newGroup ${JSON.stringify(newGroup)}`);
        const updated = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1'), newGroup });
        assert.equal(updated.status, 400, `update mit newGroup ${JSON.stringify(newGroup)}`);
        const smbRes = await post('/api/smb/servers', { host: 'nas9', newGroup });
        assert.equal(smbRes.status, 400, `SMB mit newGroup ${JSON.stringify(newGroup)}`);
      }
      assert.deepEqual(h.hostFileCalls, []);
    } finally {
      await h.stop();
    }
  });

  describe('Nur Konfiguration (#18)', () => {
    const CONFIG_ONLY_ERROR = {
      error: 'Dieser Host ist als Nur-Konfiguration gekennzeichnet und hat keine Server-Aktionen.',
      code: 'CONFIG_ONLY'
    };
    const flagged = { seeded: true, groups: [], hostGroup: {}, favorites: [], configOnly: ['docker1'], presetChecked: ['docker1'] };
    const setupFlagged = (extra = {}) => setup({
      hostsResult: hostsOf(managedHost('docker1'), managedHost('docker2')),
      initialState: { ...flagged, smb: [{ host: 'nas', user: '', domain: '' }] },
      ...extra
    });

    it('Vorbelegung kennzeichnet Git-Hosts einmalig und liefert configOnly in der Ansicht', async () => {
      const { h, get, post } = await setup({
        hostsResult: hostsOf(managedHost('gh', { user: 'git' }), managedHost('docker1')),
        initialState: { seeded: true, groups: [], hostGroup: {}, favorites: [] }
      });
      try {
        const view = await (await get('/api/hosts')).json();
        assert.deepEqual(view.configOnly.map((x) => x.alias), ['gh']);
        assert.ok(!view.groups.some((g) => g.hosts.some((x) => x.alias === 'gh')));
        assert.deepEqual(h.getState().configOnly, ['gh']);
        assert.deepEqual([...h.getState().presetChecked].sort(), ['docker1', 'gh']);

        const saves = h.getSaveCalls();
        await get('/api/hosts');
        assert.equal(h.getSaveCalls(), saves);

        assert.equal((await post('/api/hosts/config-only', { alias: 'gh', configOnly: false })).status, 200);
        const again = await (await get('/api/hosts')).json();
        assert.deepEqual(again.configOnly, []);
        assert.deepEqual(h.getState().configOnly, []);
      } finally {
        await h.stop();
      }
    });

    it('Vorbelegung lässt eingehängte Hosts unberührt', async () => {
      const { h, get } = await setup({
        hostsResult: hostsOf(managedHost('gh', { user: 'git' })),
        initialState: { seeded: true, groups: [], hostGroup: {}, favorites: [] },
        mounted: [{ alias: 'gh', remotePath: '/', mountpoint: '/m/gh' }]
      });
      try {
        await get('/api/hosts');
        assert.deepEqual(h.getState().configOnly ?? [], []);
        assert.deepEqual(h.getState().presetChecked ?? [], []);
      } finally {
        await h.stop();
      }
    });

    it('lehnt Server-Aktionen mit 409 CONFIG_ONLY ab, SMB und normale Hosts nicht', async () => {
      const { h, post } = await setupFlagged();
      try {
        const calls = [
          ['/api/mount', { alias: 'docker1' }],
          ['/api/mount', { alias: 'docker1', path: '/srv' }],
          ['/api/open', { alias: 'docker1', kind: 'files' }],
          ['/api/open', { alias: 'docker1', kind: 'code' }],
          ['/api/open', { alias: 'docker1', kind: 'remote' }],
          ['/api/open', { alias: 'docker1', kind: 'terminal' }],
          ['/api/browse', { alias: 'docker1' }],
          ['/api/favorites', { entry: { kind: 'ssh', alias: 'docker1' }, level: 1 }],
          ['/api/favorites', { entry: { kind: 'ssh', alias: 'docker1', path: '/srv' }, level: 2 }],
          ['/api/persistent', { entry: { kind: 'ssh', alias: 'docker1' }, persistent: true }],
          ['/api/targets', { entry: { kind: 'ssh', alias: 'docker1' }, target: '~/x', shared: false }],
          ['/api/hosts/password', { alias: 'docker1', password: 'geheim' }]
        ];
        for (const [route, body] of calls) {
          const res = await post(route, body);
          assert.equal(res.status, 409, `${route} ${JSON.stringify(body)}`);
          assert.deepEqual(await res.json(), CONFIG_ONLY_ERROR, route);
        }
        assert.deepEqual(h.mountCalls, []);
        assert.deepEqual(h.openCalls, []);
        assert.deepEqual(h.browseCalls, []);
        assert.deepEqual(h.secretCalls, []);

        // Normaler Host und SMB sind nicht betroffen.
        assert.equal((await post('/api/browse', { alias: 'docker2' })).status, 200);
        assert.equal((await post('/api/open', { alias: 'docker2', kind: 'terminal' })).status, 200);
        assert.equal((await post('/api/favorites', { entry: { kind: 'ssh', alias: 'docker2' }, level: 1 })).status, 200);
        assert.equal((await post('/api/favorites', { entry: { kind: 'smb', host: 'nas', share: 'a' }, level: 1 })).status, 200);
        assert.equal((await post('/api/persistent', { entry: { kind: 'smb', host: 'nas', share: 'a' }, persistent: true })).status, 200);
      } finally {
        await h.stop();
      }
    });

    it('erlaubt Entfernen und Aufräumen bei gekennzeichneten Hosts', async () => {
      const { h, post } = await setupFlagged({
        initialState: {
          ...flagged,
          favorites: [{ kind: 'ssh', alias: 'docker1', level: 1 }],
          persistent: [{ kind: 'ssh', alias: 'docker1' }],
          passwords: ['docker1']
        },
        mounted: [{ alias: 'docker1', remotePath: '/', mountpoint: '/m/docker1' }]
      });
      try {
        assert.equal((await post('/api/unmount', { alias: 'docker1' })).status, 200);
      } finally {
        await h.stop();
      }
      const second = await setupFlagged({
        initialState: {
          ...flagged,
          favorites: [{ kind: 'ssh', alias: 'docker1', level: 1 }],
          persistent: [{ kind: 'ssh', alias: 'docker1' }],
          passwords: ['docker1']
        }
      });
      try {
        const { post: p2 } = second;
        assert.equal((await p2('/api/favorites', { entry: { kind: 'ssh', alias: 'docker1' }, level: 0 })).status, 200);
        assert.equal((await p2('/api/persistent', { entry: { kind: 'ssh', alias: 'docker1' }, persistent: false })).status, 200);
        assert.equal((await p2('/api/targets', { entry: { kind: 'ssh', alias: 'docker1' }, target: null, shared: false })).status, 200);
        assert.equal((await p2('/api/hosts/password/delete', { alias: 'docker1' })).status, 200);
        assert.equal((await p2('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.7') })).status, 200);
        assert.equal((await p2('/api/hosts/delete', { alias: 'docker1' })).status, 200);
      } finally {
        await second.h.stop();
      }
    });

    it('Route config-only: Validierung, 404, 409 beim Einschalten, fremde Hosts', async () => {
      const { h, post, get } = await setup({
        hostsResult: hostsOf(managedHost('docker1'), foreignHost('fremd')),
        initialState: { seeded: true, groups: [], hostGroup: {}, favorites: [], presetChecked: ['docker1', 'fremd'] },
        mounted: [{ alias: 'docker1', remotePath: '/', mountpoint: '/m/docker1' }]
      });
      try {
        assert.equal((await post('/api/hosts/config-only', { alias: 'fremd', configOnly: 'ja' })).status, 400);
        assert.equal((await post('/api/hosts/config-only', { alias: 'fremd' })).status, 400);
        assert.equal((await post('/api/hosts/config-only', { alias: 'gibtsnicht', configOnly: true })).status, 404);

        const mountedRes = await post('/api/hosts/config-only', { alias: 'docker1', configOnly: true });
        assert.equal(mountedRes.status, 409);
        assert.equal((await mountedRes.json()).code, 'MOUNTED');
        assert.deepEqual(h.getState().configOnly ?? [], []);

        const res = await post('/api/hosts/config-only', { alias: 'fremd', configOnly: true });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { ok: true });
        assert.deepEqual(h.getState().configOnly, ['fremd']);
        const view = await (await get('/api/hosts')).json();
        assert.deepEqual(view.configOnly.map((x) => x.alias), ['fremd']);
      } finally {
        await h.stop();
      }
    });

    it('Route config-only erlaubt Ausschalten bei eingehängtem Host', async () => {
      const { h, post } = await setupFlagged({
        mounted: [{ alias: 'docker1', remotePath: '/', mountpoint: '/m/docker1' }]
      });
      try {
        assert.equal((await post('/api/hosts/config-only', { alias: 'docker1', configOnly: false })).status, 200);
        assert.deepEqual(h.getState().configOnly, []);
      } finally {
        await h.stop();
      }
    });

    it('Anlegen nimmt configOnly an (Standard false) und lehnt Fremdtypen mit 400 ab', async () => {
      const { h, post } = await setup();
      try {
        let res = await post('/api/hosts', { alias: 'neu1', options: hn('10.0.0.9'), configOnly: true });
        assert.equal(res.status, 200);
        assert.deepEqual(h.getState().configOnly, ['neu1']);
        res = await post('/api/hosts', { alias: 'neu2', options: hn('10.0.0.9') });
        assert.equal(res.status, 200);
        assert.deepEqual(h.getState().configOnly, ['neu1']);
        assert.ok(h.getState().presetChecked.includes('neu2'));
        const calls = h.hostFileCalls.length;
        res = await post('/api/hosts', { alias: 'neu3', options: hn('10.0.0.9'), configOnly: 1 });
        assert.equal(res.status, 400);
        assert.deepEqual(await res.json(), { error: 'Ungültiger Wert für configOnly.' });
        assert.equal(h.hostFileCalls.length, calls);
      } finally {
        await h.stop();
      }
    });

    it('Bearbeiten setzt configOnly nur bei Angabe, zieht beim Umbenennen mit und lehnt Fremdtypen ab', async () => {
      const { h, post } = await setup({
        initialState: { seeded: true, groups: [], hostGroup: {}, favorites: [], presetChecked: ['docker1'] }
      });
      try {
        let res = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1'), configOnly: true });
        assert.equal(res.status, 200);
        assert.deepEqual(h.getState().configOnly, ['docker1']);
        res = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.2') });
        assert.equal(res.status, 200);
        assert.deepEqual(h.getState().configOnly, ['docker1']);

        const calls = h.hostFileCalls.length;
        res = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1'), configOnly: 'nein' });
        assert.equal(res.status, 400);
        assert.deepEqual(await res.json(), { error: 'Ungültiger Wert für configOnly.' });
        assert.equal(h.hostFileCalls.length, calls);

        res = await post('/api/hosts/update', { alias: 'docker1', newAlias: 'docker9', options: hn('10.0.0.1') });
        assert.equal(res.status, 200);
        assert.deepEqual(h.getState().configOnly, ['docker9']);

        res = await post('/api/hosts/update', { alias: 'docker1', options: hn('10.0.0.1'), configOnly: false });
        assert.equal(res.status, 200);
      } finally {
        await h.stop();
      }
    });
  });
});

describe('Einhängen bei Zugriff (#15)', () => {
  const folder = { kind: 'ssh', alias: 'docker1', path: '/opt/app' };
  const whole = { kind: 'ssh', alias: 'docker1' };
  const ON = { idleMinutes: 10, followSymlinks: false };
  const NAME = onAccessName(folder);
  const WHOLE_NAME = onAccessName(whole);
  const managedHost = (alias) => ({
    alias,
    sourceFile: '/h/.ssh/hostbuddy.config',
    options: [{ key: 'HostName', value: '10.0.0.1' }],
    block: { file: '/h/.ssh/hostbuddy.config', start: 2, end: 4 },
    sharedBlock: false,
    managed: true
  });
  const baseState = (extra = {}) => ({ seeded: true, groups: [], hostGroup: {}, favorites: [], ...extra });
  // Gespeichertes Ziel mit Einhängen bei Zugriff, wie setTarget es ablegt.
  const armedTarget = (entry, target, onAccess = { idleMinutes: 10 }) => ({ ...entry, target, shared: true, onAccess });
  const coded = (code, message) => Object.assign(new Error(message), { code });
  const busy = (p) => Object.assign(coded('MOUNT_FAILED', `Ziel ist belegt: ${p}`), { permanent: true });
  // Aufrufe mit Seitenwirkung (ohne Prüfungen wie checkConnection und fstabAt).
  const sideEffects = (h) => h.onAccessCalls.filter(([fn]) => ['arm', 'disarm', 'syncLink', 'unmount', 'mountNow'].includes(fn));

  async function setup(overrides = {}) {
    const syncCalls = [];
    const automountService = { sync: async (count) => { syncCalls.push(count); return {}; } };
    const h = makeHarness({
      initialState: baseState(),
      hostsResult: { hosts: [managedHost('docker1')], groupHints: {}, complete: true },
      ...overrides,
      deps: { automountService, ...overrides.deps }
    });
    const baseUrl = await h.start();
    const cookie = await authCookie(baseUrl);
    const post = (route, body) => fetch(`${baseUrl}${route}`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-SSM': '1' },
      body: JSON.stringify(body)
    });
    const get = (route) => fetch(`${baseUrl}${route}`, { headers: { Cookie: cookie } });
    const at = (rel) => path.join(h.home, rel);
    return { h, post, get, syncCalls, at };
  }

  describe('POST /api/targets', () => {
    it('lehnt ungültige Angaben, SMB und fehlendes Ziel mit 400 INVALID ab – ohne Helferaufruf', async () => {
      const { h, post } = await setup({ initialState: baseState({ smb: [{ host: 'nas.local', user: '', domain: '' }] }) });
      try {
        const bad = [{ idleMinutes: 0 }, { idleMinutes: 1441 }, { idleMinutes: 1.5 }, { idleMinutes: '10' }, { idleMinutes: 10, followSymlinks: 'ja' }, 'an', [10]];
        for (const onAccess of bad) {
          const res = await post('/api/targets', { entry: folder, target: '~/p/app', shared: true, onAccess });
          assert.equal(res.status, 400, JSON.stringify(onAccess));
          assert.equal((await res.json()).code, 'INVALID', JSON.stringify(onAccess));
        }
        let res = await post('/api/targets', { entry: { kind: 'smb', host: 'nas.local', share: 'F' }, target: '~/f', shared: false, onAccess: ON });
        assert.equal(res.status, 400);
        assert.equal((await res.json()).code, 'INVALID');
        res = await post('/api/targets', { entry: folder, target: null, shared: true, onAccess: ON });
        assert.equal(res.status, 400);
        assert.equal((await res.json()).code, 'INVALID');
        assert.deepEqual(h.onAccessCalls, []);
        assert.equal(h.getState().targets, undefined);
      } finally {
        await h.stop();
      }
    });

    for (const [title, overrides, expected] of [
      ['fehlender Helfer → 409 UNAVAILABLE', { onAccess: { available: () => false } },
        { error: 'Dafür fehlt der Helfer: sudo bin/install-automount', code: 'UNAVAILABLE', field: 'onAccess' }],
      ['gemerktes Passwort → 409 PASSWORD', { initialState: baseState({ passwords: ['docker1'] }) },
        { error: 'Nicht mit gemerktem Passwort: Beim Zugriff kann niemand nachfragen.', code: 'PASSWORD', field: 'onAccess' }],
      ['fstab-Automount → 409 FSTAB mit Unit', { onAccess: { fstabAt: () => ({ unit: 'home-u-p-app.automount' }) } },
        { error: 'Automount aus /etc/fstab – dort entfernen, um ihn hier zu verwalten.', code: 'FSTAB', unit: 'home-u-p-app.automount', field: 'target' }],
      ['Verbindungsfehler → 409 MOUNT_FAILED mit dessen Text',
        { onAccess: { checkConnection: async () => { throw coded('MOUNT_FAILED', 'Permission denied (publickey).'); } } },
        { error: 'Permission denied (publickey).', code: 'MOUNT_FAILED', field: 'onAccess' }]
    ]) {
      it(`lehnt ab: ${title}, ohne arm und ohne Speichern`, async () => {
        const { h, post } = await setup(overrides);
        try {
          const res = await post('/api/targets', { entry: folder, target: '~/p/app', shared: false, onAccess: ON });
          assert.equal(res.status, 409);
          assert.deepEqual(await res.json(), expected);
          assert.deepEqual(sideEffects(h), []);
          assert.equal(h.getState().targets, undefined);
        } finally {
          await h.stop();
        }
      });
    }

    it('lehnt einen eingehängten Automount (409 MOUNTED) und ein doppeltes Ziel im Trockenlauf ab, bevor geprüft wird', async () => {
      const { h, post } = await setup({
        initialState: baseState({ targets: [{ ...whole, target: '~/p/app' }] }),
        mounted: [{ alias: 'docker1', remotePath: '/srv', mountpoint: '/h/p/srv', partial: true, onAccess: true }]
      });
      try {
        let res = await post('/api/targets', { entry: { ...folder, path: '/srv' }, target: '~/p/srv', shared: true, onAccess: ON });
        assert.equal(res.status, 409);
        assert.equal((await res.json()).code, 'MOUNTED');
        res = await post('/api/targets', { entry: folder, target: '~/p/app', shared: true, onAccess: ON });
        assert.equal(res.status, 400);
        assert.deepEqual(await res.json(), { error: 'Ziel ist schon vergeben an docker1.', code: 'CONFLICT', field: 'target' });
        assert.deepEqual(h.onAccessCalls, []);
        assert.deepEqual(h.getState().targets, [{ ...whole, target: '~/p/app' }]);
      } finally {
        await h.stop();
      }
    });

    it('prüft fstab am aufgelösten Ziel (echter Elternordner), damit ein verlinktes Home passt', async () => {
      const { h, post, at } = await setup();
      try {
        fs.mkdirSync(at('echt'));
        fs.symlinkSync(at('echt'), at('link'));
        assert.equal((await post('/api/targets', { entry: folder, target: '~/link/app', shared: true, onAccess: ON })).status, 200);
        const checked = h.onAccessCalls.filter(([fn]) => fn === 'fstabAt');
        assert.deepEqual(checked, [['fstabAt', path.join(fs.realpathSync(at('echt')), 'app')]]);
      } finally {
        await h.stop();
      }
    });

    it('Einschalten prüft die Verbindung, ruft arm und dann syncLink, speichert und gleicht den Dienst ab', async () => {
      const { h, post, syncCalls, at } = await setup();
      try {
        let res = await post('/api/targets', { entry: folder, target: '~/p/app', shared: false, onAccess: ON });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { ok: true });
        assert.deepEqual(h.onAccessCalls.map(([fn]) => fn), ['fstabAt', 'checkConnection', 'arm', 'syncLink']);
        assert.deepEqual(h.onAccessCalls[1], ['checkConnection', 'docker1']);
        assert.deepEqual(sideEffects(h), [
          ['arm', { name: NAME, alias: 'docker1', remotePath: '/opt/app', idleMinutes: 10, followSymlinks: false }],
          ['syncLink', at('p/app'), NAME, true]
        ]);
        assert.deepEqual(h.getState().targets, [armedTarget(folder, '~/p/app')]);
        assert.deepEqual(syncCalls, [1]);

        res = await post('/api/targets', { entry: whole, target: '~/p/host', shared: true, onAccess: { idleMinutes: 5, followSymlinks: true } });
        assert.equal(res.status, 200);
        assert.deepEqual(sideEffects(h).slice(2), [
          ['arm', { name: WHOLE_NAME, alias: 'docker1', remotePath: '/', idleMinutes: 5, followSymlinks: true }],
          ['syncLink', at('p/host'), WHOLE_NAME, true]
        ]);
        assert.deepEqual(h.getState().targets.at(-1), armedTarget(whole, '~/p/host', { idleMinutes: 5, followSymlinks: true }));
        assert.deepEqual(syncCalls, [1, 2]);
      } finally {
        await h.stop();
      }
    });

    it('Ziel ist Ordner mit Inhalt: 400 »Ziel ist belegt: …«, disarm, Zustand unverändert', async () => {
      const { h, post, syncCalls, at } = await setup({
        onAccess: { syncLink: (p, _name, wanted) => { if (wanted) throw busy(p); } }
      });
      try {
        const res = await post('/api/targets', { entry: folder, target: '~/p/app', shared: true, onAccess: ON });
        assert.equal(res.status, 400);
        assert.deepEqual(await res.json(), { error: `Ziel ist belegt: ${at('p/app')}`, code: 'INVALID', field: 'target' });
        assert.deepEqual(sideEffects(h).map(([fn]) => fn), ['arm', 'syncLink', 'disarm']);
        assert.deepEqual(sideEffects(h).at(-1), ['disarm', NAME]);
        assert.equal(h.getState().targets, undefined);
        assert.deepEqual(syncCalls, []);
      } finally {
        await h.stop();
      }
    });

    it('Zielwechsel: erst neuer Link, dann alter weg, ohne neues arm; auf belegtes Ziel bleibt alles beim Alten', async () => {
      const initialState = baseState({ targets: [armedTarget(folder, '~/p/a')] });
      let { h, post, at } = await setup({ initialState, onAccessStates: { [NAME]: 'waiting' } });
      try {
        const res = await post('/api/targets', { entry: folder, target: '~/p/b', shared: true, onAccess: ON });
        assert.equal(res.status, 200);
        assert.deepEqual(sideEffects(h), [['syncLink', at('p/b'), NAME, true], ['syncLink', at('p/a'), NAME, false]]);
        assert.deepEqual(h.getState().targets, [armedTarget(folder, '~/p/b')]);
      } finally {
        await h.stop();
      }

      ({ h, post, at } = await setup({
        initialState,
        onAccessStates: { [NAME]: 'waiting' },
        onAccess: { syncLink: (p, _name, wanted) => { if (wanted) throw busy(p); } }
      }));
      try {
        const res = await post('/api/targets', { entry: folder, target: '~/p/b', shared: true, onAccess: ON });
        assert.equal(res.status, 400);
        assert.deepEqual(await res.json(), { error: `Ziel ist belegt: ${at('p/b')}`, code: 'INVALID', field: 'target' });
        // Der alte Link bleibt, der Automount bleibt scharf.
        assert.deepEqual(sideEffects(h), [['syncLink', at('p/b'), NAME, true]]);
        assert.deepEqual(h.getState().targets, initialState.targets);
      } finally {
        await h.stop();
      }
    });

    it('Leerlauf oder Symlink-Haken geändert bzw. nicht scharf → arm erneut', async () => {
      const { h, post, at } = await setup({
        initialState: baseState({ targets: [armedTarget(folder, '~/p/a')] }),
        onAccessStates: { [NAME]: 'waiting' }
      });
      try {
        assert.equal((await post('/api/targets', { entry: folder, target: '~/p/a', shared: true, onAccess: { idleMinutes: 20 } })).status, 200);
        assert.deepEqual(sideEffects(h), [
          ['arm', { name: NAME, alias: 'docker1', remotePath: '/opt/app', idleMinutes: 20, followSymlinks: false }],
          ['syncLink', at('p/a'), NAME, true]
        ]);
        assert.deepEqual(h.getState().targets, [armedTarget(folder, '~/p/a', { idleMinutes: 20 })]);

        h.onAccessCalls.length = 0;
        assert.equal((await post('/api/targets', { entry: folder, target: '~/p/a', shared: true, onAccess: { idleMinutes: 20, followSymlinks: true } })).status, 200);
        assert.deepEqual(sideEffects(h).map(([fn]) => fn), ['arm', 'syncLink']);

        // Unverändert, aber nicht scharf (z. B. vor dem ersten Login-Lauf): Speichern schaltet scharf.
        h.onAccessStates.delete(NAME);
        h.onAccessCalls.length = 0;
        assert.equal((await post('/api/targets', { entry: folder, target: '~/p/a', shared: true, onAccess: { idleMinutes: 20, followSymlinks: true } })).status, 200);
        assert.deepEqual(sideEffects(h).map(([fn]) => fn), ['arm', 'syncLink']);
      } finally {
        await h.stop();
      }
    });

    it('Abschalten und Ziel entfernen: erst disarm, dann Link weg; scheitert disarm, bleibt der Zustand', async () => {
      const initialState = baseState({ targets: [armedTarget(folder, '~/p/a')] });
      let { h, post, syncCalls, at } = await setup({ initialState, onAccessStates: { [NAME]: 'waiting' } });
      try {
        let res = await post('/api/targets', { entry: folder, target: '~/p/a', shared: true });
        assert.equal(res.status, 200);
        assert.deepEqual(sideEffects(h), [['disarm', NAME], ['syncLink', at('p/a'), NAME, false]]);
        assert.deepEqual(h.getState().targets, [{ ...folder, target: '~/p/a', shared: true }]);
        assert.deepEqual(syncCalls, [0]);

        h.setState(initialState);
        h.onAccessCalls.length = 0;
        res = await post('/api/targets', { entry: folder, target: null, shared: false, onAccess: null });
        assert.equal(res.status, 200);
        assert.deepEqual(sideEffects(h), [['disarm', NAME], ['syncLink', at('p/a'), NAME, false]]);
        assert.deepEqual(h.getState().targets, []);
        assert.equal(h.onAccessCalls.some(([fn]) => fn === 'checkConnection'), false);
      } finally {
        await h.stop();
      }

      ({ h, post, syncCalls } = await setup({
        initialState,
        onAccess: { disarm: async () => { throw coded('MOUNT_FAILED', 'Bei Zugriff einhängen ließ sich nicht abbauen: kaputt'); } }
      }));
      try {
        const res = await post('/api/targets', { entry: folder, target: '~/p/a', shared: true });
        assert.equal(res.status, 502);
        assert.deepEqual(await res.json(), { error: 'Bei Zugriff einhängen ließ sich nicht abbauen: kaputt', code: 'MOUNT_FAILED', field: 'onAccess' });
        assert.deepEqual(sideEffects(h), [['disarm', NAME]]);
        assert.deepEqual(h.getState().targets, initialState.targets);
        assert.deepEqual(syncCalls, []);
      } finally {
        await h.stop();
      }
    });

    it('Abschalten ohne Helfer: Zustand »off« → kein disarm, Link weg, onAccess entfernt', async () => {
      const initialState = baseState({ targets: [armedTarget(folder, '~/p/a')] });
      let { h, post, at } = await setup({ initialState, onAccess: { available: () => false } });
      try {
        const res = await post('/api/targets', { entry: folder, target: '~/p/a', shared: true });
        assert.equal(res.status, 200);
        assert.deepEqual(sideEffects(h), [['syncLink', at('p/a'), NAME, false]]);
        assert.deepEqual(h.getState().targets, [{ ...folder, target: '~/p/a', shared: true }]);
      } finally {
        await h.stop();
      }

      // Ohne Helfer, aber nicht »off«: wie bisher disarm versuchen (und scheitern lassen).
      ({ h, post } = await setup({
        initialState,
        onAccessStates: { [NAME]: 'waiting' },
        onAccess: { available: () => false, disarm: async () => { throw coded('MOUNT_FAILED', 'Dafür fehlt der Helfer: sudo bin/install-automount'); } }
      }));
      try {
        const res = await post('/api/targets', { entry: folder, target: '~/p/a', shared: true });
        assert.equal(res.status, 502);
        assert.deepEqual(sideEffects(h), [['disarm', NAME]]);
        assert.deepEqual(h.getState().targets, initialState.targets);
      } finally {
        await h.stop();
      }
    });

    it('Einschalten mit unzulässigem entfernten Pfad (Komma) → 400 INVALID, kein Helferaufruf', async () => {
      const { h, post } = await setup();
      try {
        const res = await post('/api/targets', { entry: { ...folder, path: '/opt/a,b' }, target: '~/p/a', shared: true, onAccess: ON });
        assert.equal(res.status, 400);
        const body = await res.json();
        assert.equal(body.code, 'INVALID');
        assert.equal(body.field, 'onAccess');
        assert.match(body.error, /^Dieser Ordner lässt sich nicht bei Zugriff einhängen: /);
        assert.deepEqual(h.onAccessCalls, []);
        assert.equal(h.getState().targets, undefined);
      } finally {
        await h.stop();
      }
    });

    it('Scharfschalten scheitert: Fehler gehört zu »Bei Zugriff einhängen« (field onAccess), nichts gespeichert', async () => {
      const { h, post } = await setup({ onAccess: { arm: async () => { throw coded('MOUNT_FAILED', 'Bei Zugriff einhängen ließ sich nicht einrichten: kaputt'); } } });
      try {
        const res = await post('/api/targets', { entry: folder, target: '~/p/a', shared: true, onAccess: ON });
        assert.equal(res.status, 502);
        assert.deepEqual(await res.json(), { error: 'Bei Zugriff einhängen ließ sich nicht einrichten: kaputt', code: 'MOUNT_FAILED', field: 'onAccess' });
        assert.equal(h.getState().targets, undefined);
      } finally {
        await h.stop();
      }
    });

    it('allgemeine Fehler ohne Feld: eingehängt (MOUNTED) bleibt unten im Dialog', async () => {
      const { h, post } = await setup({ mounted: [{ alias: 'docker1', remotePath: '/opt/app', mountpoint: '/h/p/a', partial: true }] });
      try {
        const res = await post('/api/targets', { entry: folder, target: '~/p/a', shared: false });
        assert.equal(res.status, 409);
        assert.equal('field' in (await res.json()), false);
      } finally {
        await h.stop();
      }
    });

    it('ohne onAccess vorher und nachher: keine Helferaufrufe, kein Dienstabgleich', async () => {
      const { h, post, syncCalls } = await setup();
      try {
        assert.equal((await post('/api/targets', { entry: folder, target: '~/p/a', shared: false })).status, 200);
        assert.deepEqual(h.onAccessCalls, []);
        assert.deepEqual(syncCalls, []);
      } finally {
        await h.stop();
      }
    });
  });

  it('⚓ einschalten und Passwort merken werden bei onAccess abgelehnt', async () => {
    const { h, post } = await setup({ initialState: baseState({ targets: [armedTarget(folder, '~/p/a')] }) });
    try {
      let res = await post('/api/persistent', { entry: folder, persistent: true });
      assert.equal(res.status, 400);
      assert.deepEqual(await res.json(), { error: 'Wird bei Zugriff eingehängt.', code: 'CONFLICT' });
      assert.equal(h.getState().persistent, undefined);

      // Auch wenn nur ein Ordner des Hosts bei Zugriff eingehängt wird.
      res = await post('/api/hosts/password', { alias: 'DOCKER1', password: 'geheim' });
      assert.equal(res.status, 409);
      assert.deepEqual(await res.json(), { error: 'Erst »Bei Zugriff einhängen« ausschalten.', code: 'CONFLICT' });
      assert.deepEqual(h.secretCalls, []);
    } finally {
      await h.stop();
    }
  });

  describe('Host löschen, umbenennen, Nur Konfiguration', () => {
    const armedState = () => baseState({ targets: [armedTarget(whole, '~/p/h'), armedTarget(folder, '~/p/a')] });

    it('Löschen baut nach dem Entfernen ab und gleicht den Dienst ab; Fehler als note', async () => {
      let { h, post, syncCalls, at } = await setup({ initialState: armedState() });
      try {
        const res = await post('/api/hosts/delete', { alias: 'docker1' });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { ok: true, backupPath: null });
        assert.deepEqual(h.hostFileCalls.map((c) => c.fn), ['remove']);
        assert.deepEqual(sideEffects(h), [
          ['disarm', WHOLE_NAME], ['syncLink', at('p/h'), WHOLE_NAME, false],
          ['disarm', NAME], ['syncLink', at('p/a'), NAME, false]
        ]);
        assert.deepEqual(syncCalls, [0]);
      } finally {
        await h.stop();
      }

      ({ h, post, syncCalls, at } = await setup({
        initialState: armedState(),
        onAccess: { disarm: async () => { throw coded('MOUNT_FAILED', 'abbauen kaputt'); } }
      }));
      try {
        const res = await post('/api/hosts/delete', { alias: 'docker1' });
        assert.equal(res.status, 200);
        const { note } = await res.json();
        assert.match(note, /docker1: abbauen kaputt/);
        assert.match(note, /docker1: \/opt\/app: abbauen kaputt/);
      } finally {
        await h.stop();
      }

      // Scheitert disarm, wird der Link trotzdem entfernt; die Meldung bleibt als note.
      ({ h, post, at } = await setup({
        initialState: armedState(),
        onAccess: { disarm: async () => { throw coded('MOUNT_FAILED', 'abbauen kaputt'); } }
      }));
      try {
        const res = await post('/api/hosts/delete', { alias: 'docker1' });
        assert.equal(res.status, 200);
        assert.match((await res.json()).note, /docker1: abbauen kaputt/);
        assert.deepEqual(h.onAccessCalls.filter(([fn]) => fn === 'syncLink').map((c) => c.slice(1)), [
          [at('p/h'), WHOLE_NAME, false],
          [at('p/a'), NAME, false]
        ]);
      } finally {
        await h.stop();
      }

      // Ohne Fehler im Konfigurationsschritt kein Abbau.
      ({ h, post } = await setup({ initialState: armedState(), hostFileError: Object.assign(new Error('x'), { code: 'EACCES' }) }));
      try {
        assert.equal((await post('/api/hosts/delete', { alias: 'docker1' })).status, 500);
        assert.deepEqual(h.onAccessCalls, []);
      } finally {
        await h.stop();
      }
    });

    it('Umbenennen baut unter dem alten Namen ab und unter dem neuen auf; Fehler als note', async () => {
      const NEW = onAccessName({ alias: 'docker2', path: '/opt/app' });
      let { h, post, at } = await setup({ initialState: baseState({ targets: [armedTarget(folder, '~/p/a')] }) });
      try {
        let res = await post('/api/hosts/update', { alias: 'docker1', options: [{ key: 'HostName', value: '10.0.0.2' }] });
        assert.equal(res.status, 200);
        assert.deepEqual(h.onAccessCalls, [], 'ohne Umbenennen kein Umbau');

        res = await post('/api/hosts/update', { alias: 'docker1', newAlias: 'docker2', options: [{ key: 'HostName', value: '10.0.0.1' }] });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { ok: true, backupPath: null });
        assert.deepEqual(sideEffects(h), [
          ['disarm', NAME],
          ['syncLink', at('p/a'), NAME, false],
          ['arm', { name: NEW, alias: 'docker2', remotePath: '/opt/app', idleMinutes: 10, followSymlinks: false }],
          ['syncLink', at('p/a'), NEW, true]
        ]);
        assert.deepEqual(h.getState().targets, [armedTarget({ ...folder, alias: 'docker2' }, '~/p/a')]);
      } finally {
        await h.stop();
      }

      ({ h, post } = await setup({
        initialState: baseState({ targets: [armedTarget(folder, '~/p/a')] }),
        onAccess: { arm: async () => { throw coded('MOUNT_FAILED', 'Bei Zugriff einhängen ließ sich nicht einrichten: kaputt'); } }
      }));
      try {
        const res = await post('/api/hosts/update', { alias: 'docker1', newAlias: 'docker2', options: [{ key: 'HostName', value: '10.0.0.1' }] });
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.match(body.note, /docker2: \/opt\/app: Bei Zugriff einhängen ließ sich nicht einrichten: kaputt/);
        assert.equal(h.getState().targets[0].alias, 'docker2');
      } finally {
        await h.stop();
      }
    });

    it('Nur Konfiguration baut ab (und beim Aufheben wieder auf), dann Dienstabgleich; Fehler als note', async () => {
      let { h, post, syncCalls, at } = await setup({ initialState: baseState({ targets: [armedTarget(folder, '~/p/a')] }) });
      try {
        let res = await post('/api/hosts/config-only', { alias: 'docker1', configOnly: true });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { ok: true });
        assert.deepEqual(sideEffects(h), [['disarm', NAME], ['syncLink', at('p/a'), NAME, false]]);
        assert.deepEqual(syncCalls, [0]);

        h.onAccessCalls.length = 0;
        res = await post('/api/hosts/config-only', { alias: 'docker1', configOnly: true });
        assert.equal(res.status, 200);
        assert.deepEqual(h.onAccessCalls, [], 'unverändert: kein Umbau');

        res = await post('/api/hosts/config-only', { alias: 'docker1', configOnly: false });
        assert.equal(res.status, 200);
        assert.deepEqual(sideEffects(h), [
          ['arm', { name: NAME, alias: 'docker1', remotePath: '/opt/app', idleMinutes: 10, followSymlinks: false }],
          ['syncLink', at('p/a'), NAME, true]
        ]);
        assert.deepEqual(syncCalls, [0, 0, 1]);
      } finally {
        await h.stop();
      }

      ({ h, post } = await setup({
        initialState: baseState({ targets: [armedTarget(folder, '~/p/a')] }),
        onAccess: { disarm: async () => { throw coded('MOUNT_FAILED', 'abbauen kaputt'); } }
      }));
      try {
        const res = await post('/api/hosts/config-only', { alias: 'docker1', configOnly: true });
        assert.equal(res.status, 200);
        assert.match((await res.json()).note, /docker1: \/opt\/app: abbauen kaputt/);
        assert.deepEqual(h.getState().configOnly, ['docker1']);
      } finally {
        await h.stop();
      }
    });
  });

  describe('Einhängen, Aushängen, Öffnen', () => {
    // Gemerktes Passwort samt kaputtem Schlüsselbund: Ein Aufruf von resolveCreds würde 401 liefern.
    const mountState = () => baseState({ targets: [armedTarget(folder, '~/p/a')], passwords: ['docker1'] });

    it('Einhängen schaltet bei Bedarf scharf und greift zu – ohne Zugangsdaten und sshfs', async () => {
      const { h, post, at } = await setup({ initialState: mountState(), secretsGetError: new Error('kein Schlüsselbund') });
      try {
        let res = await post('/api/mount', { alias: 'docker1', path: '/opt/app' });
        assert.equal(res.status, 200);
        assert.equal((await res.json()).ok, true);
        assert.deepEqual(sideEffects(h), [
          ['arm', { name: NAME, alias: 'docker1', remotePath: '/opt/app', idleMinutes: 10, followSymlinks: false }],
          ['syncLink', at('p/a'), NAME, true],
          ['mountNow', { name: NAME, alias: 'docker1' }]
        ]);
        assert.deepEqual(h.secretCalls, []);
        assert.deepEqual(h.mountCalls, []);

        h.onAccessStates.set(NAME, 'waiting');
        h.onAccessCalls.length = 0;
        res = await post('/api/mount', { alias: 'docker1', path: '/opt/app' });
        assert.equal(res.status, 200);
        assert.deepEqual(sideEffects(h), [['mountNow', { name: NAME, alias: 'docker1' }]]);
      } finally {
        await h.stop();
      }
    });

    it('Zeitlimit beim Einhängen liefert die Meldung und blockiert andere Routen nicht', async () => {
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const { h, post, get } = await setup({
        initialState: mountState(),
        onAccessStates: { [NAME]: 'waiting' },
        onAccess: {
          mountNow: async () => {
            await gate;
            throw coded('TIMEOUT', 'Server antwortet nicht (Zeitlimit beim Einhängen).');
          }
        }
      });
      try {
        const pending = post('/api/mount', { alias: 'docker1', path: '/opt/app' });
        const started = () => h.onAccessCalls.some(([fn]) => fn === 'mountNow');
        for (let i = 0; i < 200 && !started(); i++) await new Promise((r) => setTimeout(r, 5));
        assert.ok(started(), 'mountNow läuft');
        // Während das Einhängen hängt, antworten andere Routen.
        assert.equal((await get('/api/hosts')).status, 200);
        release();
        const res = await pending;
        assert.equal(res.status, 504);
        assert.deepEqual(await res.json(), { error: 'Server antwortet nicht (Zeitlimit beim Einhängen).', code: 'TIMEOUT' });
      } finally {
        release();
        await h.stop();
      }
    });

    it('Anmeldefehler beim Einhängen wird kein 401', async () => {
      const { h, post } = await setup({
        initialState: mountState(),
        onAccessStates: { [NAME]: 'waiting' },
        onAccess: { mountNow: async () => { throw coded('MOUNT_FAILED', 'Permission denied (publickey).'); } }
      });
      try {
        const res = await post('/api/mount', { alias: 'docker1', path: '/opt/app' });
        assert.equal(res.status, 502);
        assert.deepEqual(await res.json(), { error: 'Permission denied (publickey).', code: 'MOUNT_FAILED' });
      } finally {
        await h.stop();
      }
    });

    it('Aushängen eines eingehängten Automounts über den Helfer und pausieren, BUSY ohne Pause; sonst wie bisher', async () => {
      let { h, post } = await setup({ initialState: mountState(), onAccessStates: { [NAME]: 'mounted' } });
      try {
        let res = await post('/api/unmount', { alias: 'docker1', path: '/opt/app', lazy: true });
        assert.equal(res.status, 200);
        assert.deepEqual(sideEffects(h), [['unmount', NAME, { lazy: true }], ['disarm', NAME]]);
        assert.deepEqual(h.mountCalls, []);

        // Wartet nur: kein Helferaufruf, das normale Aushängen entscheidet (hier: Fake hängt aus).
        h.onAccessCalls.length = 0;
        res = await post('/api/unmount', { alias: 'docker1', path: '/opt/app' });
        assert.equal(res.status, 200);
        assert.deepEqual(sideEffects(h), []);
        assert.deepEqual(h.mountCalls, [{ unmount: 'docker1', opts: { lazy: false, path: '/opt/app' } }]);
      } finally {
        await h.stop();
      }

      ({ h, post } = await setup({
        initialState: mountState(),
        onAccessStates: { [NAME]: 'mounted' },
        onAccess: { unmount: async () => { throw coded('BUSY', 'Aushängen fehlgeschlagen: target is busy'); } }
      }));
      try {
        const res = await post('/api/unmount', { alias: 'docker1', path: '/opt/app' });
        assert.equal(res.status, 409);
        assert.deepEqual(await res.json(), { error: 'Aushängen fehlgeschlagen: target is busy', code: 'BUSY' });
        // Belegt: nichts ausgehängt, also bleibt der Automount scharf.
        assert.deepEqual(sideEffects(h), [['unmount', NAME, { lazy: false }]]);
      } finally {
        await h.stop();
      }
    });

    it('POST /api/open mit code öffnet den Linkpfad eines eingehängten Automounts', async () => {
      const link = '/home/u/p/a';
      const { h, post } = await setup({
        initialState: mountState(),
        mounted: [{ alias: 'docker1', remotePath: '/opt/app', mountpoint: link, partial: true, onAccess: true }]
      });
      try {
        const res = await post('/api/open', { alias: 'docker1', path: '/opt/app', kind: 'code' });
        assert.equal(res.status, 200);
        assert.equal((await res.json()).path, link);
        assert.deepEqual(h.workspaceCalls, [{ folder: link, mode: 'replace' }]);
      } finally {
        await h.stop();
      }
    });
  });

  it('POST /api/local-dirs listet Ordner im Home, sperrt das Basisverzeichnis und weist Fremdes ab', async () => {
    const { h, post } = await setup();
    try {
      fs.mkdirSync(path.join(h.home, 'projekte'), { recursive: true });
      fs.mkdirSync(path.join(h.home, 'mnt'), { recursive: true });
      const res = await post('/api/local-dirs', { path: '' });
      assert.equal(res.status, 200);
      const { dirs } = await res.json();
      assert.equal(dirs.find((d) => d.name === 'projekte').blocked, false);
      assert.equal(dirs.find((d) => d.name === 'mnt').blocked, true);
      const bad = await post('/api/local-dirs', { path: '../..' });
      assert.equal(bad.status, 400);
      assert.equal((await bad.json()).code, 'INVALID');
    } finally {
      await h.stop();
    }
  });

  it('Ansicht liefert waiting, fstabUnit je Ziel und onAccessAvailable', async () => {
    const targets = [armedTarget(whole, '~/p/h'), armedTarget(folder, '~/p/a'), { ...folder, path: '/srv', target: '~/p/s' }];
    let { h, get, at } = await setup({
      initialState: baseState({ targets }),
      onAccessStates: { [WHOLE_NAME]: 'waiting', [NAME]: 'mounted' },
      onAccess: { fstabAt: (p) => (p.endsWith('/p/s') ? { unit: 'home-u-p-s.automount' } : null) }
    });
    try {
      const view = await (await get('/api/hosts')).json();
      const host = view.groups.flatMap((g) => g.hosts).find((x) => x.alias === 'docker1');
      assert.equal(host.onAccess, true);
      assert.equal(host.waiting, true);
      assert.deepEqual(host.onAccessPaths, ['/opt/app']);
      assert.deepEqual(host.waitingPaths, []);
      assert.deepEqual(view.targets.map((t) => [t.target, t.fstabUnit]), [['~/p/h', null], ['~/p/a', null], ['~/p/s', 'home-u-p-s.automount']]);
      assert.deepEqual(h.onAccessCalls.filter(([fn]) => fn === 'fstabAt').map(([, p]) => p), [at('p/h'), at('p/a'), at('p/s')]);
      assert.equal(view.onAccessAvailable, true);
      // Home-Verzeichnis für den Ziel-Dialog: er korrigiert eingegebene Pfade zu »~/…«.
      assert.equal(view.home, h.home);
    } finally {
      await h.stop();
    }

    ({ h, get } = await setup({ onAccess: { available: () => false } }));
    try {
      assert.equal((await (await get('/api/hosts')).json()).onAccessAvailable, false);
    } finally {
      await h.stop();
    }
  });
});
