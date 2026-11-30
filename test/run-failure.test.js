import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runFailure } from '../server/runFailure.js';
import { createMounts } from '../server/mounts.js';
import { createSmb } from '../server/smb.js';
import { createRemote } from '../server/remote.js';
import { createAutomountService } from '../server/automountService.js';
import { classifyError } from '../server/automount.js';
import { makeTempHome } from './helpers.js';

const OPTS = {
  tool: 'werkzeug',
  missingHint: 'Paket werkzeug installieren',
  fallback: 'Fehlgeschlagen.',
  timeoutMessage: 'Zeit abgelaufen.'
};
const res = (over = {}) => ({ code: 1, signal: null, stdout: '', stderr: '', timedOut: false, ...over });

describe('runFailure', () => {
  const table = [
    ['Erfolg', res({ code: 0 }), OPTS, null],
    ['Zeitüberschreitung', res({ code: null, timedOut: true, stderr: 'egal' }), OPTS, ['TIMEOUT', 'Zeit abgelaufen.']],
    ['Exit 124', res({ code: 124 }), OPTS, ['TIMEOUT', 'Zeit abgelaufen.']],
    ['ENOENT', res({ code: null, spawnError: 'ENOENT' }), OPTS, ['NOT_INSTALLED', 'werkzeug nicht gefunden – Paket werkzeug installieren.']],
    ['stderr mit Geheimnis', res({ stderr: 'Fehler: hunter2 falsch\n' }), { ...OPTS, secret: 'hunter2' }, ['MOUNT_FAILED', 'Fehler: *** falsch']],
    ['stdout, wenn stderr leer', res({ stdout: 'nur stdout\n' }), OPTS, ['MOUNT_FAILED', 'nur stdout']],
    ['sonstiger spawnError', res({ code: null, spawnError: 'EACCES' }), OPTS, ['MOUNT_FAILED', 'EACCES']],
    ['leere Ausgabe', res(), OPTS, ['MOUNT_FAILED', 'Fehlgeschlagen.']]
  ];
  for (const [name, input, opts, expected] of table) {
    it(name, () => {
      const err = runFailure(input, opts);
      if (expected === null) return assert.equal(err, null);
      assert.ok(err instanceof Error);
      assert.deepEqual([err.code, err.message], expected);
    });
  }
});

const ENOENT = { code: null, signal: null, stdout: '', stderr: '', timedOut: false, spawnError: 'ENOENT' };

// Je Werkzeug: fehlendes Programm → NOT_INSTALLED, dauerhaft für den Login-Dienst.
const ENOENT_CASES = {
  'sshfs (Einhängen)': () => createMounts({
    base: '/m', readProcMounts: () => '', mkdir: async () => {}, rmdir: async () => {}, run: async () => ENOENT
  }).mount('nas'),
  'fusermount3 (Aushängen)': () => createMounts({
    base: '/m', readProcMounts: () => 'nas:/ /m/nas fuse.sshfs rw 0 0\n', rmdir: async () => {}, run: async () => ENOENT
  }).unmount('nas'),
  'CIFS-Helfer (Einhängen)': () => createSmb({
    base: '/b', mountRoot: '/r', readProcMounts: () => '', probe: async () => true, run: async () => ENOENT
  }).mount({ host: 'nas', share: 'daten' }),
  // Das SMB-Backend gleicht beim Aushängen die Links unter base ab und legt base dabei an.
  'CIFS-Helfer (Aushängen)': (home) => createSmb({
    base: home, mountRoot: '/r',
    readProcMounts: () => '//nas/daten /r/nas/daten cifs rw 0 0\n', probe: async () => true, run: async () => ENOENT
  }).unmount({ host: 'nas', share: 'daten' }),
  smbclient: () => createSmb({
    base: '/b', mountRoot: '/r', probe: async () => true, run: async () => ENOENT
  }).listShares({ host: 'nas' })
};

describe('Fehlendes Programm je Werkzeug', () => {
  for (const [name, call] of Object.entries(ENOENT_CASES)) {
    it(`${name}: NOT_INSTALLED, permanent`, async () => {
      const { home, cleanup } = makeTempHome();
      try {
        const err = await call(home).then(() => null, (e) => e);
        assert.equal(err?.code, 'NOT_INSTALLED');
        assert.equal(classifyError(err), 'permanent');
      } finally {
        cleanup();
      }
    });
  }
});

describe('sudo-Verweigerung beim SMB-Aushängen', () => {
  it('liefert NOT_INSTALLED wie beim Einhängen', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const mk = (run) => createSmb({
        base: home, mountRoot: '/r',
        readProcMounts: () => '//nas/daten /r/nas/daten cifs rw 0 0\n', probe: async () => true, run
      });
      const denied = async () => ({ code: 1, signal: null, stdout: '', stderr: 'sudo: a password is required\n', timedOut: false });
      const un = await mk(denied).unmount({ host: 'nas', share: 'daten' }).catch((e) => e);
      const mo = await createSmb({ base: '/b', mountRoot: '/r', readProcMounts: () => '', probe: async () => true, run: denied })
        .mount({ host: 'nas', share: 'daten' }).catch((e) => e);
      assert.equal(un.code, 'NOT_INSTALLED');
      assert.equal(un.message, mo.message);
    } finally {
      cleanup();
    }
  });
});

describe('LC_ALL=C bei Werkzeugen mit Musterauswertung', () => {
  it('sshfs ohne und mit Passwort', async () => {
    for (const password of [undefined, 'pw']) {
      let opts;
      const mounts = createMounts({
        base: '/m', readProcMounts: () => '', mkdir: async () => {}, rmdir: async () => {},
        run: async (_c, _a, o) => { opts = o; return { code: 1, stdout: '', stderr: 'x', timedOut: false }; }
      });
      await mounts.mount('nas', { password }).catch(() => {});
      assert.equal(opts.env?.LC_ALL, 'C', `Passwort: ${password}`);
    }
  });

  it('ssh in remote.js', async () => {
    let opts;
    const remote = createRemote({ run: async (_c, _a, o) => { opts = o; return { code: 0, stdout: '\0', stderr: '', timedOut: false }; } });
    await remote.listDirs('nas', '/').catch(() => {});
    assert.equal(opts?.env?.LC_ALL, 'C');
  });

  it('systemctl im Automount-Dienst', async () => {
    const calls = [];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssm-rf-'));
    const svc = createAutomountService({
      unitDir: path.join(dir, 'units'), rootDir: '/opt/ssm',
      run: async (c, a, o) => { calls.push({ c, o }); return { code: 0, stdout: '', stderr: '', timedOut: false }; }
    });
    try { await svc.sync(1); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    assert.ok(calls.length > 0, 'systemctl wurde aufgerufen');
    assert.ok(calls.every((x) => x.o.env?.LC_ALL === 'C'));
  });
});
