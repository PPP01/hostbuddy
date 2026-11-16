import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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

describe('Fake-Starter und Fake-ssh', () => {
  function setupLaunch() {
    const t = setup();
    const launchLog = path.join(t.home, 'launch.log');
    createFakeBinaries(t.bin, { procFile: t.procFile, busyFile: t.busyFile, launchLog });
    return { ...t, launchLog, env: { ...process.env, PATH: `${t.bin}:${process.env.PATH}` } };
  }
  const exec = (t, cmd, args, env = t.env) =>
    execFileSync(cmd, args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  it('wezterm protokolliert Aufruf und je ein Argument pro Zeile', () => {
    const t = setupLaunch();
    try {
      exec(t, 'wezterm', ['start', '--', 'ssh', 'a']);
      exec(t, 'code', ['-n', 'mit Leerzeichen']);
      exec(t, 'xdg-open', ['/x']);
      assert.equal(
        fs.readFileSync(t.launchLog, 'utf8'),
        'CALL wezterm\nARG start\nARG --\nARG ssh\nARG a\nCALL code\nARG -n\nARG mit Leerzeichen\nCALL xdg-open\nARG /x\n'
      );
    } finally {
      t.cleanup();
    }
  });

  it('Starter laufen ohne launchLog und schreiben nichts', () => {
    const t = setup();
    try {
      execFileSync('wezterm', ['start'], {
        env: { ...process.env, PATH: `${t.bin}:${process.env.PATH}` },
        stdio: ['ignore', 'pipe', 'pipe']
      });
      assert.equal(fs.existsSync(path.join(t.home, 'launch.log')), false);
    } finally {
      t.cleanup();
    }
  });

  it('sshfs legt den Ordner srv unter dem Mountpunkt an', () => {
    const t = setupLaunch();
    try {
      const mp = path.join(t.home, 'mnt', 'docker1');
      fs.mkdirSync(mp, { recursive: true });
      exec(t, 'sshfs', ['docker1:/', mp, '-o', 'reconnect']);
      assert.equal(fs.statSync(path.join(mp, 'srv')).isDirectory(), true);
    } finally {
      t.cleanup();
    }
  });

  it('ssh -G wird an das echte ssh weitergereicht', () => {
    const t = setupLaunch();
    try {
      const cfg = path.join(t.home, 'cfg');
      fs.writeFileSync(cfg, 'Host web1\n    HostName example.invalid\n');
      assert.match(exec(t, 'ssh', ['-G', '-F', cfg, 'web1']), /^hostname example\.invalid$/m);
    } finally {
      t.cleanup();
    }
  });

  it('ssh -G hängt nicht, wenn das Fake-Verzeichnis mit Schrägstrich oder als Symlink im PATH steht', () => {
    const t = setupLaunch();
    try {
      const cfg = path.join(t.home, 'cfg');
      fs.writeFileSync(cfg, 'Host web1\n    HostName example.invalid\n');
      const link = path.join(t.home, 'binlink');
      fs.symlinkSync(t.bin, link);
      for (const dir of [`${t.bin}/`, link]) {
        const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
        const out = execFileSync('ssh', ['-G', '-F', cfg, 'web1'], { env, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
        assert.match(out, /^hostname example\.invalid$/m);
      }
      const only = { ...process.env, SSM_FAKE_SSH_ACTIVE: '1', PATH: `${t.bin}/:${process.env.PATH}` };
      assert.throws(
        () => execFileSync(path.join(t.bin, 'ssh'), ['-G', 'web1'], { env: only, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] }),
        (err) => err.status === 126 && /Rekursion/.test(err.stderr)
      );
    } finally {
      t.cleanup();
    }
  });

  it('ssh führt den Befehl hinter dem Ziel lokal aus', () => {
    const t = setupLaunch();
    try {
      const out = exec(t, 'ssh', ['-o', 'X', '--', 'web1', "printf '%s\\0' a"]);
      assert.equal(out, 'a\0');
      assert.equal(exec(t, 'ssh', ['--', 'web1', "sh -c 'printf %s\\\\0 b'"]), 'b\0');
    } finally {
      t.cleanup();
    }
  });

  it('ssh scheitert für fehler und schluessel mit Exit 255', () => {
    const t = setupLaunch();
    try {
      const fail = (alias) => {
        try {
          exec(t, 'ssh', ['--', alias, 'true']);
        } catch (err) {
          return err;
        }
        return null;
      };
      const a = fail('fehler');
      assert.equal(a.status, 255);
      assert.match(a.stderr, /ssh: connect to host fehler port 22: Connection refused/);
      const b = fail('schluessel');
      assert.equal(b.status, 255);
      assert.match(b.stderr, /REMOTE HOST IDENTIFICATION HAS CHANGED/);
    } finally {
      t.cleanup();
    }
  });
});

describe('Fake-gio', () => {
  function setupGio() {
    const { home, cleanup } = makeTempHome();
    const bin = path.join(home, 'bin');
    const gvfsDir = path.join(home, 'gvfs');
    fs.mkdirSync(gvfsDir, { recursive: true });
    createFakeBinaries(bin, {
      procFile: path.join(home, 'proc-mounts'),
      busyFile: path.join(home, 'busy'),
      gvfsDir
    });
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    const gio = (args, input = '') => {
      try {
        const stdout = execFileSync('gio', args, { env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
        return { code: 0, stdout, stderr: '' };
      } catch (err) {
        return { code: err.status, stdout: err.stdout, stderr: err.stderr };
      }
    };
    const dir = path.join(gvfsDir, 'smb-share:server=nas.test,share=meine%20fotos');
    return { home, bin, gvfsDir, dir, gio, cleanup };
  }

  it('legt gio nur mit gvfsDir an', () => {
    const t = setup();
    try {
      assert.equal(fs.existsSync(path.join(t.bin, 'gio')), false);
    } finally {
      t.cleanup();
    }
  });

  it('Einhängen, doppeltes Einhängen, Aushängen und gespeicherte Zugangsdaten', () => {
    const t = setupGio();
    try {
      const url = 'smb://admin@nas.test/Meine%20Fotos';
      const ok = t.gio(['mount', url], '\ngeheim\n');
      assert.equal(ok.code, 0);
      assert.match(ok.stdout, /Password:/);
      assert.equal(fs.statSync(t.dir).isDirectory(), true);
      const again = t.gio(['mount', url]);
      assert.equal(again.code, 2);
      assert.match(again.stderr, /bereits eingehängt/);
      assert.equal(t.gio(['mount', '-u', url]).code, 0);
      assert.equal(fs.existsSync(t.dir), false);
      const gone = t.gio(['mount', '-u', url]);
      assert.equal(gone.code, 2);
      assert.match(gone.stderr, /nicht eingehängt/);
      assert.equal(t.gio(['mount', url]).code, 0);
      assert.equal(fs.statSync(t.dir).isDirectory(), true);
    } finally {
      t.cleanup();
    }
  });

  it('Aushängen über den gvfs-Pfad; Pfade außerhalb von gvfsDir und Pfad-Ausbrüche werden abgewiesen', () => {
    const t = setupGio();
    try {
      assert.equal(t.gio(['mount', 'smb://admin@nas.test/Meine%20Fotos'], '\ngeheim\n').code, 0);
      const outside = t.gio(['mount', '-u', path.join(t.gvfsDir, '..', 'x')]);
      assert.equal(outside.code, 1);
      assert.match(outside.stderr, /ungültiger Ort/);
      assert.equal(fs.existsSync(t.dir), true);
      assert.equal(t.gio(['mount', '-u', t.dir]).code, 0);
      assert.equal(fs.existsSync(t.dir), false);
    } finally {
      t.cleanup();
    }
  });

  it('Freigabe mit / oder .. wird abgewiesen', () => {
    const t = setupGio();
    try {
      for (const url of ['smb://nas.test/..', 'smb://nas.test/a/b', 'smb://nas.test/../x']) {
        const res = t.gio(['mount', url], '\ngeheim\n');
        assert.equal(res.code, 1, url);
        assert.match(res.stderr, /ungültiger Ort/);
      }
      assert.deepEqual(fs.readdirSync(t.gvfsDir), []);
    } finally {
      t.cleanup();
    }
  });

  it('falsches Passwort ohne Marker: Exit 2, Prompts, kein Ordner', () => {
    const t = setupGio();
    try {
      const res = t.gio(['mount', 'smb://nas.test/Meine%20Fotos'], 'admin\n\nfalsch\n');
      assert.equal(res.code, 2);
      assert.match(res.stdout, /Anmeldung erforderlich/);
      assert.match(res.stdout, /User \[/);
      assert.match(res.stdout, /Domain \[/);
      assert.match(res.stdout, /Password:/);
      assert.equal(fs.existsSync(t.dir), false);
      const withUser = t.gio(['mount', 'smb://admin@nas.test/Meine%20Fotos'], '\nfalsch\n');
      assert.equal(withUser.code, 2);
      assert.doesNotMatch(withUser.stdout, /User \[/);
      assert.match(withUser.stdout, /Password:/);
    } finally {
      t.cleanup();
    }
  });

  it('gio list ohne Marker fragt nie und scheitert mit Exit 2', () => {
    const t = setupGio();
    try {
      const res = t.gio(['list', 'smb://nas.test']);
      assert.equal(res.code, 2);
      assert.match(res.stderr, /nicht eingehängt/);
      assert.doesNotMatch(res.stdout + res.stderr, /Password:|Domain \[/);
    } finally {
      t.cleanup();
    }
  });

  it('Server-Mount mit geheim speichert Zugangsdaten ohne Ordner, danach geht gio list', () => {
    const t = setupGio();
    try {
      const bad = t.gio(['mount', 'smb://nas.test'], 'x\n\nfalsch\n');
      assert.equal(bad.code, 2);
      assert.match(bad.stdout, /Domain \[/);
      assert.match(bad.stdout, /Password:/);
      const good = t.gio(['mount', 'smb://nas.test'], 'admin\n\ngeheim\n');
      assert.equal(good.code, 0);
      assert.match(good.stdout, /Password:/);
      assert.equal(fs.existsSync(path.join(t.gvfsDir, '..', 'smb-saved')), true);
      assert.deepEqual(fs.readdirSync(t.gvfsDir), []);
      const list = t.gio(['list', 'smb://nas.test']);
      assert.equal(list.code, 0);
      assert.deepEqual(list.stdout.split('\n').filter(Boolean), ['Filme', 'Meine Fotos', 'Musik', 'admin$']);
    } finally {
      t.cleanup();
    }
  });
});
