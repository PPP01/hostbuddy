import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeTempHome } from './helpers.js';
import { endpointPath, writeEndpoint } from '../server/endpoint.js';
import { ensure, isStale, liveEndpoint, main } from '../server/client.js';

const KEY = 'b'.repeat(64);

// Kleiner Ersatz-Server: schreibt die Endpunktdatei, beantwortet /api/window und /api/quit.
function writeFakeServer(dir, { alreadyOpen = false } = {}) {
  const file = path.join(dir, 'fake-server.js');
  const endpointModule = pathToFileURL(path.resolve('server/endpoint.js')).href;
  fs.writeFileSync(
    file,
    `import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { endpointPath, writeEndpoint, removeEndpoint } from '${endpointModule}';
const file = endpointPath(process.env.HOME);
fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
const key = '${KEY}';
const server = http.createServer((req, res) => {
  if (req.headers['x-ssm-key'] !== key) { res.writeHead(401); res.end('{}'); return; }
  if (req.url === '/api/window') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(${alreadyOpen} ? { ok: true, alreadyOpen: true } : { ok: true })); return; }
  if (req.url === '/api/quit') { res.writeHead(200); res.end('{"ok":true}'); removeEndpoint(file, process.pid); setTimeout(() => process.exit(0), 20); return; }
  res.writeHead(404); res.end('{}');
});
server.listen(0, '127.0.0.1', () => writeEndpoint(file, { pid: process.pid, port: server.address().port, startedAt: Date.now(), key }));
`
  );
  return file;
}

async function quitIfRunning(home, serverEntry) {
  await main(['quit'], { home, serverEntry, quiet: true });
}

describe('client.js', () => {
  it('liveEndpoint verwirft fremde PIDs und falsche Protokolle', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const file = endpointPath(home);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeEndpoint(file, { pid: process.pid, port: 1, startedAt: 1, key: KEY });
      assert.equal(await liveEndpoint({ home, isOurProcess: () => false }), null);
      assert.equal((await liveEndpoint({ home, isOurProcess: () => true })).port, 1);
      fs.writeFileSync(file, JSON.stringify({ protocol: 99, pid: process.pid, port: 1, startedAt: 1, key: KEY }));
      assert.equal(await liveEndpoint({ home, isOurProcess: () => true }), null);
    } finally {
      cleanup();
    }
  });

  it('isStale erkennt Server-Code und Oberfläche, die neuer als der Serverstart sind', () => {
    const { home: root, cleanup } = makeTempHome();
    try {
      fs.mkdirSync(path.join(root, 'server/sub'), { recursive: true });
      fs.mkdirSync(path.join(root, 'ui/dist'), { recursive: true });
      const js = path.join(root, 'server/sub/x.js');
      const ui = path.join(root, 'ui/dist/index.html');
      fs.writeFileSync(js, '');
      fs.writeFileSync(ui, '');
      const old = new Date(1000000);
      fs.utimesSync(js, old, old);
      fs.utimesSync(ui, old, old);
      assert.equal(isStale({ startedAt: 2000000 }, root), false);
      const neu = new Date(3000000);
      fs.utimesSync(js, neu, neu);
      assert.equal(isStale({ startedAt: 2000000 }, root), true);
      fs.utimesSync(js, old, old);
      fs.utimesSync(ui, neu, neu);
      assert.equal(isStale({ startedAt: 2000000 }, root), true);
    } finally {
      cleanup();
    }
  });

  it('ensure übernimmt den Cache aus ssh-mounter, bevor es den neuen Cache-Ordner anlegt', async () => {
    const { home, cleanup } = makeTempHome();
    const serverEntry = writeFakeServer(home);
    try {
      fs.mkdirSync(path.join(home, '.cache/ssh-mounter/profile'), { recursive: true });
      fs.writeFileSync(path.join(home, '.cache/ssh-mounter/profile/Preferences'), '{}');
      await ensure({ home, serverEntry, env: { ...process.env, HOME: home }, stale: () => false });
      assert.equal(fs.existsSync(path.join(home, '.cache/ssh-mounter')), false);
      assert.ok(fs.existsSync(path.join(home, '.cache/hostdock/profile/Preferences')));
    } finally {
      await quitIfRunning(home, serverEntry);
      cleanup();
    }
  });

  it('ensure startet den Server einmal und startet ihn bei veraltetem Code neu', async () => {
    const { home, cleanup } = makeTempHome();
    const serverEntry = writeFakeServer(home);
    try {
      const a = await ensure({ home, serverEntry, env: { ...process.env, HOME: home }, stale: () => false });
      assert.equal(fs.statSync(path.join(home, '.cache/hostdock/server.log')).mode & 0o777, 0o600);
      const b = await ensure({ home, serverEntry, env: { ...process.env, HOME: home }, stale: () => false });
      assert.equal(b.pid, a.pid);
      const c = await ensure({ home, serverEntry, env: { ...process.env, HOME: home }, stale: () => true });
      assert.notEqual(c.pid, a.pid);
    } finally {
      await quitIfRunning(home, serverEntry);
      cleanup();
    }
  });

  it('main liefert die Exit-Codes für window, quit und ping', async () => {
    const { home, cleanup } = makeTempHome();
    const serverEntry = writeFakeServer(home, { alreadyOpen: true });
    const opts = { home, serverEntry, quiet: true };
    try {
      assert.equal(await main(['ping'], opts), 3);
      assert.equal(await main(['window'], opts), 3);
      await ensure({ home, serverEntry, env: { ...process.env, HOME: home }, stale: () => false });
      assert.equal(await main(['ping'], opts), 0);
      assert.equal(await main(['window'], opts), 4);
      assert.equal(await main(['quit'], opts), 0);
      assert.equal(await main(['ping'], opts), 3);
      assert.equal(await main(['unbekannt'], opts), 1);
    } finally {
      await quitIfRunning(home, serverEntry);
      cleanup();
    }
  });
});
