import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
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

    await launcher.openWorkspace('/c/x.code-workspace');
    assert.equal(calls[0].cmd, 'code');
    assert.deepEqual(calls[0].args, ['/c/x.code-workspace']);
    assert.deepEqual(calls[0].opts, { detached: true, stdio: 'ignore' });
    assert.equal(calls[0].isUnreffed(), true);

    await launcher.openInFileManager('/m/a');
    assert.equal(calls[1].cmd, 'xdg-open');
    assert.deepEqual(calls[1].args, ['/m/a']);
    assert.equal(calls[1].isUnreffed(), true);

    await launcher.openRemoteSsh('docker1', '/docker-data');
    assert.equal(calls[2].cmd, 'code');
    assert.deepEqual(calls[2].args, ['-n', '--remote', 'ssh-remote+docker1', '/docker-data']);

    await launcher.openRemoteSsh('docker1', '');
    assert.equal(calls[3].cmd, 'code');
    assert.deepEqual(calls[3].args, ['-n', '--remote', 'ssh-remote+docker1']);
  });

  it('openTerminal lehnt Pfade mit Backslash ohne Start ab', async () => {
    const { fakeSpawn, calls } = makeFakeSpawn('spawn');
    const launcher = createLauncher({ spawn: fakeSpawn });
    await assert.rejects(() => launcher.openTerminal('web1', '/a\\b'), { message: 'Ungültiger Pfad.' });
    assert.equal(calls.length, 0);
  });

  it('lehnt bei ENOENT verständlich ab', async () => {
    const { fakeSpawn } = makeFakeSpawn('error');
    const launcher = createLauncher({ spawn: fakeSpawn });
    await assert.rejects(
      () => launcher.openTerminal('web1'),
      (e) => e.message.includes('wezterm konnte nicht gestartet werden')
    );
  });

  it('lehnt bei Zeitüberschreitung ab', async () => {
    const { fakeSpawn } = makeFakeSpawn('hang');
    const launcher = createLauncher({ spawn: fakeSpawn, timeoutMs: 50 });
    await assert.rejects(
      () => launcher.openWorkspace('/c/x.code-workspace'),
      (e) => e.message.includes('Start hat zu lange gedauert')
    );
  });

  it('startet wezterm auf Server-Ebene ohne Pfad', async () => {
    const { fakeSpawn, calls } = makeFakeSpawn('spawn');
    const launcher = createLauncher({ spawn: fakeSpawn });
    await launcher.openTerminal('web1');
    assert.equal(calls[0].cmd, 'wezterm');
    assert.deepEqual(calls[0].args, ['start', '--', 'ssh', '--', 'web1']);
    assert.deepEqual(calls[0].opts, { detached: true, stdio: 'ignore' });
    assert.equal(calls[0].isUnreffed(), true);
  });

  it('startet wezterm mit Pfad, für die entfernte Shell maskiert', async () => {
    const { fakeSpawn, calls } = makeFakeSpawn('spawn');
    const launcher = createLauncher({ spawn: fakeSpawn });
    await launcher.openTerminal('web1', "/srv/it's here");
    assert.equal(calls[0].cmd, 'wezterm');
    assert.deepEqual(calls[0].args, [
      'start', '--', 'ssh', '-t', '--', 'web1',
      "cd -- '/srv/it'\\''s here' && exec sh -c 'if [ -f \"$SHELL\" ] && [ -x \"$SHELL\" ]; then exec \"$SHELL\" -l; fi; " +
        "command -v bash >/dev/null && exec bash -l; exec sh -l'"
    ]);
    assert.deepEqual(calls[0].opts, { detached: true, stdio: 'ignore' });
  });

  it('öffnet einen Ordner in einem neuen Code-Fenster', async () => {
    const { fakeSpawn, calls } = makeFakeSpawn('spawn');
    const launcher = createLauncher({ spawn: fakeSpawn });
    await launcher.openInNewCodeWindow('/m/a');
    assert.equal(calls[0].cmd, 'code');
    assert.deepEqual(calls[0].args, ['-n', '/m/a']);
  });

  it('openRemoteSsh ohne Pfad hat kein letztes Argument', async () => {
    const { fakeSpawn, calls } = makeFakeSpawn('spawn');
    const launcher = createLauncher({ spawn: fakeSpawn });
    await launcher.openRemoteSsh('web1', '/srv');
    await launcher.openRemoteSsh('web1');
    assert.deepEqual(calls[0].args, ['-n', '--remote', 'ssh-remote+web1', '/srv']);
    assert.deepEqual(calls[1].args, ['-n', '--remote', 'ssh-remote+web1']);
  });

  it('lehnt ungültige Aliase ab, ohne zu starten', async () => {
    const { fakeSpawn, calls } = makeFakeSpawn('spawn');
    const launcher = createLauncher({ spawn: fakeSpawn });
    for (const bad of ['-oProxyCommand=x', 'a b', '']) {
      await assert.rejects(() => launcher.openTerminal(bad), /Ungültiger Alias\./);
    }
    await assert.rejects(() => launcher.openRemoteSsh('-x'), /Ungültiger Alias\./);
    assert.equal(calls.length, 0);
  });

  it('Terminal-Befehl betritt per echter sh einen Ordner mit Sonderzeichen', async () => {
    const { fakeSpawn, calls } = makeFakeSpawn('spawn');
    const launcher = createLauncher({ spawn: fakeSpawn });
    const base = mkdtempSync(join(tmpdir(), 'ssm-term-'));
    try {
      const dir = join(base, "-it's $HOME `x` dir");
      mkdirSync(dir);
      await launcher.openTerminal('web1', dir);
      const remoteCmd = calls[0].args.at(-1);
      const out = runRemote(remoteCmd, { SHELL: fakeShell(base, 'login'), PATH: process.env.PATH });
      assert.equal(out, `login -l ${realpathSync(dir)}`);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('Terminal-Befehl weicht auf bash aus, wenn $SHELL auf dem Server fehlt', async () => {
    // Bei manchen Hostern (chroot) zeigt $SHELL auf eine Datei, die in der Sitzung nicht existiert.
    const { fakeSpawn, calls } = makeFakeSpawn('spawn');
    const launcher = createLauncher({ spawn: fakeSpawn });
    const base = mkdtempSync(join(tmpdir(), 'ssm-term-'));
    try {
      const bin = join(base, 'bin');
      mkdirSync(bin);
      fakeShell(bin, 'bash');
      await launcher.openTerminal('web1', base);
      const remoteCmd = calls[0].args.at(-1);
      const out = runRemote(remoteCmd, { SHELL: '/usr/local/bin/ssh-bash', PATH: `${bin}:${process.env.PATH}` });
      assert.equal(out, `bash -l ${realpathSync(base)}`);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

/** Legt ein ausführbares Skript an, das seinen Namen, seine Argumente und den Ordner ausgibt. */
function fakeShell(dir, name) {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\necho "${name} $* $(pwd -P)"\n`, { mode: 0o755 });
  return file;
}

/** Führt den entfernten Befehl so aus, wie sshd es täte: über eine echte sh -c. */
function runRemote(remoteCmd, env) {
  return execFileSync('sh', ['-c', remoteCmd], { encoding: 'utf8', env }).trim();
}
