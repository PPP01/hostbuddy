import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { cifsNotice, pathExists, procMountsNotice } from '../server/index.js';
import { procMountsReader } from '../server/procmounts.js';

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

  it('startet mit start.html, tauscht Token, verhindert Zweitstart und beendet bei Leerlauf', async () => {
    const { home, cleanup } = makeTempHome();
    const srv = startServer(home);
    try {
      const readyLine = await srv.ready;
      assert.match(readyLine, /^READY file:\/\/.+\/\.cache\/ssh-mounter\/start\.html$/);

      const cacheDir = path.join(home, '.cache/ssh-mounter');
      const startHtml = path.join(cacheDir, 'start.html');
      assert.equal(fs.statSync(cacheDir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(startHtml).mode & 0o777, 0o600);

      const html = fs.readFileSync(startHtml, 'utf8');
      const actionMatch = /action="(http:\/\/127\.0\.0\.1:\d+\/auth)"/.exec(html);
      const tokenMatch = /name="t"\s+value="([0-9a-f]{32,})"/.exec(html);
      assert.ok(actionMatch);
      assert.ok(tokenMatch);
      const authUrl = actionMatch[1];
      const baseUrl = authUrl.replace(/\/auth$/, '');
      const token = tokenMatch[1];

      assert.equal(srv.getStdout().includes(token), false);

      // Zweiter Start -> Exit 1
      const srv2 = startServer(home);
      srv2.ready.catch(() => {});
      const res2 = await srv2.exited;
      assert.equal(res2.code, 1);
      assert.ok(res2.stderr.includes('ssh-mounter läuft bereits.'));

      // POST /auth -> 200 + Cookie, start.html gelöscht
      const authRes = await fetch(authUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `t=${token}`
      });
      assert.equal(authRes.status, 200);
      const cookie = authRes.headers.get('set-cookie').split(';')[0];
      assert.equal(fs.existsSync(startHtml), false);

      // Zweiter Tausch -> 403
      const replay = await fetch(authUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `t=${token}`
      });
      assert.equal(replay.status, 403);

      // Neuladen: zweite SSE-Verbindung öffnen, erste schließen -> Server bleibt am Leben
      const ac1 = new AbortController();
      await fetch(`${baseUrl}/api/events`, { headers: { Cookie: cookie }, signal: ac1.signal });
      const ac2 = new AbortController();
      await fetch(`${baseUrl}/api/events`, { headers: { Cookie: cookie }, signal: ac2.signal });
      ac1.abort();
      await new Promise((r) => setTimeout(r, 350));
      assert.equal(srv.child.exitCode, null);

      // Letzte Verbindung schließen -> beendet innerhalb von 2s mit Code 0
      ac2.abort();
      const exitResult = await Promise.race([
        srv.exited,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Server nicht beendet')), 2000))
      ]);
      assert.equal(exitResult.code, 0);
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
    const statePath = path.join(home, '.config', 'ssh-mounter', 'state.json');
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
      assert.deepEqual(raw.favorites, { docker1: ['/srv'] });
      assert.deepEqual(raw.groups, ['Docker']);
      assert.equal(raw.settings.codeOpen, 'replace');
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
    const dir = path.join(home, '.config', 'ssh-mounter');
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
