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
  const keyringDir = path.join(home, 'keyring');
  const mountRoot = path.join(home, 'cifs-mnt');
  fs.writeFileSync(procFile, '', 'utf8');
  fs.mkdirSync(keyringDir, { recursive: true });
  fs.mkdirSync(mountRoot, { recursive: true });
  createFakeBinaries(bin, { procFile, busyFile, keyringDir, mountRoot });
  const env = { PATH: `${bin}:${process.env.PATH}` };
  const read = () => fs.readFileSync(procFile, 'utf8');
  return { home, bin, procFile, busyFile, keyringDir, mountRoot, env, read, cleanup };
}

describe('createFakeBinaries', () => {
  it('legt ausführbare Skripte an', () => {
    const t = setup();
    try {
      for (const name of ['sshfs', 'fusermount3', 'sudo', 'ssm-cifs', 'smbclient', 'secret-tool']) {
        assert.equal(fs.statSync(path.join(t.bin, name)).mode & 0o777, 0o755);
      }
    } finally {
      t.cleanup();
    }
  });

  it('legt sudo, ssm-cifs, smbclient und secret-tool an, kein gio', () => {
    const t = setup();
    try {
      for (const name of ['sudo', 'ssm-cifs', 'smbclient', 'secret-tool']) {
        assert.equal(
          fs.statSync(path.join(t.bin, name)).mode & 0o777,
          0o755,
          `${name} fehlt oder ist nicht ausführbar`
        );
      }
      assert.equal(fs.existsSync(path.join(t.bin, 'gio')), false, 'gio sollte nicht angelegt werden');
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

  it('sshfs passwort verlangt password_stdin und geheim', async () => {
    const t = setup();
    try {
      // Ohne password_stdin → Permission denied
      const noPwOpt = await run(
        'sshfs',
        ['passwort:/', '/m/passwort', '-o', 'reconnect'],
        { env: t.env }
      );
      assert.equal(noPwOpt.code, 1);
      assert.match(noPwOpt.stderr, /Permission denied \(publickey,password\)\./);
      assert.equal(t.read(), '');

      // Mit password_stdin aber falsches Passwort → Permission denied
      const wrongPw = await run(
        'sshfs',
        ['passwort:/', '/m/passwort', '-o', 'password_stdin,reconnect'],
        { env: t.env, input: 'falsch\n' }
      );
      assert.equal(wrongPw.code, 1);
      assert.match(wrongPw.stderr, /Permission denied \(publickey,password\)\./);
      assert.equal(t.read(), '');

      // Mit password_stdin und richtigem Passwort → Erfolg
      const ok = await run(
        'sshfs',
        ['passwort:/', '/m/passwort', '-o', 'password_stdin,reconnect'],
        { env: t.env, input: 'geheim\n' }
      );
      assert.equal(ok.code, 0);
      assert.match(t.read(), /passwort:\/\s+\/m\/passwort fuse\.sshfs/);
    } finally {
      t.cleanup();
    }
  });
});

describe('Fake-Starter und Fake-ssh', () => {
  function setupLaunch() {
    const t = setup();
    const launchLog = path.join(t.home, 'launch.log');
    createFakeBinaries(t.bin, {
      procFile: t.procFile,
      busyFile: t.busyFile,
      launchLog,
      keyringDir: t.keyringDir,
      mountRoot: t.mountRoot
    });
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

  it('systemctl und notify-send protokollieren wie wezterm', () => {
    const t = setupLaunch();
    try {
      exec(t, 'systemctl', ['--user', 'enable', 'hostbuddy-automount.service']);
      exec(t, 'notify-send', ['Titel mit Leerzeichen', 'Text']);
      assert.equal(
        fs.readFileSync(t.launchLog, 'utf8'),
        'CALL systemctl\nARG --user\nARG enable\nARG hostbuddy-automount.service\nCALL notify-send\nARG Titel mit Leerzeichen\nARG Text\n'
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

describe('Fake-ssm-cifs', () => {
  it('ssm-cifs mount schreibt die cifs-Zeile mit \\040, umount entfernt Zeile und Ordner', async () => {
    const t = setup();
    try {
      const env = { ...process.env, PATH: `${t.bin}:${process.env.PATH}` };

      // Einhängen: Meine Fotos (enthält Leerzeichen) mit Passwort
      const mount = await run(
        'ssm-cifs',
        ['mount', 'nas.test', 'Meine Fotos'],
        { env, input: 'admin\nWORKGROUP\ngeheim\n' }
      );
      assert.equal(mount.code, 0, `ssm-cifs mount exit ${mount.code}: ${mount.stderr}`);

      const mp = path.join(t.mountRoot, 'nas.test', 'Meine Fotos');
      assert.equal(fs.existsSync(path.join(mp, 'beispiel.txt')), true, 'beispiel.txt fehlt');

      const encSrc = '//nas.test/Meine\\040Fotos';
      const encMp = path.join(t.mountRoot, 'nas.test', 'Meine\\040Fotos');
      const procLine = t.read();
      assert.match(procLine, new RegExp(escapeRe(encSrc)), 'Quelle nicht \\040-kodiert');
      assert.match(procLine, new RegExp(escapeRe(encMp)), 'Mountpunkt nicht \\040-kodiert');
      assert.match(procLine, /cifs rw 0 0/);

      // Zweiter Mount (ohne Leerzeichen)
      await run('ssm-cifs', ['mount', 'nas.test', 'Filme'], { env, input: 'admin\nWORKGROUP\ngeheim\n' });
      assert.equal(t.read().trim().split('\n').length, 2, 'Zwei Einträge erwartet');

      // Aushängen des ersten
      const umount = await run('ssm-cifs', ['umount', 'nas.test', 'Meine Fotos'], { env });
      assert.equal(umount.code, 0, `ssm-cifs umount exit ${umount.code}: ${umount.stderr}`);
      assert.equal(fs.existsSync(mp), false, 'Ordner nach umount noch vorhanden');
      const after = t.read();
      assert.doesNotMatch(after, new RegExp(escapeRe(encMp)), 'Zeile noch im procFile');
      assert.match(after, /Filme/, 'Filme-Eintrag fehlt nach umount');
    } finally {
      t.cleanup();
    }
  });

  it('ssm-cifs busy nur ohne --lazy', async () => {
    const t = setup();
    try {
      const env = { ...process.env, PATH: `${t.bin}:${process.env.PATH}` };
      await run('ssm-cifs', ['mount', 'nas.test', 'Filme'], { env, input: 'admin\n\ngeheim\n' });
      fs.writeFileSync(t.busyFile, '', 'utf8');

      // Ohne --lazy → busy
      const busy = await run('ssm-cifs', ['umount', 'nas.test', 'Filme'], { env });
      assert.equal(busy.code, 32);
      assert.match(busy.stderr, /target is busy/);

      // Mit --lazy → Erfolg trotz busyFile
      const lazy = await run('ssm-cifs', ['umount', 'nas.test', 'Filme', '--lazy'], { env });
      assert.equal(lazy.code, 0, `lazy umount exit ${lazy.code}: ${lazy.stderr}`);
    } finally {
      t.cleanup();
    }
  });

  it('ssm-cifs: falsches Passwort → exit 32 / mount error(13)', async () => {
    const t = setup();
    try {
      const env = { ...process.env, PATH: `${t.bin}:${process.env.PATH}` };
      const res = await run('ssm-cifs', ['mount', 'nas.test', 'Filme'], {
        env,
        input: 'admin\n\nfalsch\n'
      });
      assert.equal(res.code, 32);
      assert.match(res.stderr, /mount error\(13\)/);
    } finally {
      t.cleanup();
    }
  });

  it('ssm-cifs: Host weg.test → exit 32 / mount error(113)', async () => {
    const t = setup();
    try {
      const env = { ...process.env, PATH: `${t.bin}:${process.env.PATH}` };
      const res = await run('ssm-cifs', ['mount', 'weg.test', 'Filme'], {
        env,
        input: 'admin\n\ngeheim\n'
      });
      assert.equal(res.code, 32);
      assert.match(res.stderr, /mount error\(113\)/);
    } finally {
      t.cleanup();
    }
  });

  it('ssm-cifs mount: zu wenige stdin-Zeilen → exit 2, kein procFile-Eintrag, kein Ordner', async () => {
    const t = setup();
    try {
      const env = { ...process.env, PATH: `${t.bin}:${process.env.PATH}` };
      // Nur zwei Zeilen (Benutzer + Domain, Passwort fehlt)
      const two = await run('ssm-cifs', ['mount', 'nas.test', 'Filme'], {
        env,
        input: 'admin\nWORKGROUP\n'
      });
      assert.equal(two.code, 2, `Zwei Zeilen: exit ${two.code} erwartet 2`);
      assert.equal(t.read(), '', 'procFile sollte leer bleiben');
      assert.equal(
        fs.existsSync(path.join(t.mountRoot, 'nas.test', 'Filme')),
        false,
        'Verzeichnis sollte nicht angelegt werden'
      );
    } finally {
      t.cleanup();
    }
  });

  it('ssm-cifs mount: vier stdin-Zeilen → exit 2', async () => {
    const t = setup();
    try {
      const env = { ...process.env, PATH: `${t.bin}:${process.env.PATH}` };
      const four = await run('ssm-cifs', ['mount', 'nas.test', 'Filme'], {
        env,
        input: 'admin\nWORKGROUP\ngeheim\nextra\n'
      });
      assert.equal(four.code, 2, `Vier Zeilen: exit ${four.code} erwartet 2`);
      assert.equal(t.read(), '', 'procFile sollte leer bleiben');
    } finally {
      t.cleanup();
    }
  });

  it('ssm-cifs mount: fehlende Freigabe (nur host) → exit 2', async () => {
    const t = setup();
    try {
      const env = { ...process.env, PATH: `${t.bin}:${process.env.PATH}` };
      const res = await run('ssm-cifs', ['mount', 'nas.test'], {
        env,
        input: 'admin\nWORKGROUP\ngeheim\n'
      });
      assert.equal(res.code, 2, `Fehlende Freigabe: exit ${res.code} erwartet 2`);
    } finally {
      t.cleanup();
    }
  });

  it('ssm-cifs umount: unbekannte Option → exit 2', async () => {
    const t = setup();
    try {
      const env = { ...process.env, PATH: `${t.bin}:${process.env.PATH}` };
      // Erst einhängen, dann mit falscher Option aushängen
      await run('ssm-cifs', ['mount', 'nas.test', 'Filme'], { env, input: 'admin\n\ngeheim\n' });
      const res = await run('ssm-cifs', ['umount', 'nas.test', 'Filme', '--sonst'], { env });
      assert.equal(res.code, 2, `Unbekannte Option: exit ${res.code} erwartet 2`);
    } finally {
      t.cleanup();
    }
  });

  it('ssm-cifs: Musik auf nas.test auch als Gast (leeres Passwort)', async () => {
    const t = setup();
    try {
      const env = { ...process.env, PATH: `${t.bin}:${process.env.PATH}` };
      const res = await run('ssm-cifs', ['mount', 'nas.test', 'Musik'], {
        env,
        input: 'guest\n\n\n'
      });
      assert.equal(res.code, 0, `Gast-Mount von Musik exit ${res.code}: ${res.stderr}`);
      assert.equal(
        fs.existsSync(path.join(t.mountRoot, 'nas.test', 'Musik', 'beispiel.txt')),
        true
      );
    } finally {
      t.cleanup();
    }
  });
});

describe('Fake-smbclient', () => {
  it('fragt das Passwort über stdin ab und verlangt geheim für nas.test, erlaubt Gast nur für gast.test', async () => {
    const t = setup();
    try {
      const env = { ...process.env, PATH: `${t.bin}:${process.env.PATH}` };

      // nas.test: Prompt erscheint, richtiges Passwort → Freigabeliste
      const ok = await run('smbclient', ['-L', 'nas.test', '-g', '-U', 'admin'], {
        env,
        input: 'geheim\n'
      });
      assert.equal(ok.code, 0, `nas.test exit ${ok.code}: ${ok.stderr}`);
      assert.match(ok.stdout, /Password for \[WORKGROUP\\admin\]:/);
      assert.match(ok.stdout, /Disk\|Filme\|/);
      assert.match(ok.stdout, /Disk\|Meine Fotos\|/);
      assert.match(ok.stdout, /Disk\|Musik\|/);
      assert.match(ok.stdout, /IPC\|IPC\$\|/);

      // nas.test: falsches Passwort → Fehler
      const badPw = await run('smbclient', ['-L', 'nas.test', '-g', '-U', 'admin'], {
        env,
        input: 'falsch\n'
      });
      assert.equal(badPw.code, 1);
      assert.match(badPw.stdout, /NT_STATUS_LOGON_FAILURE/);

      // gast.test: -U guest -N → kein Prompt, Erfolg
      const guest = await run('smbclient', ['-L', 'gast.test', '-g', '-U', 'guest', '-N'], { env });
      assert.equal(guest.code, 0, `gast.test exit ${guest.code}: ${guest.stderr}`);
      assert.doesNotMatch(guest.stdout, /Password for/);
      assert.match(guest.stdout, /Disk\|Filme\|/);

      // gast.test ohne -N und ohne richtiges Passwort → Fehler
      const guestBad = await run('smbclient', ['-L', 'gast.test', '-g', '-U', 'admin'], {
        env,
        input: 'falsch\n'
      });
      assert.equal(guestBad.code, 1);
    } finally {
      t.cleanup();
    }
  });
});

describe('Fake-secret-tool', () => {
  it('store/lookup/clear arbeiten auf keyringDir ohne Zeilenumbruch', async () => {
    const t = setup();
    try {
      const env = { ...process.env, PATH: `${t.bin}:${process.env.PATH}` };
      const attrs = ['application', 'hostbuddy', 'kind', 'smb', 'host', 'nas.test'];

      // lookup vor store → exit 1
      const miss = await run('secret-tool', ['lookup', ...attrs], { env });
      assert.equal(miss.code, 1);
      assert.equal(miss.stdout, '');

      // store: Passwort ohne Zeilenumbruch auf stdin
      const store = await run('secret-tool', ['store', '--label=test', ...attrs], {
        env,
        input: 'geheim'
      });
      assert.equal(store.code, 0, `store exit ${store.code}: ${store.stderr}`);
      const file = path.join(t.keyringDir, 'smb-nas.test');
      assert.equal(fs.readFileSync(file, 'utf8'), 'geheim');

      // lookup → Passwort ohne Zeilenumbruch
      const look = await run('secret-tool', ['lookup', ...attrs], { env });
      assert.equal(look.code, 0);
      assert.equal(look.stdout, 'geheim');

      // clear → Datei weg, lookup wieder exit 1
      const clear = await run('secret-tool', ['clear', ...attrs], { env });
      assert.equal(clear.code, 0);
      assert.equal(fs.existsSync(file), false);

      const miss2 = await run('secret-tool', ['lookup', ...attrs], { env });
      assert.equal(miss2.code, 1);
    } finally {
      t.cleanup();
    }
  });
});

// Hilfsfunktion: Sonderzeichen für RegExp escapen
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

describe('Fake-ssm-automount (#15)', () => {
  function setupAutomount() {
    const t = setup();
    const automountRoot = path.join(t.home, 'automount');
    const automountUser = 'tester';
    fs.mkdirSync(automountRoot, { recursive: true });
    createFakeBinaries(t.bin, { procFile: t.procFile, busyFile: t.busyFile, keyringDir: t.keyringDir, mountRoot: t.mountRoot, automountRoot, automountUser });
    const tree = path.join(automountRoot, automountUser, 'docker1');
    const helper = (...args) => run('ssm-automount', args, { env: t.env });
    const trigger = () => run('ssm-automount-trigger', [tree], { env: t.env });
    return { ...t, tree, helper, trigger };
  }

  it('legt die Skripte nur mit automountRoot an', () => {
    const t = setup();
    try {
      assert.equal(fs.existsSync(path.join(t.bin, 'ssm-automount')), false);
    } finally {
      t.cleanup();
    }
    const a = setupAutomount();
    try {
      for (const name of ['ssm-automount', 'ssm-automount-trigger']) assert.equal(fs.statSync(path.join(a.bin, name)).mode & 0o777, 0o755);
    } finally {
      a.cleanup();
    }
  });

  it('--version und --probe gelingen', async () => {
    const t = setupAutomount();
    try {
      assert.equal((await t.helper('--version')).stdout.trim(), 'ssm-automount 1');
      assert.equal((await t.helper('--probe')).code, 0);
    } finally {
      t.cleanup();
    }
  });

  it('arm trägt autofs ein und legt den Baumordner an', async () => {
    const t = setupAutomount();
    try {
      assert.equal((await t.helper('arm', 'docker1', 'docker1', '/srv', '-', '600', '-')).code, 0);
      assert.equal(t.read(), `systemd-1 ${t.tree} autofs rw 0 0\n`);
      assert.equal(fs.statSync(t.tree).isDirectory(), true);
      assert.equal((await t.helper('arm', 'docker1')).code, 2);
    } finally {
      t.cleanup();
    }
  });

  it('Trigger hängt fuse.sshfs neben autofs ein, einmalig', async () => {
    const t = setupAutomount();
    try {
      await t.helper('arm', 'docker1', 'docker1', '/srv', '-', '600', '-');
      assert.equal((await t.trigger()).code, 0);
      assert.equal(t.read(), `systemd-1 ${t.tree} autofs rw 0 0\ndocker1:/srv/ ${t.tree} fuse.sshfs rw,nosuid,nodev,relatime,user_id=0,group_id=0,allow_other 0 0\n`);
      assert.equal(fs.existsSync(path.join(t.tree, 'beispiel.txt')), true);
      await t.trigger();
      assert.equal(t.read().split('\n').filter(Boolean).length, 2);
    } finally {
      t.cleanup();
    }
  });

  it('Trigger: Pfad / ergibt Quelle alias:/, ohne autofs passiert nichts, Alias fehler bleibt aus', async () => {
    const t = setupAutomount();
    try {
      assert.equal((await t.trigger()).code, 0);
      assert.equal(t.read(), '');
      await t.helper('arm', 'docker1', 'docker1', '/', '-', '600', '-');
      await t.trigger();
      assert.match(t.read(), /^docker1:\/ /m);
      await t.helper('disarm', 'docker1');
      await t.helper('arm', 'docker1', 'fehler', '/', '-', '600', '-');
      assert.notEqual((await t.trigger()).code, 0);
      assert.equal(t.read(), `systemd-1 ${t.tree} autofs rw 0 0\n`);
    } finally {
      t.cleanup();
    }
  });

  it('unmount entfernt nur fuse.sshfs; belegt → Exit 5, --lazy trotzdem', async () => {
    const t = setupAutomount();
    try {
      await t.helper('arm', 'docker1', 'docker1', '/', '-', '600', '-');
      await t.trigger();
      fs.writeFileSync(t.busyFile, '');
      assert.equal((await t.helper('unmount', 'docker1')).code, 5);
      assert.match(t.read(), /fuse\.sshfs/);
      assert.equal((await t.helper('unmount', 'docker1', '--lazy')).code, 0);
      assert.equal(t.read(), `systemd-1 ${t.tree} autofs rw 0 0\n`);
    } finally {
      t.cleanup();
    }
  });

  it('disarm entfernt beide Zeilen und den Baumordner', async () => {
    const t = setupAutomount();
    try {
      await t.helper('arm', 'docker1', 'docker1', '/', '-', '600', '-');
      await t.trigger();
      assert.equal((await t.helper('disarm', 'docker1')).code, 0);
      assert.equal(t.read(), '');
      assert.equal(fs.existsSync(t.tree), false);
    } finally {
      t.cleanup();
    }
  });
});
