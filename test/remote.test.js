import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { LIST_SCRIPT, buildRemoteCommand, createRemote, MAX_ENTRIES } from '../server/remote.js';
import { makeTempHome } from './helpers.js';

const SSH_OPTS = ['-n', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'StrictHostKeyChecking=accept-new'];

const DANGEROUS = ["x';id;'", "a'(id)'b", "it's $x", '-n', 'mit leer', '`y` "z"; -w'];

// Führt das Skript direkt (Positionsparameter) und die komplette ssh-Befehlszeile über die jeweilige Shell aus.
function runVariants(shell, cwdPath) {
  const direct = spawnSync(shell[0], [...shell.slice(1), LIST_SCRIPT, 'sh', cwdPath]);
  const wrapped = spawnSync(shell[0], [...shell.slice(1), buildRemoteCommand(cwdPath)]);
  return [direct, wrapped];
}

const names = (res) => res.stdout.toString('utf8').split('\0').filter(Boolean).sort();

const shells = [['sh', '-c']];
if (fs.existsSync('/usr/bin/busybox')) shells.push(['/usr/bin/busybox', 'sh', '-c']);

test('LIST_SCRIPT enthält kein einfaches Anführungszeichen', () => {
  assert.ok(!LIST_SCRIPT.includes("'"));
});

for (const shell of shells) {
  const label = shell[0] === 'sh' ? 'sh' : 'busybox sh';

  test(`Listenbefehl (${label}): Ordner und Symlinks auf Ordner, auch versteckte`, () => {
    const { home, cleanup } = makeTempHome();
    try {
      for (const d of ['a', '.versteckt', 'mit leer', '-strich', '..punkte']) {
        fs.mkdirSync(path.join(home, d));
      }
      fs.writeFileSync(path.join(home, 'datei'), 'x');
      fs.symlinkSync('a', path.join(home, 'link'));
      for (const res of runVariants(shell, home)) {
        assert.equal(res.status, 0);
        assert.deepEqual(names(res), ['-strich', '.versteckt', '..punkte', 'a', 'link', 'mit leer'].sort());
      }
    } finally {
      cleanup();
    }
  });

  for (const bad of DANGEROUS) {
    test(`Listenbefehl (${label}): Pfadname ${JSON.stringify(bad)} liefert genau den Unterordner`, () => {
      const { home, cleanup } = makeTempHome();
      try {
        const dir = path.join(home, bad);
        fs.mkdirSync(path.join(dir, 'kind'), { recursive: true });
        for (const res of runVariants(shell, dir)) {
          assert.equal(res.status, 0);
          assert.deepEqual(names(res), ['kind']);
        }
        // Ein Unterordner mit gefährlichem Namen erscheint nur als Name.
        fs.mkdirSync(path.join(dir, bad));
        for (const res of runVariants(shell, dir)) {
          assert.deepEqual(names(res), [bad, 'kind'].sort());
        }
      } finally {
        cleanup();
      }
    });
  }

  test(`Listenbefehl (${label}): fehlender Pfad endet mit Exit-Code 3`, () => {
    const { home, cleanup } = makeTempHome();
    try {
      for (const res of runVariants(shell, path.join(home, 'gibt-es-nicht'))) {
        assert.equal(res.status, 3);
        assert.equal(res.stdout.length, 0);
      }
    } finally {
      cleanup();
    }
  });

  test(`Listenbefehl (${label}): leerer Ordner liefert nichts und Exit-Code 0`, () => {
    const { home, cleanup } = makeTempHome();
    try {
      for (const res of runVariants(shell, home)) {
        assert.equal(res.status, 0);
        assert.equal(res.stdout.length, 0);
      }
    } finally {
      cleanup();
    }
  });
}

function fakeRun(result) {
  const calls = [];
  const fn = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return typeof result === 'function' ? result(cmd, args, opts) : result;
  };
  fn.calls = calls;
  return fn;
}

const ok = (names) => ({ code: 0, signal: null, stdout: names.map((n) => `${n}\0`).join(''), stderr: '', timedOut: false });

test('listDirs: genauer Argumentvektor', async () => {
  const run = fakeRun(ok(['x']));
  const remote = createRemote({ run, timeoutMs: 1234 });
  await remote.listDirs('web1', '/srv/app/');
  assert.equal(run.calls.length, 1);
  assert.equal(run.calls[0].cmd, 'ssh');
  assert.deepEqual(run.calls[0].args, [...SSH_OPTS, '--', 'web1', buildRemoteCommand('/srv/app')]);
  assert.equal(run.calls[0].opts.timeoutMs, 1234);
});

test('listDirs: Alias mit führendem Strich steht hinter --', async () => {
  const run = fakeRun(ok([]));
  await createRemote({ run }).listDirs('-oProxyCommand=x', '/');
  const args = run.calls[0].args;
  assert.ok(args.indexOf('--') < args.indexOf('-oProxyCommand=x'));
  assert.equal(run.calls[0].opts.timeoutMs, 10000);
});

test('listDirs: leerer Pfad zählt als Wurzel', async () => {
  const run = fakeRun(ok(['etc']));
  const res = await createRemote({ run }).listDirs('web1', '');
  assert.equal(res.path, '/');
  assert.deepEqual(res.dirs, [{ name: 'etc', path: '/etc' }]);
});

test('listDirs: Sortierung sichtbar zuerst, dann versteckt', async () => {
  const run = fakeRun(ok(['b', '.z', 'A', '.a']));
  const res = await createRemote({ run }).listDirs('web1', '/srv');
  assert.deepEqual(res.dirs.map((d) => d.name), ['A', 'b', '.a', '.z']);
  assert.deepEqual(res.dirs.map((d) => d.path), ['/srv/A', '/srv/b', '/srv/.a', '/srv/.z']);
  assert.equal(res.truncated, false);
});

test('listDirs: mehr als 500 Einträge werden gekürzt', async () => {
  const names = Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => `d${String(i).padStart(4, '0')}`);
  const res = await createRemote({ run: fakeRun(ok(names)) }).listDirs('web1', '/srv');
  assert.equal(res.dirs.length, 500);
  assert.equal(res.truncated, true);
  assert.equal(res.dirs[0].name, 'd0000');
});

test('listDirs: genau 500 Einträge sind nicht gekürzt', async () => {
  const names = Array.from({ length: MAX_ENTRIES }, (_, i) => `d${i}`);
  const res = await createRemote({ run: fakeRun(ok(names)) }).listDirs('web1', '/srv');
  assert.equal(res.dirs.length, 500);
  assert.equal(res.truncated, false);
});

test('listDirs: unbrauchbare Namen fallen weg', async () => {
  const run = fakeRun(ok(['gut', 'neu\nzeile', '.', '..', 'a/b', 'tab\tx', 'del\x7fx', 'kaputt�name', '', 'ok2']));
  const res = await createRemote({ run }).listDirs('web1', '/');
  assert.deepEqual(res.dirs, [
    { name: 'gut', path: '/gut' },
    { name: 'ok2', path: '/ok2' }
  ]);
});

test('listDirs: Backslash im Namen fällt weg, im Pfad ist INVALID_PATH', async () => {
  const res = await createRemote({ run: fakeRun(ok(['gut', 'a\\b'])) }).listDirs('web1', '/');
  assert.deepEqual(res.dirs, [{ name: 'gut', path: '/gut' }]);
  const run = fakeRun(ok(['x']));
  await assert.rejects(() => createRemote({ run }).listDirs('web1', '/a\\b'), { code: 'INVALID_PATH' });
});

test('listDirs: Kindpfade bei Wurzel und bei /srv', async () => {
  const root = await createRemote({ run: fakeRun(ok(['etc'])) }).listDirs('web1', '/');
  assert.equal(root.dirs[0].path, '/etc');
  const srv = await createRemote({ run: fakeRun(ok(['www'])) }).listDirs('web1', '/srv');
  assert.equal(srv.dirs[0].path, '/srv/www');
});

test('listDirs: ungültiger Pfad liefert INVALID_PATH ohne ssh', async () => {
  for (const p of ['/a/../b', 'relativ', 42, null, '/a\nb']) {
    const run = fakeRun(ok([]));
    await assert.rejects(createRemote({ run }).listDirs('web1', p), { code: 'INVALID_PATH' });
    assert.equal(run.calls.length, 0);
  }
});

const failure = (over) => ({ code: 255, signal: null, stdout: '', stderr: '', timedOut: false, ...over });

for (const [name, result, code] of [
  ['Zeitüberschreitung', failure({ code: null, signal: 'SIGTERM', timedOut: true }), 'TIMEOUT'],
  ['Ordner nicht gefunden', failure({ code: 3 }), 'NOT_FOUND'],
  ['Hostschlüssel geändert', failure({ stderr: '@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@' }), 'HOSTKEY'],
  ['Hostschlüssel nicht bestätigt', failure({ stderr: 'Host key verification failed.' }), 'HOSTKEY'],
  ['Zugriff verweigert', failure({ stderr: 'web1: Permission denied (publickey).' }), 'DENIED'],
  ['nicht erreichbar', failure({ stderr: 'ssh: connect to host web1 port 22: No route to host' }), 'UNREACHABLE'],
  ['anderer Fehler', failure({ code: 1, stderr: 'irgendwas' }), 'SSH_FAILED'],
  ['Startfehler', failure({ code: null, spawnError: 'ENOENT' }), 'SSH_FAILED'],
  ['Signal ohne Code', failure({ code: null, signal: 'SIGKILL' }), 'SSH_FAILED']
]) {
  test(`listDirs: Fehlercode ${code} (${name})`, async () => {
    await assert.rejects(createRemote({ run: fakeRun(result) }).listDirs('web1', '/'), (err) => {
      assert.equal(err.code, code);
      assert.ok(err.message.length > 0);
      return true;
    });
  });
}

test('listDirs: HOSTKEY-Meldung nennt den geänderten Hostschlüssel', async () => {
  const run = fakeRun(failure({ stderr: 'REMOTE HOST IDENTIFICATION HAS CHANGED' }));
  await assert.rejects(createRemote({ run }).listDirs('web1', '/'), /Hostschlüssel.*geändert/);
});

test('listDirs: Puffergrenze liefert truncated ohne den abgeschnittenen letzten Eintrag', async () => {
  // »ä« besteht aus zwei Bytes; der Puffer endet mitten im Zeichen und ergibt U+FFFD.
  const partial = Buffer.from('b\0a\0ä', 'utf8').subarray(0, -1).toString('utf8');
  const run = fakeRun({ code: null, signal: null, stdout: partial, stderr: '', timedOut: false, spawnError: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
  const res = await createRemote({ run }).listDirs('web1', '/srv');
  assert.equal(res.truncated, true);
  assert.deepEqual(res.dirs.map((d) => d.name), ['a', 'b']);
});

test('listDirs: Puffergrenze direkt nach einem NUL behält den vollständigen letzten Eintrag', async () => {
  const run = fakeRun({ code: null, signal: null, stdout: 'a\0b\0', stderr: '', timedOut: false, spawnError: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
  const res = await createRemote({ run }).listDirs('web1', '/srv');
  assert.equal(res.truncated, true);
  assert.deepEqual(res.dirs.map((d) => d.name), ['a', 'b']);
});

test('listDirs: abgeschnittenes letztes Stück fällt weg', async () => {
  const run = fakeRun({ code: null, signal: null, stdout: 'a\0b\0cd', stderr: '', timedOut: false, spawnError: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
  const res = await createRemote({ run }).listDirs('web1', '/srv');
  assert.equal(res.truncated, true);
  assert.deepEqual(res.dirs.map((d) => d.name), ['a', 'b']);
});

test('listDirs: der verpackte Befehl läuft in einer echten sh', async () => {
  const { home, cleanup } = makeTempHome();
  try {
    const dir = path.join(home, "it's $x mit leer");
    fs.mkdirSync(path.join(dir, 'kind eins'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.versteckt'));
    fs.writeFileSync(path.join(dir, 'datei'), 'x');
    const run = fakeRun(async (cmd, args) => {
      const out = execFileSync('sh', ['-c', args[args.length - 1]], { encoding: 'utf8' });
      return { code: 0, signal: null, stdout: out, stderr: '', timedOut: false };
    });
    const res = await createRemote({ run }).listDirs('web1', dir);
    assert.deepEqual(res.dirs.map((d) => d.name), ['kind eins', '.versteckt']);
  } finally {
    cleanup();
  }
});

function trackingRun() {
  let active = 0;
  let max = 0;
  const perAlias = new Map();
  const resolvers = [];
  const fn = (cmd, args) => {
    const alias = args[args.indexOf('--') + 1];
    active += 1;
    max = Math.max(max, active);
    perAlias.set(alias, (perAlias.get(alias) ?? 0) + 1);
    return new Promise((resolve) => {
      resolvers.push(() => {
        active -= 1;
        resolve(alias.startsWith('bad') ? failure({ code: 1 }) : ok(['x']));
      });
    });
  };
  return { fn, resolvers, get max() { return max; }, get active() { return active; } };
}

const tick = () => new Promise((r) => setImmediate(r));

test('listDirs: gleicher Alias (ohne Groß-/Kleinschreibung) läuft nacheinander', async () => {
  const t = trackingRun();
  const remote = createRemote({ run: t.fn });
  const p1 = remote.listDirs('Web1', '/a');
  const p2 = remote.listDirs('web1', '/b');
  const p3 = remote.listDirs('WEB1', '/c');
  await tick();
  assert.equal(t.active, 1);
  t.resolvers.shift()();
  await p1;
  await tick();
  assert.equal(t.active, 1);
  t.resolvers.shift()();
  await p2;
  await tick();
  t.resolvers.shift()();
  await p3;
  assert.equal(t.max, 1);
});

test('listDirs: anderer Alias läuft parallel', async () => {
  const t = trackingRun();
  const remote = createRemote({ run: t.fn });
  const p1 = remote.listDirs('web1', '/a');
  const p2 = remote.listDirs('db1', '/a');
  await tick();
  assert.equal(t.active, 2);
  t.resolvers.forEach((r) => r());
  await Promise.all([p1, p2]);
});

test('listDirs: Fehler blockiert die Warteschlange nicht', async () => {
  const t = trackingRun();
  const remote = createRemote({ run: t.fn });
  const p1 = remote.listDirs('bad1', '/a');
  const p2 = remote.listDirs('bad1', '/b');
  await tick();
  t.resolvers.shift()();
  await assert.rejects(p1, { code: 'SSH_FAILED' });
  await tick();
  assert.equal(t.active, 1);
  t.resolvers.shift()();
  await assert.rejects(p2, { code: 'SSH_FAILED' });
  const p3 = remote.listDirs('bad1', '/c');
  await tick();
  t.resolvers.shift()();
  await assert.rejects(p3, { code: 'SSH_FAILED' });
});

test('listDirs: Fehler im run-Aufruf (Wurf) blockiert die Warteschlange nicht', async () => {
  let n = 0;
  const run = async () => {
    n += 1;
    if (n === 1) throw new Error('kaputt');
    return ok(['x']);
  };
  const remote = createRemote({ run });
  await assert.rejects(remote.listDirs('web1', '/'));
  const res = await remote.listDirs('web1', '/');
  assert.equal(res.dirs.length, 1);
});

test('listDirs: viele Aliase hinterlassen keine Einträge in der Warteschlangentabelle', async () => {
  const remote = createRemote({ run: fakeRun(ok(['x'])) });
  for (let i = 0; i < 50; i += 1) await remote.listDirs(`h${i}`, '/');
  assert.equal(remote._pendingCount(), 0);
});
