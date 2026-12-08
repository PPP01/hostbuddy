import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseProcMounts,
  toSshfsMounts,
  sshfsArgs,
  externalSshfsMounts,
  createMounts,
  resolveOpenPath,
  partialMountName,
  findMount,
  findCoveringMount
} from '../server/mounts.js';

/** Erstellt eine Mounts-Instanz mit Standardwerten und optionalen Überschreibungen. */
function makeMounts(run, extra = {}) {
  return createMounts({
    base: '/m',
    readProcMounts: () => '',
    mkdir: async () => {},
    rmdir: async () => {},
    run,
    ...extra
  });
}

/** Erzeugt ein run-Ergebnisobjekt mit optionalen Überschreibungen. */
function result(overrides = {}) {
  return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false, ...overrides };
}

describe('parseProcMounts & toSshfsMounts', () => {
  it('parst direkte Kind-Mounts, dekodiert Oktal-Escapes und filtert fremde Mounts', () => {
    const text = [
      'docker1:/ /tmp/b/docker1 fuse.sshfs rw,nosuid 0 0',
      'docker2:/my\\040dir /tmp/b/docker2 fuse.sshfs rw 0 0',
      'srv:/export /tmp/b/nfsmount nfs rw 0 0',
      'other:/ /tmp/b2/x fuse.sshfs rw 0 0',
      'deep:/ /tmp/b/x/y fuse.sshfs rw 0 0',
      'fremd:/ /tmp/b/docker3 fuse.sshfs rw 0 0',
      'Ha:/ /tmp/b/ha fuse.sshfs rw 0 0',
      'docker4:/home/patric/ /tmp/b/docker4 fuse.sshfs rw 0 0',
      'docker5: /tmp/b/docker5 fuse.sshfs rw 0 0'
    ].join('\n');

    const entries = parseProcMounts(text, '/tmp/b');
    assert.deepEqual(
      entries.map((e) => ({ folder: e.folder, fstype: e.fstype, source: e.source })),
      [
        { folder: 'docker1', fstype: 'fuse.sshfs', source: 'docker1:/' },
        { folder: 'docker2', fstype: 'fuse.sshfs', source: 'docker2:/my dir' },
        { folder: 'nfsmount', fstype: 'nfs', source: 'srv:/export' },
        { folder: 'docker3', fstype: 'fuse.sshfs', source: 'fremd:/' },
        { folder: 'ha', fstype: 'fuse.sshfs', source: 'Ha:/' },
        { folder: 'docker4', fstype: 'fuse.sshfs', source: 'docker4:/home/patric/' },
        { folder: 'docker5', fstype: 'fuse.sshfs', source: 'docker5:' }
      ]
    );

    const sshfs = toSshfsMounts(entries);
    assert.deepEqual(sshfs, [
      { alias: 'docker1', remotePath: '/', mountpoint: '/tmp/b/docker1', partial: false },
      { alias: 'docker2', remotePath: '/my dir', mountpoint: '/tmp/b/docker2', partial: false },
      { alias: 'ha', remotePath: '/', mountpoint: '/tmp/b/ha', partial: false },
      { alias: 'docker4', remotePath: '/home/patric', mountpoint: '/tmp/b/docker4', partial: false },
      { alias: 'docker5', remotePath: '', mountpoint: '/tmp/b/docker5', partial: false }
    ]);
  });
});

describe('Teilmounts: Zuordnung und Hilfsfunktionen', () => {
  it('erkennt Teilmounts (<alias>@…) nur mit Quellpfad ungleich / und leer', () => {
    const text = [
      'fhem:/opt/fhem /m/fhem.opt-fhem fuse.sshfs rw 0 0',
      'fhem:/ /m/fhem.x fuse.sshfs rw 0 0',
      'fhem: /m/fhem.y fuse.sshfs rw 0 0',
      'anderer:/opt /m/fhem.z fuse.sshfs rw 0 0',
      'fhem:/opt /m/Fhem.opt fuse.sshfs rw 0 0',
      'fhem:/srv/my\\040dir /m/fhem.srv-my\\040dir fuse.sshfs rw 0 0',
      'fhem:/opt/a /m/fhem.nfs nfs rw 0 0'
    ].join('\n');
    assert.deepEqual(toSshfsMounts(parseProcMounts(text, '/m')), [
      { alias: 'fhem', remotePath: '/opt/fhem', mountpoint: '/m/fhem.opt-fhem', partial: true },
      { alias: 'Fhem', remotePath: '/opt', mountpoint: '/m/Fhem.opt', partial: true },
      { alias: 'fhem', remotePath: '/srv/my dir', mountpoint: '/m/fhem.srv-my dir', partial: true }
    ]);
  });

  it('bildet Mountpunkt-Namen aus Alias und Pfad', () => {
    assert.equal(partialMountName('fhem', '/opt/fhem'), 'fhem.opt-fhem');
    assert.equal(partialMountName('fhem', '/srv/my dir'), 'fhem.srv-my dir');
  });

  const whole = { alias: 'fhem', remotePath: '/', mountpoint: '/m/fhem', partial: false };
  const part = { alias: 'fhem', remotePath: '/opt/fhem', mountpoint: '/m/fhem.opt-fhem', partial: true };

  it('findMount unterscheidet Ganz-Host und Teilmount', () => {
    const list = [part, whole];
    assert.equal(findMount(list, 'FHEM'), whole);
    assert.equal(findMount(list, 'fhem', undefined), whole);
    assert.equal(findMount(list, 'fhem', '/opt/fhem'), part);
    assert.equal(findMount(list, 'fhem', '/etc'), undefined);
    assert.equal(findMount([part], 'fhem'), undefined);
  });

  it('findCoveringMount wählt den längsten Präfix, ersatzweise den Ganz-Host-Mount', () => {
    const list = [part, whole];
    assert.equal(findCoveringMount(list, 'fhem', '/opt/fhem'), part);
    assert.equal(findCoveringMount(list, 'fhem', '/opt/fhem/conf'), part);
    assert.equal(findCoveringMount(list, 'fhem', '/etc'), whole);
    assert.equal(findCoveringMount(list, 'fhem', '/opt/fhemx'), whole);
    assert.equal(findCoveringMount(list, 'fhem', ''), whole);
    assert.equal(findCoveringMount([part], 'fhem', '/etc'), undefined);
    assert.equal(findCoveringMount([part], 'fhem', '/opt/fhemx'), undefined);
    assert.equal(findCoveringMount([part], 'fhem', ''), undefined);
  });
});

describe('Teilmounts: mount und unmount', () => {
  function setup(initial = '') {
    let proc = initial;
    const calls = [];
    const dirs = [];
    const rmdirs = [];
    const mounts = makeMounts(
      async (cmd, args, opts) => {
        calls.push({ cmd, args, opts });
        if (cmd === 'sshfs') proc += `${args[0].replaceAll(' ', '\\040')} ${args[1].replaceAll(' ', '\\040')} fuse.sshfs rw 0 0\n`;
        if (cmd === 'fusermount3') proc = proc.split('\n').filter((l) => !l.includes(` ${args[1]} `)).join('\n');
        return result();
      },
      { readProcMounts: () => proc, mkdir: async (p) => { dirs.push(p); }, rmdir: async (p) => { rmdirs.push(p); } }
    );
    return { mounts, calls, dirs, rmdirs };
  }

  it('hängt einen Ordner an <alias>.<slug> ein', async () => {
    const { mounts, calls, dirs } = setup();
    const info = await mounts.mount('fhem', { path: '/opt/fhem' });
    assert.deepEqual(dirs, ['/m/fhem.opt-fhem']);
    assert.equal(calls[0].cmd, 'sshfs');
    // Quelle mit »/«, damit sshfs Symlinks folgt (#7); erkannt wird der Ordner weiter ohne »/«.
    assert.deepEqual(calls[0].args.slice(0, 2), ['fhem:/opt/fhem/', '/m/fhem.opt-fhem']);
    assert.deepEqual(info, { alias: 'fhem', remotePath: '/opt/fhem', mountpoint: '/m/fhem.opt-fhem', partial: true });
  });

  it('hängt einen Ordner mit neuer Quelle wieder aus', async () => {
    const { mounts, calls } = setup();
    await mounts.mount('fhem', { path: '/opt/fhem' });
    await mounts.unmount('fhem', { path: '/opt/fhem' });
    const um = calls.find((c) => c.cmd === 'fusermount3');
    assert.ok(um, 'fusermount3 wurde aufgerufen');
    assert.equal(um.args[1], '/m/fhem.opt-fhem');
  });

  it('normalisiert abschließenden Schrägstrich; path / ist der Ganz-Host-Mount', async () => {
    const a = setup();
    await a.mounts.mount('fhem', { path: '/opt/fhem/' });
    assert.equal(a.calls[0].args[0], 'fhem:/opt/fhem/');
    const b = setup();
    const info = await b.mounts.mount('fhem', { path: '/' });
    assert.equal(b.calls[0].args[0], 'fhem:/');
    assert.equal(info.partial, false);
    assert.equal(info.mountpoint, '/m/fhem');
  });

  it('hängt Pfade mit Leerzeichen ein und findet sie wieder', async () => {
    const { mounts } = setup();
    const info = await mounts.mount('fhem', { path: '/srv/my dir' });
    assert.equal(info.mountpoint, '/m/fhem.srv-my dir');
    assert.equal(info.remotePath, '/srv/my dir');
  });

  it('weicht bei Namenskollision auf -2 aus', async () => {
    const { mounts, dirs } = setup('fhem:/opt-fhem /m/fhem.opt-fhem fuse.sshfs rw 0 0\n');
    const info = await mounts.mount('fhem', { path: '/opt/fhem' });
    assert.deepEqual(dirs, ['/m/fhem.opt-fhem-2']);
    assert.equal(info.mountpoint, '/m/fhem.opt-fhem-2');
    assert.equal(info.remotePath, '/opt/fhem');
  });

  it('hält einen Teilmount mit gleichem Ordnernamen nicht für den Ganz-Host-Mount eines Alias mit Punkt', async () => {
    const { mounts, calls } = setup('web:/prod /m/web.prod fuse.sshfs rw 0 0\n');
    await assert.rejects(() => mounts.mount('web.prod'), (e) => e.code === 'MOUNT_FAILED' && e.message.includes('belegt'));
    assert.equal(calls.length, 0);
  });

  it('gibt einen vorhandenen Teilmount zurück, ohne sshfs zu starten', async () => {
    const { mounts, calls } = setup('fhem:/opt/fhem /m/fhem.opt-fhem fuse.sshfs rw 0 0\n');
    const info = await mounts.mount('fhem', { path: '/opt/fhem' });
    assert.equal(info.mountpoint, '/m/fhem.opt-fhem');
    assert.equal(calls.length, 0);
  });

  it('lehnt ungültige Pfade ab, ohne etwas anzulegen oder zu starten', async () => {
    const { mounts, calls, dirs } = setup();
    for (const bad of ['/a/../b', 'rel', '', '/a\nb', 5]) {
      await assert.rejects(() => mounts.mount('fhem', { path: bad }), { code: 'INVALID_PATH' }, String(bad));
      await assert.rejects(() => mounts.unmount('fhem', { path: bad }), { code: 'INVALID_PATH' }, String(bad));
    }
    assert.equal(calls.length, 0);
    assert.equal(dirs.length, 0);
  });

  it('hängt Teilmount und Ganz-Host-Mount unabhängig voneinander aus', async () => {
    const { mounts, calls } = setup(
      'fhem:/ /m/fhem fuse.sshfs rw 0 0\nfhem:/opt/fhem /m/fhem.opt-fhem fuse.sshfs rw 0 0\n'
    );
    await mounts.unmount('fhem', { path: '/opt/fhem' });
    assert.deepEqual(calls.at(-1).args, ['-u', '/m/fhem.opt-fhem']);
    assert.deepEqual(mounts.list().map((m) => m.mountpoint), ['/m/fhem']);
    await mounts.mount('fhem', { path: '/opt/fhem' });
    await mounts.unmount('fhem');
    assert.deepEqual(calls.at(-1).args, ['-u', '/m/fhem']);
    assert.deepEqual(mounts.list().map((m) => m.mountpoint), ['/m/fhem.opt-fhem']);
  });

  it('meldet NOT_MOUNTED für einen nicht eingehängten Ordner', async () => {
    const { mounts } = setup('fhem:/ /m/fhem fuse.sshfs rw 0 0\n');
    await assert.rejects(() => mounts.unmount('fhem', { path: '/nicht/da' }), { code: 'NOT_MOUNTED' });
  });

  it('liest /proc/mounts vor sshfs genau einmal und danach einmal frisch', async () => {
    for (const remotePath of [undefined, '/opt/fhem']) {
      let reads = 0;
      let readsBeforeExec;
      let mounted = '';
      const mounts = makeMounts(
        async (cmd, args) => {
          readsBeforeExec = reads;
          mounted = `${args[0]} ${args[1]} fuse.sshfs rw 0 0\n`;
          return result();
        },
        { readProcMounts: () => { reads += 1; return mounted; } }
      );
      await mounts.mount('fhem', { path: remotePath });
      assert.equal(readsBeforeExec, 1, String(remotePath));
      assert.equal(reads, 2, String(remotePath));
    }
  });

  it('wählt den Mountpunkt aus der Belegung zu Beginn, auch wenn sich /proc/mounts danach ändert', async () => {
    // Zweite Lesung: ein anderer Prozess hat denselben Ordner inzwischen eingehängt (Astra, Befund 1).
    const tables = ['', 'fhem:/opt/fhem /m/fhem.opt-fhem fuse.sshfs rw 0 0\n'];
    let reads = 0;
    const dirs = [];
    const mounts = makeMounts(async () => result(), {
      readProcMounts: () => tables[Math.min(reads++, tables.length - 1)],
      mkdir: async (p) => { dirs.push(p); }
    });
    const info = await mounts.mount('fhem', { path: '/opt/fhem' });
    assert.deepEqual(dirs, ['/m/fhem.opt-fhem']);
    assert.equal(info.mountpoint, '/m/fhem.opt-fhem');
  });

  it('räumt den eigenen Ordner auf, wenn nach sshfs ein Eintrag an einem anderen Mountpunkt steht', async () => {
    // Zeitüberschreitung; inzwischen hat ein anderer Prozess denselben Ordner unter fhem.opt-fhem-2 eingehängt.
    for (const res of [result({ code: null, timedOut: true }), result()]) {
      let proc = '';
      const rmdirs = [];
      const mounts = makeMounts(
        async () => {
          proc = 'fhem:/opt/fhem /m/fhem.opt-fhem-2 fuse.sshfs rw 0 0\n';
          return res;
        },
        { readProcMounts: () => proc, rmdir: async (p) => { rmdirs.push(p); } }
      );
      const info = await mounts.mount('fhem', { path: '/opt/fhem' });
      assert.equal(info.mountpoint, '/m/fhem.opt-fhem-2');
      assert.deepEqual(rmdirs, ['/m/fhem.opt-fhem']);
    }
  });
});

describe('sshfsArgs mit Pfad', () => {
  it('hängt bei einem Ordner einen Schrägstrich an, damit sshfs Symlinks folgt', () => {
    assert.equal(sshfsArgs('fhem', '/m/x', { path: '/opt/fhem' })[0], 'fhem:/opt/fhem/');
    assert.equal(sshfsArgs('fhem', '/m/x', { path: '/' })[0], 'fhem:/');
    assert.equal(sshfsArgs('fhem', '/m/x')[0], 'fhem:/');
  });

  it('erkennt Quellen mit und ohne abschließenden Schrägstrich gleich', () => {
    const text = 'fhem:/opt/fhem/ /m/fhem.opt-fhem fuse.sshfs rw 0 0\nfhem:/srv /m/fhem.srv fuse.sshfs rw 0 0\n';
    const mounts = toSshfsMounts(parseProcMounts(text, '/m'));
    assert.deepEqual(mounts.map((m) => m.remotePath), ['/opt/fhem', '/srv']);
    assert.ok(mounts.every((m) => m.partial));
  });
});

describe('sshfsArgs', () => {
  it('liefert die exakten sshfs-Argumente', () => {
    assert.deepEqual(sshfsArgs('docker1', '/m/docker1'), [
      'docker1:/',
      '/m/docker1',
      '-o',
      'reconnect,ServerAliveInterval=15,ServerAliveCountMax=3,ConnectTimeout=8,BatchMode=yes,StrictHostKeyChecking=accept-new'
    ]);
  });

  it('sshfsArgs mit Passwort nutzt password_stdin ohne BatchMode und ohne Schlüssel', () => {
    assert.deepEqual(sshfsArgs('srv', '/m/srv', { password: true }), [
      'srv:/',
      '/m/srv',
      '-o',
      'reconnect,ServerAliveInterval=15,ServerAliveCountMax=3,ConnectTimeout=8,password_stdin,NumberOfPasswordPrompts=1,PubkeyAuthentication=no,PreferredAuthentications=password,StrictHostKeyChecking=yes'
    ]);
    // accept-new darf bei Passwort-Mounts nicht erscheinen
    const opts = sshfsArgs('srv', '/m/srv', { password: true })[3];
    assert.ok(!opts.includes('accept-new'), 'accept-new darf bei Passwort-Mounts nicht erscheinen');
    assert.ok(opts.includes('StrictHostKeyChecking=yes'), 'StrictHostKeyChecking=yes muss enthalten sein');
    // Ohne Flag bleibt das Ergebnis unverändert (accept-new bleibt)
    assert.deepEqual(sshfsArgs('srv', '/m/srv', { password: false }), sshfsArgs('srv', '/m/srv'));
    assert.ok(sshfsArgs('srv', '/m/srv')[3].includes('accept-new'), 'Ohne Passwort bleibt accept-new');
  });
});

describe('createMounts', () => {
  it('hängt erfolgreich ein und verhindert Doppel-Mounts', async () => {
    let mounted = false;
    const calls = [];
    const dirs = [];
    const mounts = makeMounts(
      async (cmd, args, opts) => {
        calls.push({ cmd, args, opts });
        mounted = true;
        return result();
      },
      {
        readProcMounts: () => (mounted ? 'docker1:/ /m/docker1 fuse.sshfs rw 0 0\n' : ''),
        mkdir: async (p) => { dirs.push(p); }
      }
    );

    const info = await mounts.mount('docker1');
    assert.deepEqual(info, { alias: 'docker1', remotePath: '/', mountpoint: '/m/docker1', partial: false });
    assert.deepEqual(dirs, ['/m/docker1']);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, 'sshfs');
    assert.equal(calls[0].opts.timeoutMs, 15000);

    await mounts.mount('docker1');
    assert.equal(calls.length, 1);
  });

  it('lehnt unzulässige Aliase ab, ohne etwas anzulegen oder zu starten', async () => {
    const calls = [];
    const dirs = [];
    const mounts = makeMounts(
      async (cmd, args) => { calls.push({ cmd, args }); return result(); },
      { mkdir: async (p) => { dirs.push(p); } }
    );
    for (const bad of ['a/b', '../x', '..', '-oProxyCommand=x', '', 'a b']) {
      await assert.rejects(() => mounts.mount(bad), { code: 'INVALID_ALIAS' }, bad);
      await assert.rejects(() => mounts.unmount(bad), { code: 'INVALID_ALIAS' }, bad);
    }
    assert.equal(calls.length, 0);
    assert.equal(dirs.length, 0);
  });

  it('räumt bei Fehler und Timeout auf, erkennt nachträglichen Timeout-Mount', async () => {
    const rmdirs = [];
    const mountsFail = makeMounts(
      async () => result({ code: 1, stderr: 'Host key verification failed' }),
      { rmdir: async (p) => { rmdirs.push(p); } }
    );
    await assert.rejects(
      () => mountsFail.mount('a'),
      (e) => e.code === 'MOUNT_FAILED' && e.message.includes('Host key verification failed')
    );
    assert.deepEqual(rmdirs, ['/m/a']);

    const rmdirsTimeout = [];
    const mountsTimeout = makeMounts(
      async () => result({ code: null, timedOut: true }),
      { rmdir: async (p) => { rmdirsTimeout.push(p); } }
    );
    await assert.rejects(() => mountsTimeout.mount('b'), (e) => e.code === 'TIMEOUT');
    assert.deepEqual(rmdirsTimeout, ['/m/b']);
    assert.deepEqual(mountsTimeout.list(), []);

    let lateMounted = false;
    const rmdirsLate = [];
    const mountsLate = createMounts({
      base: '/m',
      readProcMounts: () => (lateMounted ? 'c:/ /m/c fuse.sshfs rw 0 0\n' : ''),
      mkdir: async () => {},
      rmdir: async (p) => { rmdirsLate.push(p); },
      run: async () => {
        lateMounted = true;
        return { code: null, signal: null, stdout: '', stderr: '', timedOut: true };
      }
    });
    const lateInfo = await mountsLate.mount('c');
    assert.equal(lateInfo.alias, 'c');
    assert.deepEqual(rmdirsLate, []);
  });

  it('meldet Exit 0 ohne Eintrag in /proc/mounts als MOUNT_FAILED und räumt auf', async () => {
    const rmdirs = [];
    const mounts = makeMounts(async () => result(), { rmdir: async (p) => { rmdirs.push(p); } });
    await assert.rejects(() => mounts.mount('a'), {
      code: 'MOUNT_FAILED',
      message: 'Mountpunkt /m/a erscheint nach dem Einhängen nicht in /proc/mounts.'
    });
    assert.deepEqual(rmdirs, ['/m/a']);
  });

  it('nennt bei belegtem Ganz-Host-Ordner Mountpunkt, Typ und Quelle', async () => {
    const mounts = makeMounts(async () => result(), { readProcMounts: () => 'srv:/x /m/N nfs rw 0 0\n' });
    await assert.rejects(() => mounts.mount('n'), {
      code: 'MOUNT_FAILED',
      message: 'Mountpunkt /m/N wird bereits von nfs (srv:/x) belegt.'
    });
  });

  it('hängt mit 15000 ms aus', async () => {
    const calls = [];
    const mounts = makeMounts(
      async (cmd, args, opts) => { calls.push(opts); return result(); },
      { readProcMounts: () => 'd1:/ /m/d1 fuse.sshfs rw 0 0\n' }
    );
    await mounts.unmount('d1');
    assert.equal(calls[0].timeoutMs, 15000);
  });

  it('weist bei »remote host has disconnected« auf fehlendes SFTP hin', async () => {
    const make = (stderr) => createMounts({
      base: '/m',
      readProcMounts: () => '',
      mkdir: async () => {},
      rmdir: async () => {},
      run: async () => ({ code: 1, signal: null, stdout: '', stderr, timedOut: false })
    });
    await assert.rejects(
      () => make('remote host has disconnected\n').mount('a'),
      (e) => e.code === 'MOUNT_FAILED'
        && e.message.includes('remote host has disconnected')
        && e.message.includes('openssh-sftp-server')
        && e.message.endsWith('Vermutlich bietet der Server kein SFTP an (bei OpenWrt: `opkg install openssh-sftp-server`).')
    );
    await assert.rejects(
      () => make('Remote Host Has Disconnected').mount('a'),
      (e) => e.message.includes('openssh-sftp-server')
    );
    await assert.rejects(
      () => make('Permission denied').mount('a'),
      (e) => e.code === 'MOUNT_FAILED' && e.message === 'Permission denied' && !e.message.includes('SFTP')
    );
  });

  it('fasst fremde Mounts nicht an, serialisiert parallele Mounts und meldet ENOENT', async () => {
    let sshfsCalls = 0;
    const foreign = createMounts({
      base: '/m',
      readProcMounts: () => 'fremd:/ /m/docker1 fuse.sshfs rw 0 0\nnfs:/x /m/n nfs rw 0 0\n',
      mkdir: async () => {},
      rmdir: async () => {},
      run: async () => {
        sshfsCalls += 1;
        return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false };
      }
    });
    await assert.rejects(() => foreign.mount('docker1'), (e) => e.code === 'MOUNT_FAILED');
    await assert.rejects(() => foreign.mount('n'), (e) => e.code === 'MOUNT_FAILED');
    await assert.rejects(() => foreign.unmount('docker1'), (e) => e.code === 'NOT_MOUNTED');
    assert.equal(sshfsCalls, 0);

    let parallelCalls = 0;
    let isMounted = false;
    const parallel = createMounts({
      base: '/m',
      readProcMounts: () => (isMounted ? 'a:/ /m/a fuse.sshfs rw 0 0\n' : ''),
      mkdir: async () => {},
      rmdir: async () => {},
      run: async () => {
        parallelCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
        isMounted = true;
        return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false };
      }
    });
    await Promise.all([parallel.mount('a'), parallel.mount('a')]);
    assert.equal(parallelCalls, 1);

    const noBin = createMounts({
      base: '/m',
      readProcMounts: () => '',
      mkdir: async () => {},
      rmdir: async () => {},
      run: async () => ({ code: null, signal: null, stdout: '', stderr: '', timedOut: false, spawnError: 'ENOENT' })
    });
    await assert.rejects(
      () => noBin.mount('x'),
      (e) => e.code === 'NOT_INSTALLED' && e.message.includes('sshfs nicht gefunden')
    );
    await assert.rejects(
      () => createMounts({
        base: '/m',
        readProcMounts: () => 'x:/ /m/x fuse.sshfs rw 0 0\n',
        run: async () => ({ code: null, signal: null, stdout: '', stderr: '', timedOut: false, spawnError: 'ENOENT' })
      }).unmount('x'),
      (e) => e.code === 'NOT_INSTALLED' && e.message.includes('fusermount3 nicht gefunden')
    );
  });

  it('hängt aus, erkennt BUSY und unterstützt lazy', async () => {
    const calls = [];
    const rmdirs = [];
    const mounts = createMounts({
      base: '/m',
      readProcMounts: () => 'd1:/ /m/d1 fuse.sshfs rw 0 0\n',
      mkdir: async () => {},
      rmdir: async (p) => { rmdirs.push(p); },
      run: async (cmd, args, opts) => {
        calls.push({ cmd, args, opts });
        if (args[0] === '-u') {
          return { code: 1, signal: null, stdout: '', stderr: 'Device or resource busy', timedOut: false };
        }
        return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false };
      }
    });

    await assert.rejects(() => mounts.unmount('missing'), (e) => e.code === 'NOT_MOUNTED');
    await assert.rejects(() => mounts.unmount('d1'), (e) => e.code === 'BUSY');
    await mounts.unmount('d1', { lazy: true });
    assert.deepEqual(calls[1].args, ['-uz', '/m/d1']);
    assert.equal(calls[1].opts.env.LC_ALL, 'C');
    assert.deepEqual(rmdirs, ['/m/d1']);
  });
});

describe('mount mit Passwort', () => {
  it('mount übergibt das Passwort nur auf stdin und setzt LC_ALL=C', async () => {
    const calls = [];
    let proc = '';
    const mounts = createMounts({
      base: '/m',
      readProcMounts: () => proc,
      mkdir: async () => {},
      rmdir: async () => {},
      run: async (cmd, args, opts) => {
        calls.push({ cmd, args, opts });
        proc = 'srv:/ /m/srv fuse.sshfs rw 0 0\n';
        return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false };
      }
    });

    await mounts.mount('srv', { password: 'geheim' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, 'sshfs');
    assert.equal(calls[0].opts.input, 'geheim\n');
    assert.equal(calls[0].opts.env.LC_ALL, 'C');
    assert.equal(calls[0].opts.timeoutMs, 15000);

    // Das Passwort darf nicht in den sshfs-Argumenten erscheinen
    const argsStr = JSON.stringify(calls[0].args);
    assert.ok(!argsStr.includes('geheim'), 'Passwort darf nicht in sshfs-Argumenten erscheinen');
  });

  it('mount ohne Passwort meldet AUTH_REQUIRED bei Passwort-Servern', async () => {
    const rmdirs = [];
    const mounts = createMounts({
      base: '/m',
      readProcMounts: () => '',
      mkdir: async () => {},
      rmdir: async (p) => { rmdirs.push(p); },
      run: async () => ({
        code: 1,
        signal: null,
        stdout: '',
        stderr: 'Permission denied (publickey,password).\n',
        timedOut: false
      })
    });

    await assert.rejects(
      () => mounts.mount('srv'),
      (e) => e.code === 'AUTH_REQUIRED' && e.message === 'Anmeldung erforderlich.'
    );
    assert.deepEqual(rmdirs, ['/m/srv']);
  });

  it('mount mit Passwort meldet AUTH_FAILED', async () => {
    const rmdirs = [];
    const mounts = createMounts({
      base: '/m',
      readProcMounts: () => '',
      mkdir: async () => {},
      rmdir: async (p) => { rmdirs.push(p); },
      run: async () => ({
        code: 1,
        signal: null,
        stdout: '',
        stderr: 'Permission denied (publickey,keyboard-interactive).\n',
        timedOut: false
      })
    });

    await assert.rejects(
      () => mounts.mount('srv', { password: 'geheim' }),
      (e) => e.code === 'AUTH_FAILED' && e.message === 'Anmeldung fehlgeschlagen.'
    );
    assert.deepEqual(rmdirs, ['/m/srv']);
  });

  it('Permission denied (publickey) bleibt MOUNT_FAILED', async () => {
    const mounts = createMounts({
      base: '/m',
      readProcMounts: () => '',
      mkdir: async () => {},
      rmdir: async () => {},
      run: async () => ({
        code: 1,
        signal: null,
        stdout: '',
        stderr: 'Permission denied (publickey).\n',
        timedOut: false
      })
    });

    await assert.rejects(
      () => mounts.mount('srv'),
      (e) => e.code === 'MOUNT_FAILED'
    );
    // Auch mit Passwort bleibt (publickey) ein MOUNT_FAILED
    await assert.rejects(
      () => mounts.mount('srv', { password: 'geheim' }),
      (e) => e.code === 'MOUNT_FAILED'
    );
  });

  it('Meldungen enthalten das Passwort nicht', async () => {
    const mounts = createMounts({
      base: '/m',
      readProcMounts: () => '',
      mkdir: async () => {},
      rmdir: async () => {},
      run: async () => ({
        code: 1,
        signal: null,
        stdout: '',
        stderr: 'Fehler mit geheim als Token\n',
        timedOut: false
      })
    });

    await assert.rejects(
      () => mounts.mount('srv', { password: 'geheim' }),
      (e) => {
        assert.ok(!e.message.includes('geheim'), 'Passwort darf nicht in der Meldung erscheinen');
        assert.ok(e.message.includes('***'), 'Passwort muss durch *** ersetzt werden');
        return true;
      }
    );
  });

  it('Redaktion funktioniert auch wenn das Passwort Leerzeichen am Ende hat', async () => {
    // Passwort endet mit Leerzeichen; trim() vor clean() würde es verpassen
    const mounts = createMounts({
      base: '/m',
      readProcMounts: () => '',
      mkdir: async () => {},
      rmdir: async () => {},
      run: async () => ({
        code: 1,
        signal: null,
        stdout: '',
        stderr: 'bad abc \n',
        timedOut: false
      })
    });

    await assert.rejects(
      () => mounts.mount('srv', { password: 'abc ' }),
      (e) => {
        assert.ok(!e.message.includes('abc'), 'Passwort darf nicht in der Meldung erscheinen');
        assert.ok(e.message.includes('***'), 'Passwort muss durch *** ersetzt werden');
        return true;
      }
    );
  });

  it('unbekannter Host-Schlüssel mit Passwort liefert Verbindungshinweis', async () => {
    const makeHostKey = (stderr) => createMounts({
      base: '/m',
      readProcMounts: () => '',
      mkdir: async () => {},
      rmdir: async () => {},
      run: async () => ({ code: 255, signal: null, stdout: '', stderr, timedOut: false })
    });

    // »Host key verification failed« mit Passwort → Hinweis mit Alias
    await assert.rejects(
      () => makeHostKey('Host key verification failed.\n').mount('nas', { password: 'geheim' }),
      (e) => e.code === 'HOSTKEY_UNKNOWN'
        && e.message.includes('nas')
        && e.message.includes('Host-Schlüssel')
    );

    // »No ... host key is known« mit Passwort → Hinweis mit Alias
    await assert.rejects(
      () => makeHostKey('No RSA host key is known for nas and you have requested strict checking.\n').mount('nas', { password: 'geheim' }),
      (e) => e.code === 'HOSTKEY_UNKNOWN'
        && e.message.includes('nas')
        && e.message.includes('Host-Schlüssel')
    );

    // Dieselbe stderr ohne Passwort → generisches MOUNT_FAILED, kein Hinweis
    await assert.rejects(
      () => makeHostKey('Host key verification failed.\n').mount('nas'),
      (e) => e.code === 'MOUNT_FAILED' && !e.message.includes('Host-Schlüssel')
    );
  });
});

describe('resolveOpenPath', () => {
  it('rechnet Pfade um und begrenzt exists mit timeoutMs', async () => {
    const yes = async () => true;
    const no = async () => false;
    const hang = () => new Promise(() => {});

    const rootMount = { alias: 'd1', remotePath: '/', mountpoint: '/m/d1' };
    assert.deepEqual(await resolveOpenPath(rootMount, '/docker-data/mqtt', yes), {
      path: '/m/d1/docker-data/mqtt'
    });
    assert.deepEqual(await resolveOpenPath(rootMount, '', yes), { path: '/m/d1' });

    const homeMount = { alias: 'd1', remotePath: '/home/patric', mountpoint: '/m/d1' };
    const outside = await resolveOpenPath(homeMount, '/docker-data', yes);
    assert.equal(outside.path, '/m/d1');
    assert.equal(outside.note, 'Ordner liegt außerhalb dieses Mounts.');

    assert.deepEqual(await resolveOpenPath(homeMount, '/home/patric/x', yes), { path: '/m/d1/x' });

    const neighbor = await resolveOpenPath(homeMount, '/home/patric2/x', yes);
    assert.equal(neighbor.path, '/m/d1');
    assert.ok(neighbor.note);

    const unknownBase = { alias: 'd1', remotePath: '', mountpoint: '/m/d1' };
    const unkRes = await resolveOpenPath(unknownBase, '/docker-data', yes);
    assert.equal(unkRes.path, '/m/d1');
    assert.equal(unkRes.note, 'Ordner lässt sich bei diesem Mount nicht umrechnen – bitte aushängen und neu einhängen');

    const missing = await resolveOpenPath(rootMount, '/nicht-da', no);
    assert.equal(missing.path, '/m/d1');
    assert.equal(missing.note, 'Ordner wurde auf dem Mount nicht gefunden.');

    const invalid = await resolveOpenPath(rootMount, 'relativ', yes);
    assert.deepEqual(invalid, { path: '/m/d1', note: 'Ungültiger Pfad.' });

    const timedOut = await resolveOpenPath(rootMount, '/hang', hang, { timeoutMs: 50 });
    assert.equal(timedOut.path, '/m/d1');
    assert.ok(timedOut.note);
  });
});

describe('Eigene Ziele (#9): Erkennung außerhalb von base und Einhängen am Ziel', () => {
  const T = '/home/u/p/ha';

  it('externalSshfsMounts erkennt Alias-Quellen außerhalb von base', () => {
    const text = [
      'ssh.ha:/homeassistant/ /home/u/p/ha fuse.sshfs rw 0 0',
      'web:/ /home/u/p/web fuse.sshfs rw 0 0',
      'root@192.168.60.20:/homeassistant /home/u/p/hand fuse.sshfs rw 0 0',
      'fhem:/opt/fhem/ /m/fhem.opt-fhem fuse.sshfs rw 0 0',
      'fhem:/opt /home/u/p/nfs nfs rw 0 0'
    ].join('\n');
    assert.deepEqual(externalSshfsMounts(text, '/m'), [
      { alias: 'ssh.ha', remotePath: '/homeassistant', mountpoint: '/home/u/p/ha', partial: true },
      { alias: 'web', remotePath: '/', mountpoint: '/home/u/p/web', partial: false }
    ]);
  });

  it('R3: eine relative Quelle (alias:unterordner) ist kein Ganz-Host-Mount', () => {
    const text = [
      'web:unterordner /home/u/p/rel fuse.sshfs rw 0 0',
      'web:../x /home/u/p/dd fuse.sshfs rw 0 0',
      'web: /home/u/p/leer fuse.sshfs rw 0 0'
    ].join('\n');
    assert.deepEqual(externalSshfsMounts(text, '/m').map((m) => m.mountpoint), ['/home/u/p/leer']);
  });

  it('nimmt außerhalb von base nur Mounts im eigenen Home mit eigener user_id', () => {
    const text = [
      'ssh.ha:/x/ /home/u/p/ok fuse.sshfs rw,user_id=1000,group_id=1000 0 0',
      'ssh.ha:/x/ /home/u/p/fremd fuse.sshfs rw,user_id=1001,group_id=1001 0 0',
      'ssh.ha:/x/ /home/other/p fuse.sshfs rw,user_id=1000,group_id=1000 0 0',
      'ssh.ha:/x/ /home/u/p/ohne fuse.sshfs rw 0 0'
    ].join('\n');
    assert.deepEqual(
      externalSshfsMounts(text, '/home/u/mnt', { home: '/home/u', uid: 1000 }).map((m) => m.mountpoint),
      ['/home/u/p/ok', '/home/u/p/ohne']
    );
  });

  function setup(initial = '', { entries = {}, sshfs = result() } = {}) {
    let proc = initial;
    const calls = [];
    const dirs = [];
    const rmdirs = [];
    const mounts = createMounts({
      base: '/m',
      readProcMounts: () => proc,
      mkdir: async (p) => { dirs.push(p); },
      rmdir: async (p) => { rmdirs.push(p); },
      // entries: Pfad → 'file' | Array der Ordnereinträge; fehlt der Pfad, gibt es ihn nicht.
      stat: async (p) => (entries[p] === undefined ? null : { isDirectory: () => Array.isArray(entries[p]) }),
      readdir: async (p) => entries[p],
      run: async (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === 'sshfs' && sshfs.code === 0) proc += `${args[0]} ${args[1]} fuse.sshfs rw 0 0\n`;
        if (cmd === 'fusermount3') proc = proc.split('\n').filter((l) => !l.includes(` ${args[1]} `)).join('\n');
        return cmd === 'sshfs' ? sshfs : result();
      }
    });
    return { mounts, calls, dirs, rmdirs };
  }

  it('list() enthält Mounts unter base zuerst, dann die außerhalb', () => {
    const { mounts } = setup('ssh.ha:/x/ /home/u/p/ha fuse.sshfs rw 0 0\nfhem:/opt/fhem/ /m/fhem.opt-fhem fuse.sshfs rw 0 0\n');
    assert.deepEqual(mounts.list().map((m) => m.mountpoint), ['/m/fhem.opt-fhem', '/home/u/p/ha']);
  });

  it('list() hängt eingehängte Automounts (onAccessMounts, #15) hinten an', () => {
    const automount = { alias: 'ha', remotePath: '/config', mountpoint: '/home/u/p/cfg', partial: true };
    const mounts = makeMounts(async () => result(), {
      readProcMounts: () => 'fhem:/ /m/fhem fuse.sshfs rw 0 0',
      onAccessMounts: () => [automount]
    });
    assert.deepEqual(mounts.list().map((m) => m.mountpoint), ['/m/fhem', '/home/u/p/cfg']);
    assert.deepEqual(makeMounts(async () => result()).list(), []);
  });

  it('unmount lässt eingehängte Automounts (#15) in Ruhe: kein fusermount3 auf den Link', async () => {
    const calls = [];
    const automount = { alias: 'ha', remotePath: '/config', mountpoint: '/home/u/p/cfg', partial: true, onAccess: true };
    const mounts = makeMounts(async (cmd, args) => { calls.push({ cmd, args }); return result(); }, {
      onAccessMounts: () => [automount]
    });
    await assert.rejects(() => mounts.unmount('ha', { path: '/config' }), { code: 'NOT_MOUNTED' });
    assert.deepEqual(calls, []);
  });

  it('sshfsArgs hängt allow_other nur auf Wunsch an', () => {
    assert.ok(sshfsArgs('a', '/m/a', { allowOther: true })[3].endsWith(',allow_other'));
    assert.ok(!sshfsArgs('a', '/m/a')[3].includes('allow_other'));
  });

  it('hängt einen Ordner am Ziel ein', async () => {
    const { mounts, calls, dirs } = setup();
    const info = await mounts.mount('fhem', { path: '/opt/fhem', target: { path: T, shared: false } });
    assert.deepEqual(dirs, [T]);
    assert.deepEqual(calls[0].args.slice(0, 2), ['fhem:/opt/fhem/', T]);
    assert.ok(!calls[0].args[3].includes('allow_other'));
    assert.deepEqual(info, { alias: 'fhem', remotePath: '/opt/fhem', mountpoint: T, partial: true });
  });

  it('setzt allow_other bei shared', async () => {
    const { mounts, calls } = setup();
    await mounts.mount('fhem', { path: '/opt/fhem', target: { path: T, shared: true } });
    assert.ok(calls[0].args[3].endsWith(',allow_other'));
  });

  it('hängt einen ganzen Host am Ziel ein, auch in einen leeren Ordner', async () => {
    const { mounts, calls } = setup('', { entries: { [T]: [] } });
    const info = await mounts.mount('web', { target: { path: T, shared: false } });
    assert.equal(calls[0].args[0], 'web:/');
    assert.equal(info.partial, false);
    assert.equal(info.mountpoint, T);
  });

  it('löscht das Ziel nach dem Aushängen nicht, unter base weiterhin schon', async () => {
    const { mounts, rmdirs } = setup();
    await mounts.mount('fhem', { path: '/opt/fhem', target: { path: T, shared: false } });
    await mounts.unmount('fhem', { path: '/opt/fhem' });
    assert.deepEqual(rmdirs, []);
    await mounts.mount('web');
    await mounts.unmount('web');
    assert.deepEqual(rmdirs, ['/m/web']);
  });

  it('Review Focus 1: ein Handmount am Ziel belegt es und gilt nicht als eigener Mount', async () => {
    const { mounts, calls } = setup(`root@192.168.60.20:/homeassistant ${T} fuse.sshfs rw 0 0\n`);
    assert.deepEqual(mounts.list(), []);
    await assert.rejects(
      mounts.mount('ssh.ha', { path: '/homeassistant', target: { path: T, shared: false } }),
      (err) => err.code === 'MOUNT_FAILED' && err.message.includes('wird bereits von fuse.sshfs')
    );
    assert.equal(calls.length, 0);
  });

  it('Review Focus 2: ein fehlgeschlagenes Einhängen löscht das Ziel nicht', async () => {
    const { mounts, rmdirs } = setup('', {
      entries: { [T]: [] },
      sshfs: result({ code: 1, stderr: 'fhem@x: Permission denied (publickey).' })
    });
    await assert.rejects(mounts.mount('fhem', { path: '/opt/fhem', target: { path: T, shared: false } }));
    assert.deepEqual(rmdirs, []);
  });

  it('Review Focus 3: nicht leeres Ziel oder Datei am Ziel wird abgewiesen', async () => {
    const full = setup('', { entries: { [T]: ['a.txt'] } });
    await assert.rejects(full.mounts.mount('fhem', { path: '/opt/fhem', target: { path: T, shared: false } }), {
      code: 'MOUNT_FAILED',
      message: `Ziel ist nicht leer: ${T}`
    });
    assert.equal(full.calls.length, 0);
    const file = setup('', { entries: { [T]: 'file' } });
    await assert.rejects(file.mounts.mount('fhem', { path: '/opt/fhem', target: { path: T, shared: false } }), {
      code: 'MOUNT_FAILED',
      message: `Ziel ist kein Ordner: ${T}`
    });
    assert.equal(file.calls.length, 0);
  });

  it('R5: Zielfehler sind dauerhaft markiert', async () => {
    const full = setup('', { entries: { [T]: ['a.txt'] } });
    await assert.rejects(full.mounts.mount('fhem', { target: { path: T, shared: false } }), (e) => e.permanent === true);
    const file = setup('', { entries: { [T]: 'file' } });
    await assert.rejects(file.mounts.mount('fhem', { target: { path: T, shared: false } }), (e) => e.permanent === true);
    const busy = setup(`x:/y ${T} fuse.sshfs rw 0 0\n`);
    await assert.rejects(busy.mounts.mount('fhem', { target: { path: T, shared: false } }), (e) => e.permanent === true);
  });

  it('R6: stat-, readdir- und mkdir-Fehler werden zu deutschen Meldungen mit Code', async () => {
    const fail = (where, code) => {
      const err = Object.assign(new Error(`${code}: english node text`), { code });
      return createMounts({
        base: '/m',
        readProcMounts: () => '',
        stat: async () => { if (where === 'stat') throw err; return where === 'mkdir' ? null : { isDirectory: () => true }; },
        readdir: async () => { if (where === 'readdir') throw err; return []; },
        mkdir: async () => { if (where === 'mkdir') throw err; },
        run: async () => result()
      });
    };
    const opts = { target: { path: T, shared: false } };
    await assert.rejects(fail('stat', 'EACCES').mount('fhem', opts), { code: 'MOUNT_FAILED', message: `Keine Berechtigung für ${T}.` });
    await assert.rejects(fail('readdir', 'EACCES').mount('fhem', opts), { message: `Keine Berechtigung für ${T}.` });
    await assert.rejects(fail('mkdir', 'EROFS').mount('fhem', opts), { code: 'MOUNT_FAILED', message: `Ziel ${T} nicht nutzbar (EROFS).` });
    await assert.rejects(fail('mkdir', 'EACCES').mount('fhem', opts), (e) => e.permanent === true);
  });

  it('Review Focus 5: fehlendes user_allow_other ergibt eine verständliche Meldung', async () => {
    const { mounts } = setup('', {
      sshfs: result({ code: 1, stderr: "fusermount3: option allow_other only allowed if 'user_allow_other' is set in /etc/fuse.conf" })
    });
    await assert.rejects(mounts.mount('fhem', { path: '/opt/fhem', target: { path: T, shared: true } }), {
      code: 'MOUNT_FAILED',
      message: 'Freigabe für andere Benutzer nicht erlaubt: In /etc/fuse.conf fehlt »user_allow_other«.'
    });
  });
});

describe('Eigene Ziele (#9): Symlinks im Zielpfad (Review I-1)', () => {
  // realpaths: bekannte Pfade → echter Pfad; alles darunter wird über den nächsten bekannten Vorfahren aufgelöst.
  function setup(realpaths) {
    let proc = '';
    const calls = [];
    const dirs = [];
    const mounts = createMounts({
      base: '/home/u/mnt',
      home: '/home/u',
      uid: 1000,
      readProcMounts: () => proc,
      mkdir: async (p) => { dirs.push(p); },
      rmdir: async () => {},
      stat: async () => null,
      readdir: async () => [],
      realpath: async (p) => {
        if (p in realpaths) return realpaths[p];
        throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
      },
      run: async (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === 'sshfs') proc += `${args[0]} ${args[1]} fuse.sshfs rw,user_id=1000,group_id=1000 0 0\n`;
        return result();
      }
    });
    return { mounts, calls, dirs };
  }

  it('lehnt ein Ziel ab, das über einen Symlink aus dem Home herausführt', async () => {
    const { mounts, calls, dirs } = setup({ '/home/u': '/home/u', '/home/u/projekte': '/data/projekte' });
    await assert.rejects(mounts.mount('ha', { path: '/config', target: { path: '/home/u/projekte/ha/config', shared: false } }), {
      code: 'MOUNT_FAILED',
      message: 'Ziel führt über einen symbolischen Link aus dem Home-Verzeichnis heraus: /home/u/projekte/ha/config → /data/projekte/ha/config'
    });
    assert.equal(calls.length, 0);
    assert.deepEqual(dirs, []);
  });

  it('hängt bei einem Symlink innerhalb des Home am echten Pfad ein und erkennt den Mount', async () => {
    const { mounts, calls } = setup({ '/home/u': '/home/u', '/home/u/projekte': '/home/u/platte/projekte' });
    const info = await mounts.mount('ha', { path: '/config', target: { path: '/home/u/projekte/ha/config', shared: false } });
    assert.equal(calls[0].args[1], '/home/u/platte/projekte/ha/config');
    assert.equal(info.mountpoint, '/home/u/platte/projekte/ha/config');
    assert.equal(mounts.list().length, 1);
  });

  it('erkennt Mounts bei einem Home, das selbst ein Symlink ist', async () => {
    const { mounts } = setup({ '/home/u': '/data/home/u', '/home/u/p': '/data/home/u/p' });
    const info = await mounts.mount('ha', { path: '/config', target: { path: '/home/u/p/ha', shared: false } });
    assert.equal(info.mountpoint, '/data/home/u/p/ha');
  });

  it('Review I-2: ein Symlink ins Basisverzeichnis nennt das tatsächliche Basisverzeichnis', async () => {
    const { mounts } = setup({ '/home/u': '/home/u', '/home/u/projekte': '/home/u/mnt/projekte' });
    await assert.rejects(mounts.mount('ha', { path: '/config', target: { path: '/home/u/projekte/ha', shared: false } }), {
      code: 'MOUNT_FAILED',
      message: 'Ziel führt über einen symbolischen Link ins Basisverzeichnis (~/mnt): /home/u/projekte/ha → /home/u/mnt/projekte/ha'
    });
  });

  it('meldet einen Pfad, der sich nicht auflösen lässt, verständlich', async () => {
    const { mounts } = setup({});
    const m = createMounts({
      base: '/home/u/mnt', home: '/home/u', uid: 1000, readProcMounts: () => '',
      mkdir: async () => {}, rmdir: async () => {}, stat: async () => null, readdir: async () => [],
      realpath: async () => { throw Object.assign(new Error('ENOTDIR: not a directory'), { code: 'ENOTDIR' }); },
      run: async () => result()
    });
    await assert.rejects(m.mount('ha', { path: '/config', target: { path: '/home/u/datei/ha', shared: false } }), {
      code: 'MOUNT_FAILED',
      message: 'Ziel kann nicht angelegt werden: /home/u/datei/ha'
    });
    assert.ok(mounts);
  });
});

describe('Basisverzeichnis als Getter (#8)', () => {
  function setup(getBase, extra = {}) {
    let proc = '';
    const rmdirs = [];
    const mounts = createMounts({
      base: getBase,
      readProcMounts: () => proc,
      mkdir: async () => {},
      rmdir: async (p) => { rmdirs.push(p); },
      run: async (cmd, args) => {
        if (cmd === 'sshfs') proc += `${args[0]} ${args[1]} fuse.sshfs rw 0 0\n`;
        if (cmd === 'fusermount3') proc = proc.split('\n').filter((l) => !l.includes(` ${args[1]} `)).join('\n');
        return result();
      },
      ...extra
    });
    return { mounts, rmdirs };
  }

  it('Review Focus 5: ein Wechsel wirkt sofort auf das nächste Einhängen', async () => {
    let current = '/m';
    const { mounts } = setup(() => current);
    assert.equal((await mounts.mount('web')).mountpoint, '/m/web');
    current = '/n';
    assert.equal((await mounts.mount('db')).mountpoint, '/n/db');
    assert.equal((await mounts.mount('fhem', { path: '/opt/fhem' })).mountpoint, '/n/fhem.opt-fhem');
    // Der alte Mount bleibt über seine Quelle erkennbar.
    assert.deepEqual(mounts.list().map((m) => m.mountpoint).sort(), ['/m/web', '/n/db', '/n/fhem.opt-fhem']);
  });

  it('räumt Ordner in alten Basisverzeichnissen (ownBases) beim Aushängen weg', async () => {
    let current = '/m';
    const withOld = setup(() => current, { ownBases: () => ['/m'] });
    await withOld.mounts.mount('web');
    current = '/n';
    await withOld.mounts.unmount('web');
    assert.deepEqual(withOld.rmdirs, ['/m/web']);

    let cur2 = '/m';
    const without = setup(() => cur2);
    await without.mounts.mount('web');
    cur2 = '/n';
    await without.mounts.unmount('web');
    assert.deepEqual(without.rmdirs, []);
  });
});
