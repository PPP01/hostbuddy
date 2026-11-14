import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { acquireLock, createIdleWatcher, isServerProcess } from '../server/lifecycle.js';

describe('isServerProcess', () => {
  it('erkennt das Server-Skript am Pfad, unabhängig vom Ordnernamen', async () => {
    const { home, cleanup } = makeTempHome();
    const children = [];
    try {
      const mk = (dir) => {
        fs.mkdirSync(path.join(home, dir, 'server'), { recursive: true });
        const f = path.join(home, dir, 'server', 'index.js');
        fs.writeFileSync(f, 'setTimeout(() => {}, 30000);\n', 'utf8');
        return f;
      };
      const ours = mk('anderer-ordner');
      const other = mk('fremd');
      const spawnNode = (args, cwd) => {
        const c = spawn('node', args, { cwd, stdio: 'ignore' });
        children.push(c);
        return c;
      };
      const a = spawnNode([ours], home);
      const b = spawnNode([other], home);
      const c = spawnNode(['server/index.js'], path.join(home, 'anderer-ordner'));
      await new Promise((r) => setTimeout(r, 300));

      assert.equal(isServerProcess(a.pid, ours), true);
      assert.equal(isServerProcess(b.pid, ours), false);
      assert.equal(isServerProcess(c.pid, ours), true, 'relativer Pfad wird über cwd aufgelöst');
      assert.equal(isServerProcess(999999, ours), false);
    } finally {
      for (const ch of children) ch.kill('SIGKILL');
      cleanup();
    }
  });
});

describe('acquireLock', () => {
  it('verhindert zweite Sperre und gibt nach release wieder frei', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const lockPath = path.join(home, 'lock');
      const l1 = acquireLock(lockPath, { isOurProcess: () => true });
      assert.ok(l1);
      assert.equal(acquireLock(lockPath, { isOurProcess: () => true }), null);

      l1.release();
      const l2 = acquireLock(lockPath, { isOurProcess: () => true });
      assert.ok(l2);
      l2.release();
    } finally {
      cleanup();
    }
  });

  it('übernimmt tote oder fremde PIDs und veraltete leere Sperren, respektiert frische leere Sperren', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const lockPath = path.join(home, 'lock');

      // Tote PID
      fs.writeFileSync(lockPath, '999999\n', 'utf8');
      const l1 = acquireLock(lockPath, { isOurProcess: () => true });
      assert.ok(l1);
      l1.release();

      // Lebende, aber fremde PID (aktuelle PID mit isOurProcess: false)
      fs.writeFileSync(lockPath, `${process.pid}\n`, 'utf8');
      const l2 = acquireLock(lockPath, { isOurProcess: () => false });
      assert.ok(l2);
      l2.release();

      // Lebende, eigene PID -> null
      fs.writeFileSync(lockPath, `${process.pid}\n`, 'utf8');
      assert.equal(acquireLock(lockPath, { isOurProcess: () => true }), null);

      // release löscht keine fremde PID
      fs.writeFileSync(lockPath, '123456\n', 'utf8');
      l2.release();
      assert.equal(fs.readFileSync(lockPath, 'utf8'), '123456\n');
      fs.unlinkSync(lockPath);

      // Frische leere Sperre -> null
      fs.writeFileSync(lockPath, '', 'utf8');
      assert.equal(acquireLock(lockPath, { isOurProcess: () => true }), null);

      // Veraltete leere Sperre (> 2s) -> übernommen
      const old = new Date(Date.now() - 5000);
      fs.utimesSync(lockPath, old, old);
      const l3 = acquireLock(lockPath, { isOurProcess: () => true });
      assert.ok(l3);
      l3.release();
    } finally {
      cleanup();
    }
  });

  it('veröffentlicht atomar ohne jemals leer lesbar zu sein bei zwei parallelen Prozessen', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const lockPath = path.join(home, 'lock');
      const script = `
        import { acquireLock } from '${path.resolve('server/lifecycle.js')}';
        const l = acquireLock(${JSON.stringify(lockPath)}, { isOurProcess: () => true });
        if (l) {
          await new Promise((r) => setTimeout(r, 150));
          l.release();
          process.exit(0);
        }
        process.exit(2);
      `;

      let sawEmpty = false;
      let stopPolling = false;
      const poll = (async () => {
        while (!stopPolling) {
          try {
            const content = fs.readFileSync(lockPath, 'utf8');
            if (content.trim() === '') sawEmpty = true;
          } catch {}
          await new Promise((r) => setTimeout(r, 1));
        }
      })();

      const runChild = () => new Promise((resolve) => {
        const c = spawn('node', ['--input-type=module', '-e', script]);
        c.on('exit', (code) => resolve(code));
      });

      const codes = await Promise.all([runChild(), runChild()]);
      stopPolling = true;
      await poll;

      assert.equal(sawEmpty, false);
      assert.deepEqual(codes.sort(), [0, 2]);
    } finally {
      cleanup();
    }
  });
});

describe('createIdleWatcher', () => {
  it('zählt offene Verbindungen und feuert erst nach graceMs bei 0', async () => {
    let fired = 0;
    const w = createIdleWatcher({
      graceMs: 50,
      startupMs: 200,
      onIdle: () => { fired += 1; }
    });

    // Überzähliges disconnected macht Zähler nicht negativ
    w.disconnected();
    w.connected();
    w.connected();
    w.disconnected();
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(fired, 0);

    // Zweites disconnected -> nach ~50 ms feuern
    w.disconnected();
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(fired, 1);
    w.stop();
  });

  it('bricht Timer bei erneutem connected ab und feuert nach startupMs ohne Verbindung', async () => {
    let fired1 = 0;
    const w1 = createIdleWatcher({
      graceMs: 50,
      startupMs: 200,
      onIdle: () => { fired1 += 1; }
    });
    w1.connected();
    w1.disconnected();
    await new Promise((r) => setTimeout(r, 20));
    w1.connected();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(fired1, 0);
    w1.stop();

    let fired2 = 0;
    const w2 = createIdleWatcher({
      graceMs: 50,
      startupMs: 60,
      onIdle: () => { fired2 += 1; }
    });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(fired2, 1);
    w2.stop();
  });
});
