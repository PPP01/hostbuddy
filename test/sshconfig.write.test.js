import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { run as realRun } from '../server/run.js';
import { validateNewHost, appendHost } from '../server/sshconfig.js';

function fakeSshG(host) {
  return async () => {
    const lines = [
      `hostname ${host.hostName.toLowerCase()}`,
      `user ${host.user ?? os.userInfo().username}`,
      `port ${host.port ?? 22}`
    ];
    if (host.identityFile) {
      lines.push('identitiesonly yes');
      lines.push(`identityfile /tmp/.ssh/${host.identityFile}`);
    }
    return { code: 0, signal: null, stdout: lines.join('\n') + '\n', stderr: '', timedOut: false };
  };
}

describe('validateNewHost', () => {
  it('lehnt ungültige Eingaben ab und akzeptiert gültige', () => {
    const existing = ['docker1'];
    assert.equal(validateNewHost({ alias: '-x', hostName: '1.2.3.4' }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'a b', hostName: '1.2.3.4' }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'a\nHost evil', hostName: '1.2.3.4' }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'docker1', hostName: '1.2.3.4' }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'Docker1', hostName: '1.2.3.4' }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'ok1', hostName: '1.2.3.4 5' }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'ok1', hostName: '1.2.3.4\n' }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'ok1', hostName: '-x' }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'ok1', hostName: 'a"b' }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'ok1', hostName: '1.2.3.4', port: 0 }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'ok1', hostName: '1.2.3.4', port: 70000 }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'ok1', hostName: '1.2.3.4', identityFile: 'a/b' }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'ok1', hostName: '1.2.3.4', identityFile: '..' }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'ok1', hostName: '1.2.3.4', identityFile: 'k\n' }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'ok1', hostName: '1.2.3.4', user: 'u\n' }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'ok1', hostName: '1.2.3.4', user: '-oX' }, existing).ok, false);
    assert.equal(validateNewHost({ alias: 'ok1', hostName: '1.2.3.4', user: 'a#b' }, existing).ok, false);

    const valid = validateNewHost(
      { alias: 'docker3', hostName: '192.168.60.241', user: 'patric', port: 22, identityFile: 'ppp_id_ed' },
      existing
    );
    assert.equal(valid.ok, true);
    assert.equal(validateNewHost({ alias: 'srv1', hostName: 'MyServer.Local' }, existing).ok, true);
    assert.equal(validateNewHost({ alias: 'srv2', hostName: 'fe80::1' }, existing).ok, true);
  });
});

describe('appendHost', () => {
  it('hängt einen Host-Block exakt formatiert an und legt Sicherung an', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const sshDir = path.join(home, '.ssh');
      fs.mkdirSync(sshDir, { mode: 0o700 });
      const cfg = path.join(sshDir, 'config');
      fs.writeFileSync(cfg, 'Host old\n    HostName 10.0.0.1\n', { mode: 0o600 });

      const host = { alias: 'docker3', hostName: '192.168.60.241', user: 'patric', port: 22, identityFile: 'ppp_id_ed' };
      const { backupPath } = await appendHost(cfg, host, {
        home,
        run: fakeSshG(host),
        now: () => new Date('2026-11-14T12:00:00.123Z')
      });

      assert.ok(backupPath && fs.existsSync(backupPath));
      const d = new Date('2026-11-14T12:00:00.123Z');
      const pad = (n) => String(n).padStart(2, '0');
      const expected = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
      assert.equal(path.basename(backupPath), `config.bak-${expected}`);
      assert.equal(fs.readFileSync(backupPath, 'utf8'), 'Host old\n    HostName 10.0.0.1\n');
      const content = fs.readFileSync(cfg, 'utf8');
      assert.ok(content.endsWith(
        'Host docker3\n' +
        '    HostName 192.168.60.241\n' +
        '    User patric\n' +
        '    Port 22\n' +
        '    IdentityFile ~/.ssh/ppp_id_ed\n' +
        '    IdentitiesOnly yes\n'
      ));
      assert.equal(fs.statSync(cfg).mode & 0o777, 0o600);
    } finally {
      cleanup();
    }
  });

  it('erhält die Dateirechte der Konfiguration auch unter umask 077', async () => {
    const { home, cleanup } = makeTempHome();
    const oldUmask = process.umask(0o077);
    try {
      const sshDir = path.join(home, '.ssh');
      fs.mkdirSync(sshDir, { mode: 0o700 });
      const cfg = path.join(sshDir, 'config');
      fs.writeFileSync(cfg, 'Host old\n    HostName 10.0.0.1\n');
      fs.chmodSync(cfg, 0o644);

      const host = { alias: 'perm1', hostName: '10.0.0.7' };
      await appendHost(cfg, host, { home, run: fakeSshG(host) });
      assert.equal(fs.statSync(cfg).mode & 0o777, 0o644);
    } finally {
      process.umask(oldUmask);
      cleanup();
    }
  });

  it('lässt optionale Zeilen weg, wenn sie fehlen', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const cfg = path.join(home, '.ssh/config');
      const host = { alias: 'min1', hostName: '10.0.0.5' };
      const { backupPath } = await appendHost(cfg, host, { home, run: fakeSshG(host) });
      assert.equal(backupPath, null);
      assert.equal(fs.statSync(path.join(home, '.ssh')).mode & 0o777, 0o700);
      assert.equal(fs.statSync(cfg).mode & 0o777, 0o600);
      const content = fs.readFileSync(cfg, 'utf8');
      assert.equal(content, 'Host min1\n    HostName 10.0.0.5\n');
    } finally {
      cleanup();
    }
  });

  it('behält höchstens 5 Sicherungen und vermeidet Kollisionen bei gleichem Zeitstempel', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const sshDir = path.join(home, '.ssh');
      fs.mkdirSync(sshDir, { mode: 0o700 });
      const cfg = path.join(sshDir, 'config');
      fs.writeFileSync(cfg, 'Host base\n    HostName 1.1.1.1\n', { mode: 0o600 });

      for (let i = 1; i <= 7; i++) {
        const h = { alias: `h${i}`, hostName: `10.0.0.${i}` };
        await appendHost(cfg, h, {
          home,
          run: fakeSshG(h),
          now: () => new Date(1700000000000 + i * 1000)
        });
      }
      const baks = fs.readdirSync(sshDir).filter((f) => f.startsWith('config.bak-'));
      assert.equal(baks.length, 5);

      const sameTime = () => new Date('2026-11-14T12:00:00.000Z');
      const h8 = { alias: 'h8', hostName: '10.0.0.8' };
      const h9 = { alias: 'h9', hostName: '10.0.0.9' };
      const r1 = await appendHost(cfg, h8, { home, run: fakeSshG(h8), now: sameTime });
      const r2 = await appendHost(cfg, h9, { home, run: fakeSshG(h9), now: sameTime });
      assert.notEqual(r1.backupPath, r2.backupPath);
      assert.ok(r2.backupPath.endsWith('-1'));
    } finally {
      cleanup();
    }
  });

  it('wirft CONFIG_INVALID bei ssh -G Fehler und lässt Datei unverändert', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const sshDir = path.join(home, '.ssh');
      fs.mkdirSync(sshDir, { mode: 0o700 });
      const cfg = path.join(sshDir, 'config');
      fs.writeFileSync(cfg, 'Host old\n    HostName 1.1.1.1\n', { mode: 0o600 });

      await assert.rejects(
        () => appendHost(cfg, { alias: 'bad', hostName: '1.2.3.4' }, {
          home,
          run: async () => ({ code: 255, signal: null, stdout: '', stderr: 'bad config', timedOut: false })
        }),
        (err) => err.code === 'CONFIG_INVALID'
      );
      assert.equal(fs.readFileSync(cfg, 'utf8'), 'Host old\n    HostName 1.1.1.1\n');
    } finally {
      cleanup();
    }
  });

  it('wirft CONFIG_OVERRIDDEN bei abweichenden ssh -G Werten ohne Reste', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const sshDir = path.join(home, '.ssh');
      fs.mkdirSync(sshDir, { mode: 0o700 });
      const cfg = path.join(sshDir, 'config');
      fs.writeFileSync(cfg, 'Host old\n    HostName 1.1.1.1\n', { mode: 0o600 });

      await assert.rejects(
        () => appendHost(cfg, { alias: 'ovr', hostName: '1.2.3.4', user: 'patric', port: 22 }, {
          home,
          run: async () => ({
            code: 0,
            signal: null,
            stdout: 'hostname 1.2.3.4\nuser fremd\nport 2200\n',
            stderr: '',
            timedOut: false
          })
        }),
        (err) => err.code === 'CONFIG_OVERRIDDEN'
      );
      assert.equal(fs.readFileSync(cfg, 'utf8'), 'Host old\n    HostName 1.1.1.1\n');
      assert.deepEqual(fs.readdirSync(sshDir), ['config']);
    } finally {
      cleanup();
    }
  });

  it('erkennt Überschreibung auch mit echtem ssh -G', async (t) => {
    const probe = await realRun('ssh', ['-V']);
    if (probe.spawnError === 'ENOENT') {
      t.skip('ssh ist nicht installiert');
      return;
    }
    const { home, cleanup } = makeTempHome();
    try {
      const sshDir = path.join(home, '.ssh');
      fs.mkdirSync(sshDir, { mode: 0o700 });
      const cfg = path.join(sshDir, 'config');
      fs.writeFileSync(cfg, [
        'Host *',
        '    User fremd',
        '    IdentityFile ~/.ssh/global_key',
        ''
      ].join('\n'), { mode: 0o600 });

      await assert.rejects(
        () => appendHost(cfg, { alias: 'ovr1', hostName: '1.2.3.4', user: 'patric' }, { home }),
        (err) => err.code === 'CONFIG_OVERRIDDEN'
      );
      await assert.rejects(
        () => appendHost(cfg, { alias: 'ovr2', hostName: '1.2.3.4' }, { home }),
        (err) => err.code === 'CONFIG_OVERRIDDEN'
      );
      await assert.rejects(
        () => appendHost(cfg, { alias: 'ovr3', hostName: '1.2.3.4', user: 'fremd', identityFile: 'my_key' }, { home }),
        (err) => err.code === 'CONFIG_OVERRIDDEN'
      );

      // Ohne Host *-Überschreibung: MyServer.Local und ohne Port/User akzeptiert
      fs.writeFileSync(cfg, '', { mode: 0o600 });
      await appendHost(cfg, { alias: 'my1', hostName: 'MyServer.Local' }, { home });
      const content = fs.readFileSync(cfg, 'utf8');
      assert.equal(content, 'Host my1\n    HostName MyServer.Local\n');
    } finally {
      cleanup();
    }
  });

  it('serialisiert parallele Aufrufe und erkennt fremde Änderungen (CONFIG_CHANGED)', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const sshDir = path.join(home, '.ssh');
      fs.mkdirSync(sshDir, { mode: 0o700 });
      const cfg = path.join(sshDir, 'config');
      fs.writeFileSync(cfg, 'Host init\n    HostName 1.1.1.1\n', { mode: 0o600 });

      // Zwei parallele Aufrufe mit demselben Alias
      const h1 = { alias: 'same', hostName: '10.0.0.1' };
      const results = await Promise.allSettled([
        appendHost(cfg, h1, { home, run: fakeSshG(h1) }),
        appendHost(cfg, h1, { home, run: fakeSshG(h1) })
      ]);
      assert.equal(results[0].status, 'fulfilled');
      assert.equal(results[1].status, 'rejected');
      assert.equal(results[1].reason.code, 'CONFIG_DUPLICATE');

      // Zwei parallele Aufrufe mit verschiedenen Aliassen
      const h2 = { alias: 'p1', hostName: '10.0.0.2' };
      const h3 = { alias: 'p2', hostName: '10.0.0.3' };
      await Promise.all([
        appendHost(cfg, h2, { home, run: fakeSshG(h2) }),
        appendHost(cfg, h3, { home, run: fakeSshG(h3) })
      ]);
      const text = fs.readFileSync(cfg, 'utf8');
      assert.ok(text.includes('Host p1\n'));
      assert.ok(text.includes('Host p2\n'));

      // Fremde Änderung während ssh -G
      const h4 = { alias: 'race', hostName: '10.0.0.4' };
      await assert.rejects(
        () => appendHost(cfg, h4, {
          home,
          run: async () => {
            fs.appendFileSync(cfg, '# fremd\n');
            return fakeSshG(h4)();
          }
        }),
        (err) => err.code === 'CONFIG_CHANGED'
      );
      assert.ok(fs.readFileSync(cfg, 'utf8').includes('# fremd\n'));
    } finally {
      cleanup();
    }
  });

  it('trennt fehlenden abschließenden Zeilenumbruch mit Leerzeile und erhält Symlinks', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const sshDir = path.join(home, '.ssh');
      fs.mkdirSync(sshDir, { mode: 0o700 });
      const target = path.join(home, 'dotfiles-ssh-config');
      fs.writeFileSync(target, 'Host first\n    HostName 1.1.1.1', { mode: 0o600 });
      const cfg = path.join(sshDir, 'config');
      fs.symlinkSync(target, cfg);

      const host = { alias: 'docker3', hostName: '192.168.60.241' };
      await appendHost(cfg, host, { home, run: fakeSshG(host) });

      assert.equal(fs.lstatSync(cfg).isSymbolicLink(), true);
      const content = fs.readFileSync(target, 'utf8');
      assert.equal(content, 'Host first\n    HostName 1.1.1.1\n\nHost docker3\n    HostName 192.168.60.241\n');
    } finally {
      cleanup();
    }
  });
});
