import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { cifsNotice, pathExists, procMountsNotice } from '../server/index.js';
import { procMountsReader } from '../server/procmounts.js';

// Ersatz-Browser: schreibt seine Argumente zeilenweise nach $FAKE_BROWSER_LOG.
function writeFakeBrowser(dir) {
  const file = path.join(dir, 'fake-browser');
  fs.writeFileSync(file, '#!/bin/sh\nprintf \'%s\\n\' "$@" >> "$FAKE_BROWSER_LOG"\n', { mode: 0o755 });
  return file;
}

// Feste Startdatei start.html; nur ein zweites gleichzeitiges Fenster bekommt start-<hex>.html.
const startFiles = (cacheDir) => fs.readdirSync(cacheDir).filter((f) => /^start(-[0-9a-f]{16})?\.html$/.test(f));

function startServer(home, extraEnv = {}) {
  const child = spawn('node', [path.resolve('server/index.js')], {
    env: {
      ...process.env,
      HOME: home,
      SSM_IDLE_GRACE_MS: '200',
      SSM_STARTUP_MS: '30000',
      ...extraEnv
    }
  });

  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });

  const ready = new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => {
      stdout += d.toString();
      const idx = stdout.indexOf('\n');
      if (idx !== -1) {
        resolve(stdout.slice(0, idx));
      }
    });
    child.once('exit', (code) => {
      reject(new Error(`Frühes Ende (${code}): ${stderr}`));
    });
  });

  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });

  return { child, ready, exited, getStdout: () => stdout, getStderr: () => stderr };
}

describe('pathExists', () => {
  it('liefert true/false für echte Pfade und wirft nie', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const f = path.join(home, 'da.txt');
      fs.writeFileSync(f, 'x', 'utf8');
      assert.equal(await pathExists(f), true);
      assert.equal(await pathExists(path.join(home, 'fehlt.txt')), false);
    } finally {
      cleanup();
    }
  });
});

describe('server/index.js', () => {
  it('meldet Startfehler auf stderr und beendet mit Code ungleich 0', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      fs.writeFileSync(path.join(home, '.cache'), 'blockiert', 'utf8');
      const srv = startServer(home);
      srv.ready.catch(() => {});
      const res = await srv.exited;
      assert.notEqual(res.code, 0);
      assert.ok(res.stderr.length > 0);
    } finally {
      cleanup();
    }
  });

  it('öffnet Fenster per API mit je eigenem Token, verhindert Zweitstart und beendet bei Leerlauf', async () => {
    const { home, cleanup } = makeTempHome();
    const browserLog = path.join(home, 'browser.log');
    const srv = startServer(home, { HOSTBUDDY_BROWSER: writeFakeBrowser(home), FAKE_BROWSER_LOG: browserLog });
    try {
      const readyLine = await srv.ready;
      const match = /^READY (.+\/\.cache\/hostbuddy\/endpoint\.json)$/.exec(readyLine);
      assert.ok(match, readyLine);
      const cacheDir = path.join(home, '.cache/hostbuddy');
      assert.equal(fs.statSync(cacheDir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(match[1]).mode & 0o777, 0o600);
      const ep = JSON.parse(fs.readFileSync(match[1], 'utf8'));
      assert.equal(ep.protocol, 1);
      assert.equal(ep.pid, srv.child.pid);
      assert.match(ep.key, /^[0-9a-f]{64}$/);
      assert.equal(srv.getStdout().includes(ep.key), false);
      assert.deepEqual(startFiles(cacheDir), []);

      const baseUrl = `http://127.0.0.1:${ep.port}`;
      const tray = { 'X-SSM-Key': ep.key, 'X-SSM': '1', 'Content-Type': 'application/json' };
      const openWindow = () => fetch(`${baseUrl}/api/window`, { method: 'POST', headers: tray, body: '{"force":true}' });

      // Zwei schnelle Fenster: zwei Startdateien, beide Tokens einzeln gültig
      assert.equal((await openWindow()).status, 200);
      assert.equal((await openWindow()).status, 200);
      const files = startFiles(cacheDir);
      assert.equal(files.length, 2);
      // Das erste Fenster nutzt die feste Datei (stabile Fensterkennung fürs Dock), das zweite eine Zufallsdatei.
      assert.ok(files.includes('start.html'), files.join(', '));
      assert.equal(files.filter((f) => /^start-[0-9a-f]{16}\.html$/.test(f)).length, 1);
      // Der Ersatz-Browser schreibt asynchron nach dem Start; kurz auf beide Aufrufe warten.
      const appLines = () => (fs.existsSync(browserLog) ? fs.readFileSync(browserLog, 'utf8') : '').split('\n').filter((l) => l.startsWith('--app='));
      for (let i = 0; i < 100 && appLines().length < 2; i += 1) await new Promise((r) => setTimeout(r, 20));
      const apps = appLines();
      assert.deepEqual(apps.sort(), files.map((f) => `--app=file://${path.join(cacheDir, f)}`).sort());
      const tokens = files.map((f) => {
        const full = path.join(cacheDir, f);
        assert.equal(fs.statSync(full).mode & 0o777, 0o600);
        const html = fs.readFileSync(full, 'utf8');
        assert.ok(html.includes(`action="${baseUrl}/auth"`));
        return /name="t"\s+value="([0-9a-f]{64})"/.exec(html)[1];
      });
      assert.notEqual(tokens[0], tokens[1]);

      const auth = (t) => fetch(`${baseUrl}/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `t=${t}`
      });
      const first = await auth(tokens[0]);
      assert.equal(first.status, 200);
      const cookie = first.headers.get('set-cookie').split(';')[0];
      assert.equal((await auth(tokens[0])).status, 403);
      assert.equal((await auth(tokens[1])).status, 200);
      assert.deepEqual(startFiles(cacheDir), []);

      // Zweiter Start -> Exit 1
      const srv2 = startServer(home);
      srv2.ready.catch(() => {});
      const res2 = await srv2.exited;
      assert.equal(res2.code, 1);
      assert.ok(res2.stderr.includes('HostBuddy läuft bereits.'));

      // Fenster verbunden -> /api/window ohne force öffnet keins
      const acW = new AbortController();
      await fetch(`${baseUrl}/api/events`, { headers: { Cookie: cookie }, signal: acW.signal });
      const again = await fetch(`${baseUrl}/api/window`, { method: 'POST', headers: tray, body: '{}' });
      assert.deepEqual(await again.json(), { ok: true, alreadyOpen: true });
      acW.abort();

      // Erweiterung hält den Server über die Leerlaufzeit hinaus am Leben
      const acT = new AbortController();
      await fetch(`${baseUrl}/api/events`, { headers: { 'X-SSM-Key': ep.key }, signal: acT.signal });
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(srv.child.exitCode, null);

      // Letzte Verbindung schließen -> beendet innerhalb von 2 s mit Code 0, Endpunktdatei weg
      acT.abort();
      const exitResult = await Promise.race([
        srv.exited,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Server nicht beendet')), 2000))
      ]);
      assert.equal(exitResult.code, 0);
      assert.equal(fs.existsSync(match[1]), false);
    } finally {
      try {
        srv.child.kill('SIGKILL');
      } catch {}
      cleanup();
    }
  });

  it('legt eine übrig gebliebene start.html mit 0600 neu an', async () => {
    const { home, cleanup } = makeTempHome();
    const cacheDir = path.join(home, '.cache/hostbuddy');
    fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    const stale = path.join(cacheDir, 'start.html');
    fs.writeFileSync(stale, 'alt', { mode: 0o644 });
    fs.chmodSync(stale, 0o644);
    const srv = startServer(home, { HOSTBUDDY_BROWSER: writeFakeBrowser(home), FAKE_BROWSER_LOG: path.join(home, 'b.log') });
    try {
      await srv.ready;
      const ep = JSON.parse(fs.readFileSync(path.join(cacheDir, 'endpoint.json'), 'utf8'));
      const headers = { 'X-SSM-Key': ep.key, 'X-SSM': '1', 'Content-Type': 'application/json' };
      const r = await fetch(`http://127.0.0.1:${ep.port}/api/window`, { method: 'POST', headers, body: '{"force":true}' });
      assert.equal(r.status, 200);
      assert.equal(fs.statSync(stale).mode & 0o777, 0o600);
      assert.match(fs.readFileSync(stale, 'utf8'), /name="t"\s+value="[0-9a-f]{64}"/);
    } finally {
      try {
        srv.child.kill('SIGKILL');
      } catch {}
      cleanup();
    }
  });

  it('beendet sich über /api/quit und räumt offene Startdateien weg', async () => {
    const { home, cleanup } = makeTempHome();
    const srv = startServer(home, { HOSTBUDDY_BROWSER: writeFakeBrowser(home), FAKE_BROWSER_LOG: path.join(home, 'b.log') });
    try {
      await srv.ready;
      const cacheDir = path.join(home, '.cache/hostbuddy');
      const ep = JSON.parse(fs.readFileSync(path.join(cacheDir, 'endpoint.json'), 'utf8'));
      const headers = { 'X-SSM-Key': ep.key, 'X-SSM': '1', 'Content-Type': 'application/json' };
      await fetch(`http://127.0.0.1:${ep.port}/api/window`, { method: 'POST', headers, body: '{"force":true}' });
      assert.equal(startFiles(cacheDir).length, 1);
      const r = await fetch(`http://127.0.0.1:${ep.port}/api/quit`, { method: 'POST', headers, body: '{}' });
      assert.equal(r.status, 200);
      const exitResult = await srv.exited;
      assert.equal(exitResult.code, 0);
      assert.deepEqual(startFiles(cacheDir), []);
      assert.equal(fs.existsSync(path.join(cacheDir, 'endpoint.json')), false);
    } finally {
      try {
        srv.child.kill('SIGKILL');
      } catch {}
      cleanup();
    }
  });
});

describe('server/index.js Migration', () => {
  it('schreibt eine alte state.json beim Start um und startet', async () => {
    const { home, cleanup } = makeTempHome();
    const statePath = path.join(home, '.config', 'hostbuddy', 'state.json');
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify({
      seeded: true,
      groups: ['Docker'],
      hostGroup: { docker1: 'Docker' },
      defaultPath: { docker1: '/srv' }
    }), 'utf8');
    const srv = startServer(home);
    try {
      await srv.ready;
      const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      assert.equal('defaultPath' in raw, false);
      assert.deepEqual(raw.favorites, []);
      assert.deepEqual(raw.groups, ['Docker']);
      assert.equal(raw.settings.codeOpen, 'replace');
    } finally {
      srv.child.kill('SIGKILL');
      await srv.exited;
      cleanup();
    }
  });
});

describe('server/index.js Übernahme aus hostdock', () => {
  it('übernimmt beim Start die Zustandsdatei aus ~/.config/hostdock', async () => {
    const { home, cleanup } = makeTempHome();
    const oldDir = path.join(home, '.config', 'hostdock');
    fs.mkdirSync(oldDir, { recursive: true });
    fs.writeFileSync(path.join(oldDir, 'state.json'), JSON.stringify({ seeded: true, groups: ['Alt'], hostGroup: {} }), 'utf8');
    const srv = startServer(home);
    try {
      await srv.ready;
      const raw = JSON.parse(fs.readFileSync(path.join(home, '.config', 'hostbuddy', 'state.json'), 'utf8'));
      assert.deepEqual(raw.groups, ['Alt']);
      assert.equal(fs.existsSync(oldDir), false);
    } finally {
      srv.child.kill('SIGKILL');
      await srv.exited;
      cleanup();
    }
  });
});

describe('server/index.js Migrationsfehler', () => {
  it('startet trotz nicht schreibbarem Zustandsordner und warnt auf stderr', async (t) => {
    if (process.getuid?.() === 0) return t.skip('root ignoriert Dateirechte');
    const { home, cleanup } = makeTempHome();
    const dir = path.join(home, '.config', 'hostbuddy');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ seeded: true, groups: [], hostGroup: {}, defaultPath: { a: '/x' } }), 'utf8');
    fs.chmodSync(dir, 0o500);
    const srv = startServer(home);
    try {
      await srv.ready;
      assert.match(srv.getStderr(), /Hinweis: state\.json konnte nicht migriert werden: /);
    } finally {
      srv.child.kill('SIGKILL');
      await srv.exited;
      fs.chmodSync(dir, 0o700);
      cleanup();
    }
  });
});

describe('procMountsReader', () => {
  it('liefert ohne SSM_PROC_MOUNTS undefined', () => {
    assert.equal(procMountsReader({}), undefined);
  });

  it('liest die Datei bei jedem Aufruf neu', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const f = path.join(home, 'proc');
      fs.writeFileSync(f, 'x:/ /m/x fuse.sshfs rw 0 0\n', 'utf8');
      const read = procMountsReader({ SSM_PROC_MOUNTS: f });
      assert.equal(read(), 'x:/ /m/x fuse.sshfs rw 0 0\n');
      fs.writeFileSync(f, '', 'utf8');
      assert.equal(read(), '');
    } finally {
      cleanup();
    }
  });
});

describe('procMountsNotice', () => {
  it('ist ohne SSM_PROC_MOUNTS leer', () => {
    assert.equal(procMountsNotice({}), '');
  });

  it('nennt die umgelenkte Datei', () => {
    const msg = procMountsNotice({ SSM_PROC_MOUNTS: '/tmp/x/proc' });
    assert.match(msg, /SSM_PROC_MOUNTS aktiv/);
    assert.match(msg, /\/tmp\/x\/proc/);
    assert.ok(msg.endsWith('\n'));
  });
});

describe('cifsNotice', () => {
  it('ist leer wenn keine CIFS-Variablen gesetzt sind', () => {
    assert.equal(cifsNotice({}), '');
  });

  it('nennt SSM_CIFS_HELPER wenn gesetzt', () => {
    const msg = cifsNotice({ SSM_CIFS_HELPER: '/usr/local/sbin/ssm-cifs' });
    assert.match(msg, /SSM_CIFS_HELPER/);
    assert.match(msg, /\/usr\/local\/sbin\/ssm-cifs/);
    assert.ok(msg.endsWith('\n'));
  });

  it('nennt SSM_CIFS_MOUNT_ROOT wenn gesetzt', () => {
    const msg = cifsNotice({ SSM_CIFS_MOUNT_ROOT: '/run/ssm-cifs/mnt/1000' });
    assert.match(msg, /SSM_CIFS_MOUNT_ROOT/);
    assert.match(msg, /\/run\/ssm-cifs\/mnt\/1000/);
    assert.ok(msg.endsWith('\n'));
  });

  it('gibt eine Zeile je gesetzter Variable aus', () => {
    const msg = cifsNotice({
      SSM_CIFS_HELPER: '/tmp/h',
      SSM_CIFS_MOUNT_ROOT: '/tmp/m'
    });
    assert.equal(msg.split('\n').filter(Boolean).length, 2);
  });
});
