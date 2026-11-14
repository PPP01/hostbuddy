import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createLauncher } from '../server/launch.js';

function makeFakeSpawn(mode = 'spawn') {
  const calls = [];
  function fakeSpawn(cmd, args, opts) {
    const ee = new EventEmitter();
    let unreffed = false;
    ee.unref = () => { unreffed = true; };
    calls.push({ cmd, args, opts, isUnreffed: () => unreffed });

    queueMicrotask(() => {
      if (mode === 'spawn') {
        ee.emit('spawn');
      } else if (mode === 'error') {
        const err = new Error('spawn ENOENT');
        err.code = 'ENOENT';
        ee.emit('error', err);
      }
    });
    return ee;
  }
  return { fakeSpawn, calls };
}

describe('createLauncher', () => {
  it('startet code, xdg-open und Remote-SSH abgekoppelt', async () => {
    const { fakeSpawn, calls } = makeFakeSpawn('spawn');
    const launcher = createLauncher({ spawn: fakeSpawn });

    await launcher.openInCode('/m/a');
    assert.equal(calls[0].cmd, 'code');
    assert.deepEqual(calls[0].args, ['/m/a']);
    assert.deepEqual(calls[0].opts, { detached: true, stdio: 'ignore' });
    assert.equal(calls[0].isUnreffed(), true);

    await launcher.openInFileManager('/m/a');
    assert.equal(calls[1].cmd, 'xdg-open');
    assert.deepEqual(calls[1].args, ['/m/a']);
    assert.equal(calls[1].isUnreffed(), true);

    await launcher.openRemoteSsh('docker1', '/docker-data');
    assert.equal(calls[2].cmd, 'code');
    assert.deepEqual(calls[2].args, ['--remote', 'ssh-remote+docker1', '/docker-data']);

    await launcher.openRemoteSsh('docker1', '');
    assert.equal(calls[3].cmd, 'code');
    assert.deepEqual(calls[3].args, ['--remote', 'ssh-remote+docker1']);
  });

  it('lehnt bei ENOENT verständlich ab', async () => {
    const { fakeSpawn } = makeFakeSpawn('error');
    const launcher = createLauncher({ spawn: fakeSpawn });
    await assert.rejects(
      () => launcher.openInCode('/m/a'),
      (e) => e.message.includes('code konnte nicht gestartet werden')
    );
  });

  it('lehnt bei Zeitüberschreitung ab', async () => {
    const { fakeSpawn } = makeFakeSpawn('hang');
    const launcher = createLauncher({ spawn: fakeSpawn, timeoutMs: 50 });
    await assert.rejects(
      () => launcher.openInCode('/m/a'),
      (e) => e.message.includes('Start hat zu lange gedauert')
    );
  });
});
