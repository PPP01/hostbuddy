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
});
