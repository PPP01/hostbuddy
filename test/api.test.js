import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { createGuard } from '../server/security.js';
import { createApp } from '../server/api.js';

function makeHarness(overrides = {}) {
  const { home, cleanup } = makeTempHome();
  const uiDir = path.join(home, 'ui-dist');
  fs.mkdirSync(path.join(uiDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(uiDir, 'index.html'), '<h1>UI</h1>', 'utf8');
  fs.writeFileSync(path.join(uiDir, 'assets/x.js'), 'export const x = 1;', 'utf8');
  fs.writeFileSync(path.join(uiDir, 'assets/x.css'), 'body {}', 'utf8');
  fs.writeFileSync(path.join(uiDir, 'assets/x.svg'), '<svg></svg>', 'utf8');

  let state = overrides.initialState ?? { seeded: true, groups: ['Docker'], hostGroup: { docker1: 'Docker' }, defaultPath: { docker1: '/docker-data' } };
  let saveCalls = 0;
  const events = { connected: 0, disconnected: 0 };
  const mountCalls = [];
  const openCalls = [];
  const addCalls = [];

  const deps = {
    guard: null,
    mounts: {
      list: () => overrides.mounted ?? [],
      mount: async (alias) => {
        mountCalls.push(alias);
        if (overrides.mountError) throw overrides.mountError;
        return { alias, remotePath: '/', mountpoint: `/m/${alias}` };
      },
      unmount: async (alias, opts) => {
        if (overrides.unmountError) throw overrides.unmountError;
        mountCalls.push({ unmount: alias, opts });
      }
    },
    launcher: {
      openInCode: async (p) => { openCalls.push({ kind: 'code', p }); },
      openInFileManager: async (p) => { openCalls.push({ kind: 'files', p }); },
      openRemoteSsh: async (alias, rp) => { openCalls.push({ kind: 'remote', alias, rp }); }
    },
    loadHosts: () => overrides.hostsResult ?? {
      hosts: [{ alias: 'docker1', hostName: '10.0.0.1', sourceFile: 'c' }],
      groupHints: {},
      complete: true
    },
    addHost: async (input) => {
      addCalls.push(input);
      if (overrides.addError) throw overrides.addError;
      return { backupPath: null };
    },
    stateStore: {
      load: () => state,
      save: (next) => {
        saveCalls += 1;
        if (overrides.saveError) throw overrides.saveError;
        state = next;
      }
    },
    listKeys: () => ['id_ed25519'],
    exists: overrides.exists ?? (async () => true),
    uiDir,
    onClientConnected: () => { events.connected += 1; },
    onClientDisconnected: () => { events.disconnected += 1; },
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
    addCalls,
    getSaveCalls: () => saveCalls,
    getState: () => state,
    async start() {
      await new Promise((resolve) => {
        server = http.createServer((req, res) => deps.app(req, res));
        server.listen(0, '127.0.0.1', () => {
          const { port } = server.address();
          hostHeader = `127.0.0.1:${port}`;
          deps.guard = createGuard({ bootstrapToken: 'tok123', hostHeader });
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

  it('sperrt Änderungen bei complete: false und speichert nicht unnötig', async () => {
    const h = makeHarness({
      hostsResult: { hosts: [{ alias: 'docker1', sourceFile: 'c' }], groupHints: {}, complete: false }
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
        body: JSON.stringify({ alias: 'neu', hostName: '10.0.0.2' })
      });
      assert.equal(r2.status, 409);
      assert.equal((await r2.json()).code, 'CONFIG_INCOMPLETE');
    } finally {
      await h.stop();
    }
  });

  it('prüft Gruppen, Standardpfade, Host-Anlage und Fehlercodes', async () => {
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

      assert.equal((await post('/api/hosts/default-path', { alias: 'docker1', path: '/a/../b' })).status, 400);
      assert.equal((await post('/api/hosts/default-path', { alias: 'gibtsnicht', path: '/a' })).status, 404);

      assert.equal((await post('/api/groups', { name: '' })).status, 400);
      assert.equal((await post('/api/groups', { name: 'Docker' })).status, 400);
      assert.equal((await post('/api/groups/rename', { name: 'Fehlt', newName: 'X' })).status, 404);
      assert.equal((await post('/api/groups/delete', { name: 'Fehlt' })).status, 404);
      assert.equal((await post('/api/groups/move', { name: 'Fehlt', delta: 1 })).status, 404);
      assert.equal((await post('/api/hosts/group', { alias: 'docker1', group: 'Fehlt' })).status, 404);

      const beforeSaves = h.getSaveCalls();
      assert.equal((await post('/api/groups', { name: 'Neu' })).status, 200);
      assert.equal(h.getSaveCalls(), beforeSaves + 1);

      // Doppelter Alias (case-insensitive) -> 409 CONFIG_DUPLICATE, addHost nicht aufgerufen
      const dup = await post('/api/hosts', { alias: 'Docker1', hostName: '10.0.0.2' });
      assert.equal(dup.status, 409);
      assert.equal((await dup.json()).code, 'CONFIG_DUPLICATE');
      assert.equal(h.addCalls.length, 0);

      // Ungültiger Alias -> 400
      assert.equal((await post('/api/hosts', { alias: '-bad', hostName: '10.0.0.2' })).status, 400);

      // Gültiger Host mit Gruppe und Standardpfad
      const created = await post('/api/hosts', {
        alias: 'docker2',
        hostName: '10.0.0.2',
        group: 'Docker',
        defaultPath: '/app'
      });
      assert.equal(created.status, 200);
      assert.equal(h.addCalls.length, 1);
      assert.equal(h.getState().hostGroup.docker2, 'Docker');
      assert.equal(h.getState().defaultPath.docker2, '/app');
    } finally {
      await h.stop();
    }
  });

  it('liefert 500 STATE_FAILED bei Speicherfehler nach Host-Anlage und 409 bei CONFIG_OVERRIDDEN/DUPLICATE', async () => {
    const errOvr = new Error('overridden');
    errOvr.code = 'CONFIG_OVERRIDDEN';
    const h1 = makeHarness({ addError: errOvr });
    const u1 = await h1.start();
    try {
      const c1 = await authCookie(u1);
      const r1 = await fetch(`${u1}/api/hosts`, {
        method: 'POST',
        headers: { Cookie: c1, 'X-SSM': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias: 'x1', hostName: '10.0.0.2' })
      });
      assert.equal(r1.status, 409);
      assert.equal((await r1.json()).code, 'CONFIG_OVERRIDDEN');
    } finally {
      await h1.stop();
    }

    const errDup = new Error('dup');
    errDup.code = 'CONFIG_DUPLICATE';
    const h2 = makeHarness({ addError: errDup });
    const u2 = await h2.start();
    try {
      const c2 = await authCookie(u2);
      const r2 = await fetch(`${u2}/api/hosts`, {
        method: 'POST',
        headers: { Cookie: c2, 'X-SSM': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias: 'x2', hostName: '10.0.0.2' })
      });
      assert.equal(r2.status, 409);
      assert.equal((await r2.json()).code, 'CONFIG_DUPLICATE');
    } finally {
      await h2.stop();
    }

    const h3 = makeHarness({ saveError: new Error('disk full') });
    const u3 = await h3.start();
    try {
      const c3 = await authCookie(u3);
      const r3 = await fetch(`${u3}/api/hosts`, {
        method: 'POST',
        headers: { Cookie: c3, 'X-SSM': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias: 'x3', hostName: '10.0.0.2', group: 'Docker' })
      });
      assert.equal(r3.status, 500);
      assert.equal((await r3.json()).code, 'STATE_FAILED');
      assert.equal(h3.addCalls.length, 1);
    } finally {
      await h3.stop();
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
      exists: async () => false,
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
        body: JSON.stringify({ alias: 'docker1', kind: 'code' })
      });
      assert.equal(openCode.status, 200);
      const openData = await openCode.json();
      assert.equal(openData.ok, true);
      assert.equal(openData.path, '/m/docker1');
      assert.ok(openData.note);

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
      assert.deepEqual(hUnmounted.openCalls, [{ kind: 'remote', alias: 'docker1', rp: '/docker-data' }]);
    } finally {
      await hUnmounted.stop();
    }
  });

  const SETTINGS_STATE = () => ({
    seeded: true,
    groups: ['Docker'],
    hostGroup: { docker1: 'Docker' },
    defaultPath: {},
    settings: { view: 'columns', buttons: 'both', theme: 'system' },
    collapsed: []
  });

  const postJson = (baseUrl, cookie, route, body, extraHeaders = { 'X-SSM': '1' }) =>
    fetch(`${baseUrl}${route}`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', ...extraHeaders },
      body: typeof body === 'string' ? body : JSON.stringify(body)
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

      const expected = { ...SETTINGS_STATE(), settings: { view: 'columns', buttons: 'both', theme: 'dark' }, collapsed: ['Docker'] };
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
