import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../server/run.js';

describe('run', () => {
  it('liefert stdout und code 0 bei erfolgreichem Aufruf', async () => {
    const res = await run('node', ['-e', 'console.log("x")']);
    assert.equal(res.code, 0);
    assert.equal(res.signal, null);
    assert.equal(res.stdout, 'x\n');
    assert.equal(res.timedOut, false);
    assert.equal(res.spawnError, undefined);
  });

  it('setzt timedOut bei Zeitüberschreitung', async () => {
    const res = await run('node', ['-e', 'setTimeout(()=>{}, 5000)'], { timeoutMs: 100 });
    assert.equal(res.timedOut, true);
  });

  it('liefert spawnError ENOENT statt zu werfen', async () => {
    const res = await run('gibt-es-nicht-xyz', []);
    assert.equal(res.code, null);
    assert.equal(res.spawnError, 'ENOENT');
    assert.equal(res.timedOut, false);
  });

  it('meldet Signalabbruch bei SIGKILL', async () => {
    const res = await run('node', ['-e', 'process.kill(process.pid, "SIGKILL")']);
    assert.equal(res.signal, 'SIGKILL');
    assert.equal(res.timedOut, false);
  });

  it('führt opts.env mit process.env zusammen und erhält PATH', async () => {
    const res = await run('node', ['-e', 'console.log(process.env.PATH !== undefined && process.env.X)'], {
      env: { X: 'y' }
    });
    assert.equal(res.code, 0);
    assert.equal(res.stdout, 'y\n');
  });

  it('übergibt opts.input auf stdin', async () => {
    const res = await run('cat', [], { input: 'hallo' });
    assert.equal(res.code, 0);
    assert.equal(res.stdout, 'hallo');
  });

  it('schließt stdin bei leerem input sofort', async () => {
    const res = await run('cat', [], { input: '', timeoutMs: 2000 });
    assert.equal(res.code, 0);
    assert.equal(res.timedOut, false);
  });

  it('wirft nicht, wenn der Prozess stdin nicht liest', async () => {
    const res = await run('node', ['-e', '0'], { input: 'x'.repeat(200000) });
    assert.equal(typeof res.code, 'number');
  });

  it('dropEnv entfernt Variablen aus der Kindumgebung', async () => {
    const backup = process.env.PASSWD;
    process.env.PASSWD = 'x';
    try {
      const res = await run('node', ['-e', 'console.log(String(process.env.PASSWD))'], { dropEnv: ['PASSWD'] });
      assert.equal(res.code, 0);
      assert.equal(res.stdout, 'undefined\n');
    } finally {
      if (backup === undefined) delete process.env.PASSWD;
      else process.env.PASSWD = backup;
    }
  });
});
