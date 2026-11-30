import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { makeCodedError } from '../server/errors.js';
import { createKeyedQueue } from '../server/queue.js';
import { foreignMountAt, mountWith, unmountWith } from '../server/mountFlow.js';

const res = (over = {}) => ({ code: 0, signal: null, stdout: '', stderr: '', timedOut: false, ...over });

const FAILURE = {
  tool: 'werkzeug',
  missingHint: 'Paket werkzeug installieren',
  fallback: 'Fehlgeschlagen.',
  timeoutMessage: 'Zeit abgelaufen.'
};

const MOUNTED = { name: 'x', mountpoint: '/m/x' };

/**
 * Gefälschtes Backend für mountWith: protokolliert jeden Schritt. `mountedAfterExec` legt fest, ob findMounted nach
 * exec einen Eintrag liefert (wie ein /proc/mounts, das der Prozess fortschreibt).
 */
function mountBackend({ result = res(), mountedBefore = false, mountedAfterExec = true, proc = '', rules = [], before } = {}) {
  const log = [];
  let execDone = false;
  const spec = {
    queue: createKeyedQueue(),
    key: 'X',
    findMounted: () => {
      log.push('findMounted');
      return mountedBefore || (execDone && mountedAfterExec) ? MOUNTED : undefined;
    },
    mountpoint: async () => {
      log.push('mountpoint');
      return '/m/x';
    },
    fstype: 'fuse.sshfs',
    readProcMounts: () => proc,
    before: async (mp) => {
      log.push(`before ${mp}`);
      if (before) await before();
    },
    exec: async (mp) => {
      log.push(`exec ${mp}`);
      execDone = true;
      return typeof result === 'function' ? result() : result;
    },
    rules,
    failure: FAILURE,
    cleanup: async (mp) => {
      log.push(`cleanup ${mp}`);
    }
  };
  return { spec, log };
}

const cleanups = (log) => log.filter((s) => s.startsWith('cleanup'));

describe('foreignMountAt', () => {
  const proc = [
    'nas:/ /m/x fuse.sshfs rw 0 0',
    'srv:/export /m/n nfs rw 0 0',
    '//nas/a\\040b /r/nas/a\\040b cifs rw 0 0'
  ].join('\n');

  it('meldet einen Eintrag mit anderem Dateisystemtyp am genauen Pfad', () => {
    assert.deepEqual(foreignMountAt(proc, '/m/n', 'fuse.sshfs'), { fstype: 'nfs', source: 'srv:/export' });
    assert.deepEqual(foreignMountAt(proc, '/m/x', 'cifs'), { fstype: 'fuse.sshfs', source: 'nas:/' });
  });

  it('übergeht eigenen Dateisystemtyp, andere Pfade und dekodiert Oktal-Escapes', () => {
    assert.equal(foreignMountAt(proc, '/m/x', 'fuse.sshfs'), null);
    assert.equal(foreignMountAt(proc, '/m', 'cifs'), null);
    assert.equal(foreignMountAt(proc, '/m/n/tief', 'cifs'), null);
    assert.equal(foreignMountAt(proc, '/r/nas/a b', 'cifs'), null);
    assert.deepEqual(foreignMountAt(proc, '/r/nas/a b', 'fuse.sshfs'), { fstype: 'cifs', source: '//nas/a b' });
    assert.equal(foreignMountAt('', '/m/x', 'cifs'), null);
  });
});

describe('mountWith', () => {
  it('durchläuft die Schritte in fester Reihenfolge und liefert den neuen Eintrag', async () => {
    const { spec, log } = mountBackend();
    const info = await mountWith(spec);
    assert.equal(info, MOUNTED);
    assert.deepEqual(log, ['findMounted', 'mountpoint', 'before /m/x', 'exec /m/x', 'findMounted']);
  });

  it('gibt einen vorhandenen Eintrag zurück, ohne etwas anderes zu tun', async () => {
    const { spec, log } = mountBackend({ mountedBefore: true });
    assert.equal(await mountWith(spec), MOUNTED);
    assert.deepEqual(log, ['findMounted']);
  });

  it('meldet Fremdbelegung vor before und exec, ohne aufzuräumen', async () => {
    const { spec, log } = mountBackend({ proc: 'srv:/export /m/x nfs rw 0 0\n' });
    await assert.rejects(mountWith(spec), (e) => {
      assert.equal(e.code, 'MOUNT_FAILED');
      assert.equal(e.message, 'Mountpunkt /m/x wird bereits von nfs (srv:/export) belegt.');
      return true;
    });
    assert.deepEqual(log, ['findMounted', 'mountpoint']);
  });

  it('bricht ab, wenn before scheitert, ohne exec und ohne cleanup', async () => {
    const { spec, log } = mountBackend({ before: () => { throw makeCodedError('UNREACHABLE', 'weg'); } });
    await assert.rejects(mountWith(spec), { code: 'UNREACHABLE' });
    assert.deepEqual(log, ['findMounted', 'mountpoint', 'before /m/x']);
  });

  it('wertet bei Zeitüberschreitung /proc/mounts nach: Eintrag vorhanden → Erfolg ohne cleanup', async () => {
    for (const result of [res({ code: null, timedOut: true }), res({ code: 124 })]) {
      const { spec, log } = mountBackend({ result });
      assert.equal(await mountWith(spec), MOUNTED);
      assert.deepEqual(cleanups(log), []);
    }
  });

  it('meldet bei Zeitüberschreitung ohne Eintrag TIMEOUT und räumt genau einmal auf', async () => {
    const { spec, log } = mountBackend({ result: res({ code: null, timedOut: true }), mountedAfterExec: false });
    await assert.rejects(mountWith(spec), (e) => e.code === 'TIMEOUT' && e.message === 'Zeit abgelaufen.');
    assert.deepEqual(cleanups(log), ['cleanup /m/x']);
  });

  it('meldet Exit 0 ohne Eintrag als MOUNT_FAILED und räumt genau einmal auf', async () => {
    const { spec, log } = mountBackend({ mountedAfterExec: false });
    await assert.rejects(mountWith(spec), (e) => {
      assert.equal(e.code, 'MOUNT_FAILED');
      assert.equal(e.message, 'Mountpunkt /m/x erscheint nach dem Einhängen nicht in /proc/mounts.');
      return true;
    });
    assert.deepEqual(cleanups(log), ['cleanup /m/x']);
  });

  it('räumt bei jedem Fehler aus runFailure genau einmal auf', async () => {
    const cases = [
      [res({ code: 1, stderr: 'kaputt\n' }), 'MOUNT_FAILED', 'kaputt'],
      [res({ code: null, spawnError: 'ENOENT' }), 'NOT_INSTALLED', 'werkzeug nicht gefunden – Paket werkzeug installieren.'],
      [res({ code: 124 }), 'TIMEOUT', 'Zeit abgelaufen.']
    ];
    for (const [result, code, message] of cases) {
      const { spec, log } = mountBackend({ result, mountedAfterExec: false });
      await assert.rejects(mountWith(spec), (e) => e.code === code && e.message === message, code);
      assert.deepEqual(cleanups(log), ['cleanup /m/x'], code);
    }
  });

  it('räumt auf, wenn exec selbst wirft', async () => {
    const { spec, log } = mountBackend({ result: () => { throw new Error('Absturz'); } });
    await assert.rejects(mountWith(spec), { message: 'Absturz' });
    assert.deepEqual(cleanups(log), ['cleanup /m/x']);
  });

  it('prüft die Regeln der Reihe nach vor runFailure; die erste Treffer-Regel gewinnt', async () => {
    const seen = [];
    const rules = [
      (r, failure) => { seen.push(['erste', failure.code]); return null; },
      (r) => (r.stderr.includes('Anmeldung') ? makeCodedError('AUTH_REQUIRED', 'Anmeldung erforderlich.') : null),
      () => { seen.push(['dritte']); return makeCodedError('X', 'nie'); }
    ];
    const { spec, log } = mountBackend({ result: res({ code: 1, stderr: 'Anmeldung nötig' }), rules });
    await assert.rejects(mountWith(spec), { code: 'AUTH_REQUIRED', message: 'Anmeldung erforderlich.' });
    assert.deepEqual(seen, [['erste', 'MOUNT_FAILED']]);
    assert.deepEqual(cleanups(log), ['cleanup /m/x']);
  });

  it('fragt die Regeln bei Erfolg nicht und lässt runFailure greifen, wenn keine Regel trifft', async () => {
    let called = 0;
    const rules = [() => { called += 1; return null; }];
    await mountWith(mountBackend({ rules }).spec);
    assert.equal(called, 0);
    await assert.rejects(mountWith(mountBackend({ result: res({ code: 3, stdout: 'nur stdout' }), rules }).spec), {
      code: 'MOUNT_FAILED',
      message: 'nur stdout'
    });
    assert.equal(called, 1);
  });

  it('läuft ohne cleanup und before', async () => {
    const { spec } = mountBackend({ mountedAfterExec: false });
    delete spec.cleanup;
    delete spec.before;
    await assert.rejects(mountWith(spec), { code: 'MOUNT_FAILED' });
  });

  it('reiht Aufträge mit gleichem Schlüssel nacheinander ein', async () => {
    let mounted = false;
    let execs = 0;
    const queue = createKeyedQueue();
    const spec = (key) => ({
      ...mountBackend().spec,
      queue,
      key,
      findMounted: () => (mounted ? MOUNTED : undefined),
      exec: async () => {
        execs += 1;
        await new Promise((r) => setTimeout(r, 10));
        mounted = true;
        return res();
      }
    });
    await Promise.all([mountWith(spec('nas')), mountWith(spec('NAS'))]);
    assert.equal(execs, 1);
  });
});

/** Gefälschtes Backend für unmountWith. */
function unmountBackend({ result = res(), mounted = true, rules } = {}) {
  const log = [];
  const target = { name: 'x', mountpoint: '/m/x' };
  const spec = {
    queue: createKeyedQueue(),
    key: 'x',
    lazy: false,
    findMounted: () => {
      log.push('findMounted');
      return mounted ? target : undefined;
    },
    notMountedMessage: 'x ist nicht eingehängt.',
    exec: async (t, lazy, runOpts) => {
      log.push({ exec: t.mountpoint, lazy, runOpts });
      return result;
    },
    rules,
    failure: { ...FAILURE, fallback: 'Aushängen fehlgeschlagen.', timeoutMessage: 'Zeitüberschreitung beim Aushängen.' },
    after: async (t) => {
      log.push(`after ${t.mountpoint}`);
    }
  };
  return { spec, log };
}

describe('unmountWith', () => {
  it('ruft exec mit Ziel, lazy und gemeinsamen 15000 ms auf und danach after', async () => {
    const { spec, log } = unmountBackend();
    spec.lazy = true;
    await unmountWith(spec);
    assert.deepEqual(log, [
      'findMounted',
      { exec: '/m/x', lazy: true, runOpts: { timeoutMs: 15000, env: { LC_ALL: 'C' } } },
      'after /m/x'
    ]);
  });

  it('meldet NOT_MOUNTED mit der Meldung der Art, ohne exec', async () => {
    const { spec, log } = unmountBackend({ mounted: false });
    await assert.rejects(unmountWith(spec), { code: 'NOT_MOUNTED', message: 'x ist nicht eingehängt.' });
    assert.deepEqual(log, ['findMounted']);
  });

  it('erkennt BUSY in beiden Schreibweisen und als einzelnes Wort, mit dem Werkzeugtext als Meldung', async () => {
    const texts = [
      'umount: /m/x: target is busy.',
      'fusermount3: failed to unmount /m/x: Device or resource busy',
      'DEVICE OR RESOURCE BUSY',
      'mount is busy'
    ];
    for (const stderr of texts) {
      const { spec, log } = unmountBackend({ result: res({ code: 1, stderr: `${stderr}\n` }) });
      await assert.rejects(unmountWith(spec), (e) => e.code === 'BUSY' && e.message === stderr, stderr);
      assert.ok(!log.includes('after /m/x'), stderr);
    }
  });

  it('hält Wörter, die »busy« nur enthalten, nicht für BUSY', async () => {
    const { spec } = unmountBackend({ result: res({ code: 1, stderr: 'busybox: EBUSY' }) });
    await assert.rejects(unmountWith(spec), { code: 'MOUNT_FAILED', message: 'busybox: EBUSY' });
  });

  it('meldet BUSY nur bei fehlgeschlagenem Aushängen', async () => {
    const { spec, log } = unmountBackend({ result: res({ code: 0, stderr: 'target is busy' }) });
    await unmountWith(spec);
    assert.ok(log.includes('after /m/x'));
  });

  it('meldet TIMEOUT und NOT_INSTALLED vor der BUSY-Regel, ohne after', async () => {
    const timeout = unmountBackend({ result: res({ code: null, timedOut: true, stderr: 'busy' }) });
    await assert.rejects(unmountWith(timeout.spec), { code: 'TIMEOUT', message: 'Zeitüberschreitung beim Aushängen.' });
    assert.ok(!timeout.log.includes('after /m/x'));
    const missing = unmountBackend({ result: res({ code: null, spawnError: 'ENOENT' }) });
    await assert.rejects(unmountWith(missing.spec), { code: 'NOT_INSTALLED' });
  });

  it('prüft Art-Regeln nach BUSY und vor dem allgemeinen Fehler', async () => {
    const seen = [];
    const rules = [(r, failure) => {
      seen.push(failure.code);
      return r.stderr.includes('sudo') ? makeCodedError('NOT_INSTALLED', 'Helfer fehlt.') : null;
    }];
    await assert.rejects(unmountWith(unmountBackend({ result: res({ code: 1, stderr: 'sudo: nein' }), rules }).spec), {
      code: 'NOT_INSTALLED',
      message: 'Helfer fehlt.'
    });
    await assert.rejects(unmountWith(unmountBackend({ result: res({ code: 1, stderr: 'kaputt' }), rules }).spec), {
      code: 'MOUNT_FAILED',
      message: 'kaputt'
    });
    await assert.rejects(unmountWith(unmountBackend({ result: res({ code: 1, stderr: 'busy' }), rules }).spec), { code: 'BUSY' });
    assert.deepEqual(seen, ['MOUNT_FAILED', 'MOUNT_FAILED']);
  });
});
