import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { run } from '../server/run.js';
import { createFakeBinaries } from '../scripts/fixture-bin.js';

function setup() {
  const { home, cleanup } = makeTempHome();
  const bin = path.join(home, 'bin');
  const procFile = path.join(home, 'proc-mounts');
  const busyFile = path.join(home, 'busy');
  fs.writeFileSync(procFile, '', 'utf8');
  createFakeBinaries(bin, { procFile, busyFile });
  const env = { PATH: `${bin}:${process.env.PATH}` };
  const read = () => fs.readFileSync(procFile, 'utf8');
  return { home, bin, procFile, busyFile, env, read, cleanup };
}

describe('createFakeBinaries', () => {
  it('legt ausführbare Skripte an', () => {
    const t = setup();
    try {
      for (const name of ['sshfs', 'fusermount3']) {
        assert.equal(fs.statSync(path.join(t.bin, name)).mode & 0o777, 0o755);
      }
    } finally {
      t.cleanup();
    }
  });

  it('sshfs hängt die Mount-Zeile an', async () => {
    const t = setup();
    try {
      const res = await run('sshfs', ['docker1:/', '/m/docker1', '-o', 'reconnect'], { env: t.env });
      assert.equal(res.code, 0);
      assert.equal(t.read(), 'docker1:/ /m/docker1 fuse.sshfs rw 0 0\n');
    } finally {
      t.cleanup();
    }
  });

  it('sshfs scheitert für den Alias fehler', async () => {
    const t = setup();
    try {
      const res = await run('sshfs', ['fehler:/', '/m/fehler', '-o', 'reconnect'], { env: t.env });
      assert.equal(res.code, 1);
      assert.match(res.stderr, /Connection refused/);
      assert.equal(t.read(), '');
    } finally {
      t.cleanup();
    }
  });

  it('fusermount3 -u entfernt nur die Zeile des Mountpunkts', async () => {
    const t = setup();
    try {
      await run('sshfs', ['docker1:/', '/m/docker1'], { env: t.env });
      await run('sshfs', ['docker2:/', '/m/docker2'], { env: t.env });
      const res = await run('fusermount3', ['-u', '/m/docker1'], { env: t.env });
      assert.equal(res.code, 0);
      assert.equal(t.read(), 'docker2:/ /m/docker2 fuse.sshfs rw 0 0\n');
    } finally {
      t.cleanup();
    }
  });

  it('meldet bei busyFile »belegt« für -u, -uz löst trotzdem', async () => {
    const t = setup();
    try {
      await run('sshfs', ['docker1:/', '/m/docker1'], { env: t.env });
      await run('sshfs', ['docker2:/', '/m/docker2'], { env: t.env });
      fs.writeFileSync(t.busyFile, '', 'utf8');

      const busy = await run('fusermount3', ['-u', '/m/docker1'], { env: t.env });
      assert.equal(busy.code, 1);
      assert.match(busy.stderr, /Device or resource busy/);
      assert.match(t.read(), /\/m\/docker1 /);

      const lazy = await run('fusermount3', ['-uz', '/m/docker1'], { env: t.env });
      assert.equal(lazy.code, 0);
      assert.equal(t.read(), 'docker2:/ /m/docker2 fuse.sshfs rw 0 0\n');
    } finally {
      t.cleanup();
    }
  });
});
