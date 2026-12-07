import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { run as realRun } from '../server/run.js';
import { findHost, parseSshConfig } from '../server/sshconfig.js';
import { createHostFile, HOST_FILE_HEADER } from '../server/hostfile.js';

const INCLUDE = 'Include ~/.ssh/hostdock.config\n';
const opt = (key, value) => ({ key, value });

// Fake für `ssh -G -F <temp> <alias>`: liefert die übergebenen Werte, sonst die des Hosts in der
// Temp-Datei; ohne HostName den Alias (wie ssh).
function fakeSshG(values = {}, calls = []) {
  return async (cmd, args) => {
    calls.push({ cmd, args });
    const [, , tempPath, alias] = args;
    const host = findHost(parseSshConfig(tempPath, { home: '/nirgends' }).hosts, alias) ?? {};
    const { hostName, user, port, identityFile } = { ...host, ...values };
    const lines = [
      `hostname ${(hostName ?? alias).toLowerCase()}`,
      `user ${user ?? os.userInfo().username}`,
      `port ${port ?? 22}`
    ];
    if (identityFile) lines.push(`identityfile ~/.ssh/${path.basename(identityFile)}`);
    return { code: 0, signal: null, stdout: lines.join('\n') + '\n', stderr: '', timedOut: false };
  };
}

function setup({ config, managed, run = fakeSshG(), now, groupsOf } = {}) {
  const { home, cleanup } = makeTempHome();
  const sshDir = path.join(home, '.ssh');
  const configPath = path.join(sshDir, 'config');
  const managedPath = path.join(sshDir, 'hostdock.config');
  if (config !== undefined || managed !== undefined) fs.mkdirSync(sshDir, { mode: 0o700 });
  if (config !== undefined) fs.writeFileSync(configPath, config, { mode: 0o600 });
  if (managed !== undefined) fs.writeFileSync(managedPath, managed, { mode: 0o600 });
  const hostFile = createHostFile({ configPath, managedPath, home, run, now, groupsOf });
  return { home, sshDir, configPath, managedPath, hostFile, cleanup };
}

const backupsOf = (dir, base) => fs.readdirSync(dir).filter((f) => f.startsWith(`${base}.bak-`));

describe('createHostFile', () => {
  it('legt bei neuer Installation config mit Include und die eigene Datei mit 0600 an', async () => {
    const t = setup();
    try {
      const { backupPath } = await t.hostFile.upsert({ alias: 'a', options: [opt('HostName', '1.2.3.4')] });
      assert.equal(backupPath, null);
      assert.equal(t.hostFile.managedPath, t.managedPath);
      assert.equal(fs.statSync(t.sshDir).mode & 0o777, 0o700);
      assert.equal(fs.readFileSync(t.configPath, 'utf8'), INCLUDE);
      assert.equal(fs.statSync(t.configPath).mode & 0o777, 0o600);
      assert.equal(fs.statSync(t.managedPath).mode & 0o777, 0o600);
      assert.equal(fs.readFileSync(t.managedPath, 'utf8'), `${HOST_FILE_HEADER}\n\nHost a\n    HostName 1.2.3.4\n`);
      assert.deepEqual(fs.readdirSync(t.sshDir).sort(), ['config', 'hostdock.config']);
    } finally {
      t.cleanup();
    }
  });

  it('stellt einer config ohne Include die Zeile voran, mit Sicherung', async () => {
    const old = 'Host old\n    HostName 10.0.0.1\n';
    const t = setup({ config: old });
    try {
      await t.hostFile.upsert({ alias: 'a', options: [opt('HostName', '1.2.3.4')] });
      assert.equal(fs.readFileSync(t.configPath, 'utf8'), `${INCLUDE}\n${old}`);
      const baks = backupsOf(t.sshDir, 'config');
      assert.equal(baks.length, 1);
      assert.equal(fs.readFileSync(path.join(t.sshDir, baks[0]), 'utf8'), old);
    } finally {
      t.cleanup();
    }
  });

  it('lässt eine config mit passendem Include vor dem ersten Host unverändert', async () => {
    const cfg = '# Kopf\nServerAliveInterval 30\n  Include ~/.ssh/andere ~/.ssh/hostdock.config\n\nHost vorher\n    User x\n';
    const t = setup({ config: cfg });
    try {
      await t.hostFile.upsert({ alias: 'a', options: [opt('HostName', '1.2.3.4')] });
      assert.equal(fs.readFileSync(t.configPath, 'utf8'), cfg);
      assert.deepEqual(backupsOf(t.sshDir, 'config'), []);
    } finally {
      t.cleanup();
    }
  });

  // R8: Nur ein Include auf oberster Ebene vor dem ersten Host/Match lädt ssh für alle Hosts.
  for (const [name, cfg] of [
    ['nach Host *', 'Host *\n    User fremd\n\nInclude ~/.ssh/hostdock.config\n'],
    ['eingerückt in Host foo', 'Host foo\n    HostName 1.1.1.1\n    Include ~/.ssh/hostdock.config\n'],
    ['nach Match', 'Match user root\nInclude ~/.ssh/hostdock.config\n']
  ]) {
    it(`ergänzt das Include oben, wenn es nur ${name} steht`, async () => {
      const t = setup({ config: cfg });
      try {
        await t.hostFile.upsert({ alias: 'a', options: [] });
        assert.equal(fs.readFileSync(t.configPath, 'utf8'), `${INCLUDE}\n${cfg}`);
        const baks = backupsOf(t.sshDir, 'config');
        assert.equal(baks.length, 1);
        assert.equal(fs.readFileSync(path.join(t.sshDir, baks[0]), 'utf8'), cfg);
      } finally {
        t.cleanup();
      }
    });
  }

  it('erkennt das Include auch als absoluten Pfad', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const sshDir = path.join(home, '.ssh');
      fs.mkdirSync(sshDir, { mode: 0o700 });
      const configPath = path.join(sshDir, 'config');
      const managedPath = path.join(sshDir, 'hostdock.config');
      const cfg = `Include ${managedPath}\n`;
      fs.writeFileSync(configPath, cfg, { mode: 0o600 });
      const hostFile = createHostFile({ configPath, managedPath, home, run: fakeSshG() });
      await hostFile.upsert({ alias: 'a', options: [] });
      assert.equal(fs.readFileSync(configPath, 'utf8'), cfg);
    } finally {
      cleanup();
    }
  });

  it('hängt an, legt eine Sicherung der eigenen Datei an und prüft mit ssh -G', async () => {
    const managed = `${HOST_FILE_HEADER}\n\nHost x\n    HostName 1.1.1.1\n`;
    const calls = [];
    const t = setup({
      config: INCLUDE,
      managed,
      run: fakeSshG({ hostName: '192.168.60.241', user: 'patric', port: 2222, identityFile: 'ppp_id_ed' }, calls),
      now: () => new Date('2026-11-14T12:00:00.123Z')
    });
    try {
      const options = [
        opt('HostName', '192.168.60.241'), opt('User', 'patric'), opt('Port', '2222'),
        opt('IdentityFile', '~/.ssh/ppp_id_ed'), opt('IdentitiesOnly', 'yes')
      ];
      const { backupPath } = await t.hostFile.upsert({ alias: 'docker3', options });

      const d = new Date('2026-11-14T12:00:00.123Z');
      const pad = (n) => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
      assert.equal(path.basename(backupPath), `hostdock.config.bak-${stamp}`);
      assert.equal(fs.readFileSync(backupPath, 'utf8'), managed);
      assert.equal(fs.readFileSync(t.managedPath, 'utf8'),
        managed +
        '\nHost docker3\n' +
        '    HostName 192.168.60.241\n' +
        '    User patric\n' +
        '    Port 2222\n' +
        '    IdentityFile ~/.ssh/ppp_id_ed\n' +
        '    IdentitiesOnly yes\n');

      assert.equal(calls.length, 1);
      const [, , tempPath, alias] = calls[0].args;
      assert.deepEqual([calls[0].cmd, ...calls[0].args.slice(0, 2), alias], ['ssh', '-G', '-F', 'docker3']);
      assert.equal(path.dirname(tempPath), t.sshDir);
      assert.equal(fs.existsSync(tempPath), false);
    } finally {
      t.cleanup();
    }
  });

  it('ersetzt einen Host an seiner Stelle', async () => {
    const managed = `${HOST_FILE_HEADER}\n\nHost a\n    HostName 1.1.1.1\n\nHost z\n    HostName 9.9.9.9\n`;
    const t = setup({ config: INCLUDE, managed });
    try {
      await t.hostFile.upsert({ previousAlias: 'A', alias: 'b', options: [opt('HostName', '2.2.2.2')] });
      assert.equal(fs.readFileSync(t.managedPath, 'utf8'),
        `${HOST_FILE_HEADER}\n\nHost b\n    HostName 2.2.2.2\n\nHost z\n    HostName 9.9.9.9\n`);
    } finally {
      t.cleanup();
    }
  });

  it('übernimmt beim Umbenennen ohne group die bisherige Gruppe', async () => {
    const managed = `${HOST_FILE_HEADER}\n\n# ── Docker ──\n\nHost a\n    HostName 1.1.1.1\n`;
    const t = setup({ config: INCLUDE, managed, groupsOf: () => ({ groups: ['Docker'], hostGroup: { a: 'Docker' } }) });
    try {
      await t.hostFile.upsert({ previousAlias: 'a', alias: 'b', options: [] });
      assert.equal(fs.readFileSync(t.managedPath, 'utf8'), `${HOST_FILE_HEADER}\n\n# ── Docker ──\n\nHost b\n`);
    } finally {
      t.cleanup();
    }
  });

  it('ordnet den Host der übergebenen Gruppe zu, auch wenn sie noch nicht im Zustand steht', async () => {
    const t = setup({
      config: INCLUDE,
      managed: `${HOST_FILE_HEADER}\n\nHost x\n`,
      groupsOf: () => ({ groups: ['Docker'], hostGroup: { x: 'Docker' } })
    });
    try {
      await t.hostFile.upsert({ alias: 'n', options: [], group: 'Labor' });
      assert.equal(fs.readFileSync(t.managedPath, 'utf8'),
        `${HOST_FILE_HEADER}\n\n# ── Docker ──\n\nHost x\n\n# ── Labor ──\n\nHost n\n`);

      await t.hostFile.upsert({ previousAlias: 'x', alias: 'x', options: [], group: '' });
      assert.equal(fs.readFileSync(t.managedPath, 'utf8'),
        `${HOST_FILE_HEADER}\n\nHost x\n\nHost n\n`);
    } finally {
      t.cleanup();
    }
  });

  it('lehnt bei zwischenzeitlicher Handänderung mit CONFIG_CHANGED ab', async () => {
    const t = setup({ config: INCLUDE, managed: `${HOST_FILE_HEADER}\n\nHost x\n` });
    try {
      const inner = fakeSshG();
      const run = async (...args) => {
        fs.appendFileSync(t.managedPath, '    User hand\n');
        return inner(...args);
      };
      const hostFile = createHostFile({ configPath: t.configPath, managedPath: t.managedPath, home: t.home, run });
      await assert.rejects(
        () => hostFile.upsert({ alias: 'neu', options: [opt('HostName', '1.2.3.4')] }),
        (err) => err.code === 'CONFIG_CHANGED'
      );
      const content = fs.readFileSync(t.managedPath, 'utf8');
      assert.ok(content.includes('    User hand\n'));
      assert.ok(!content.includes('Host neu'));
      assert.deepEqual(fs.readdirSync(t.sshDir).sort(), ['config', 'hostdock.config']);
    } finally {
      t.cleanup();
    }
  });

  it('akzeptiert einen Host ohne HostName, wenn ssh -G den Alias als hostname meldet', async () => {
    const t = setup({ config: INCLUDE });
    try {
      await t.hostFile.upsert({ alias: 'Nur-Alias', options: [opt('User', 'git')] });
      assert.ok(fs.readFileSync(t.managedPath, 'utf8').includes('Host Nur-Alias\n    User git\n'));
    } finally {
      t.cleanup();
    }
  });

  it('wirft CONFIG_OVERRIDDEN bei abweichenden ssh -G Werten ohne Reste', async () => {
    const managed = `${HOST_FILE_HEADER}\n\nHost x\n`;
    const t = setup({ config: INCLUDE, managed, run: fakeSshG({ hostName: '1.2.3.4', user: 'fremd', port: 2200 }) });
    try {
      await assert.rejects(
        () => t.hostFile.upsert({ alias: 'ovr', options: [opt('HostName', '1.2.3.4'), opt('User', 'patric')] }),
        (err) => err.code === 'CONFIG_OVERRIDDEN'
      );
      assert.equal(fs.readFileSync(t.managedPath, 'utf8'), managed);
      assert.deepEqual(fs.readdirSync(t.sshDir).sort(), ['config', 'hostdock.config']);
    } finally {
      t.cleanup();
    }
  });

  it('wirft CONFIG_OVERRIDDEN bei abweichendem Schlüssel', async () => {
    const t = setup({ config: INCLUDE, run: fakeSshG({ identityFile: 'global_key' }) });
    try {
      await assert.rejects(
        () => t.hostFile.upsert({ alias: 'k', options: [opt('IdentityFile', '~/.ssh/my_key')] }),
        (err) => err.code === 'CONFIG_OVERRIDDEN'
      );
    } finally {
      t.cleanup();
    }
  });

  it('wirft CONFIG_INVALID bei ssh -G Fehler und lässt die Datei unverändert', async () => {
    const managed = `${HOST_FILE_HEADER}\n\nHost x\n`;
    const t = setup({
      config: INCLUDE,
      managed,
      run: async () => ({ code: 255, signal: null, stdout: '', stderr: 'bad config', timedOut: false })
    });
    try {
      await assert.rejects(
        () => t.hostFile.upsert({ alias: 'bad', options: [opt('HostName', '1.2.3.4')] }),
        (err) => err.code === 'CONFIG_INVALID' && err.message === 'bad config'
      );
      assert.equal(fs.readFileSync(t.managedPath, 'utf8'), managed);
      assert.deepEqual(fs.readdirSync(t.sshDir).sort(), ['config', 'hostdock.config']);
    } finally {
      t.cleanup();
    }
  });

  it('meldet NOT_MANAGED, UNKNOWN_HOST, CONFIG_DUPLICATE und CONFIG_INCOMPLETE ohne Schreiben', async () => {
    const managed = `${HOST_FILE_HEADER}\n\nHost eigen\n`;
    const t = setup({ config: `${INCLUDE}\nHost fremd\n    HostName 1.1.1.1\n`, managed });
    try {
      const reject = (p, code) => assert.rejects(p, (err) => err.code === code);
      await reject(t.hostFile.upsert({ previousAlias: 'fremd', alias: 'fremd', options: [] }), 'NOT_MANAGED');
      await reject(t.hostFile.upsert({ previousAlias: 'fehlt', alias: 'fehlt', options: [] }), 'UNKNOWN_HOST');
      await reject(t.hostFile.upsert({ alias: 'FREMD', options: [] }), 'CONFIG_DUPLICATE');
      await reject(t.hostFile.upsert({ previousAlias: 'eigen', alias: 'fremd', options: [] }), 'CONFIG_DUPLICATE');
      await reject(t.hostFile.remove('fremd'), 'NOT_MANAGED');
      await reject(t.hostFile.remove('fehlt'), 'UNKNOWN_HOST');

      fs.mkdirSync(path.join(t.sshDir, 'kaputt'));
      fs.appendFileSync(t.configPath, 'Include ~/.ssh/kaputt\n');
      await reject(t.hostFile.upsert({ alias: 'neu', options: [] }), 'CONFIG_INCOMPLETE');
      assert.equal(fs.readFileSync(t.managedPath, 'utf8'), managed);
      assert.deepEqual(backupsOf(t.sshDir, 'hostdock.config'), []);
    } finally {
      t.cleanup();
    }
  });

  describe('lehnt fremde Einträge in der eigenen Datei ab (CONFIG_UNSUPPORTED)', () => {
    const cases = {
      'Host *': `${HOST_FILE_HEADER}\n\nHost a\n    User x\n\nHost *\n    User fremd\n`,
      Match: `${HOST_FILE_HEADER}\n\nHost a\n\nMatch user root\n    Port 2200\n`,
      'Option vor dem ersten Host': `${HOST_FILE_HEADER}\nServerAliveInterval 30\n\nHost a\n`,
      'Host mit Negation': `${HOST_FILE_HEADER}\n\nHost a !b\n`,
      Include: `${HOST_FILE_HEADER}\n\nHost a\nInclude ~/.ssh/weitere\n`,
      'Alias in zwei Blöcken': `${HOST_FILE_HEADER}\n\nHost a\n    User x\n\nHost A\n    Port 2\n`,
      'Alias mit Leerzeichen': `${HOST_FILE_HEADER}\n\nHost "a b"\n`,
      'Kommentar in der Host-Zeile': `${HOST_FILE_HEADER}\n\nHost a # Kommentar\n    User x\n`,
      'Kommentar ohne Leerzeichen in der Host-Zeile': `${HOST_FILE_HEADER}\n\nHost a #Kommentar\n`,
      'Kommentar hinter einer Option': `${HOST_FILE_HEADER}\n\nHost a\n    User git # Kommentar\n`
    };
    for (const [name, managed] of Object.entries(cases)) {
      it(name, async () => {
        const t = setup({ config: INCLUDE, managed });
        try {
          const reject = (p) => assert.rejects(p, (err) =>
            err.code === 'CONFIG_UNSUPPORTED' &&
            err.message === '~/.ssh/hostdock.config enthält Einträge, die HostDock nicht verwaltet (z. B. Host *, Match). Bitte nach ~/.ssh/config verschieben.');
          await reject(t.hostFile.upsert({ alias: 'neu', options: [] }));
          await reject(t.hostFile.remove('a'));
          assert.equal(fs.readFileSync(t.managedPath, 'utf8'), managed);
          assert.deepEqual(fs.readdirSync(t.sshDir).sort(), ['config', 'hostdock.config']);
        } finally {
          t.cleanup();
        }
      });
    }

    it('erlaubt Host a b mit einfachen Aliasen, Kommentare und Leerzeilen', async () => {
      const managed = `${HOST_FILE_HEADER}\n# eigener Kommentar\n\nHost a b\n    User u\n    Port 2222\n`;
      const t = setup({ config: INCLUDE, managed });
      try {
        await t.hostFile.upsert({ alias: 'neu', options: [opt('HostName', '1.2.3.4')] });
        assert.equal(fs.readFileSync(t.managedPath, 'utf8'),
          `${HOST_FILE_HEADER}\n\nHost a\n    User u\n    Port 2222\n\nHost b\n    User u\n    Port 2222\n` +
          '\nHost neu\n    HostName 1.2.3.4\n');
      } finally {
        t.cleanup();
      }
    });
  });

  it('entfernt einen Host mit Sicherung', async () => {
    const managed = `${HOST_FILE_HEADER}\n\nHost a\n    HostName 1.1.1.1\n\nHost b\n`;
    const t = setup({ config: INCLUDE, managed });
    try {
      const { backupPath } = await t.hostFile.remove('A');
      assert.equal(fs.readFileSync(t.managedPath, 'utf8'), `${HOST_FILE_HEADER}\n\nHost b\n`);
      assert.equal(fs.readFileSync(backupPath, 'utf8'), managed);
    } finally {
      t.cleanup();
    }
  });

  it('erhält die Dateirechte bestehender Dateien auch unter umask 077', async () => {
    const t = setup({ config: 'Host old\n', managed: `${HOST_FILE_HEADER}\n` });
    const oldUmask = process.umask(0o077);
    try {
      fs.chmodSync(t.configPath, 0o644);
      fs.chmodSync(t.managedPath, 0o640);
      await t.hostFile.upsert({ alias: 'perm1', options: [] });
      assert.equal(fs.statSync(t.configPath).mode & 0o777, 0o644);
      assert.equal(fs.statSync(t.managedPath).mode & 0o777, 0o640);
    } finally {
      process.umask(oldUmask);
      t.cleanup();
    }
  });

  it('behält höchstens 5 Sicherungen und vermeidet Kollisionen bei gleichem Zeitstempel', async () => {
    let clock = 1700000000000;
    const t = setup({ config: INCLUDE, managed: `${HOST_FILE_HEADER}\n`, now: () => new Date(clock) });
    try {
      for (let i = 1; i <= 7; i++) {
        clock += 1000;
        await t.hostFile.upsert({ alias: `h${i}`, options: [] });
      }
      assert.equal(backupsOf(t.sshDir, 'hostdock.config').length, 5);

      clock += 60000;
      const r1 = await t.hostFile.upsert({ alias: 'h8', options: [] });
      const r2 = await t.hostFile.upsert({ alias: 'h9', options: [] });
      assert.notEqual(r1.backupPath, r2.backupPath);
      assert.ok(r2.backupPath.endsWith('-1'));
    } finally {
      t.cleanup();
    }
  });

  it('serialisiert parallele Aufträge', async () => {
    const t = setup({ config: INCLUDE });
    try {
      const results = await Promise.allSettled([
        t.hostFile.upsert({ alias: 'same', options: [] }),
        t.hostFile.upsert({ alias: 'same', options: [] })
      ]);
      assert.equal(results[0].status, 'fulfilled');
      assert.equal(results[1].status, 'rejected');
      assert.equal(results[1].reason.code, 'CONFIG_DUPLICATE');

      await Promise.all([
        t.hostFile.upsert({ alias: 'p1', options: [] }),
        t.hostFile.upsert({ alias: 'p2', options: [] }),
        t.hostFile.remove('same')
      ]);
      assert.equal(fs.readFileSync(t.managedPath, 'utf8'), `${HOST_FILE_HEADER}\n\nHost p1\n\nHost p2\n`);
    } finally {
      t.cleanup();
    }
  });

  it('schreibt über Symlinks in deren Ziel und erhält die Links', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const sshDir = path.join(home, '.ssh');
      const dotfiles = path.join(home, 'dotfiles');
      fs.mkdirSync(sshDir, { mode: 0o700 });
      fs.mkdirSync(dotfiles);
      const configTarget = path.join(dotfiles, 'config');
      const managedTarget = path.join(dotfiles, 'hostdock.config');
      fs.writeFileSync(configTarget, 'Host first\n    HostName 1.1.1.1', { mode: 0o600 });
      fs.writeFileSync(managedTarget, `${HOST_FILE_HEADER}\n`, { mode: 0o600 });
      const configPath = path.join(sshDir, 'config');
      const managedPath = path.join(sshDir, 'hostdock.config');
      fs.symlinkSync(configTarget, configPath);
      fs.symlinkSync(managedTarget, managedPath);

      const hostFile = createHostFile({ configPath, managedPath, home, run: fakeSshG() });
      await hostFile.upsert({ alias: 'docker3', options: [opt('HostName', '192.168.60.241')] });

      assert.equal(fs.lstatSync(configPath).isSymbolicLink(), true);
      assert.equal(fs.lstatSync(managedPath).isSymbolicLink(), true);
      assert.equal(fs.readFileSync(configTarget, 'utf8'), `${INCLUDE}\nHost first\n    HostName 1.1.1.1`);
      assert.equal(fs.readFileSync(managedTarget, 'utf8'), `${HOST_FILE_HEADER}\n\nHost docker3\n    HostName 192.168.60.241\n`);
    } finally {
      cleanup();
    }
  });

  it('prüft mit echtem ssh -G', async (t) => {
    const probe = await realRun('ssh', ['-V']);
    if (probe.spawnError === 'ENOENT') {
      t.skip('ssh ist nicht installiert');
      return;
    }
    const { home, cleanup } = makeTempHome();
    try {
      const sshDir = path.join(home, '.ssh');
      const configPath = path.join(sshDir, 'config');
      const managedPath = path.join(sshDir, 'hostdock.config');
      const hostFile = createHostFile({ configPath, managedPath, home });

      await assert.rejects(
        () => hostFile.upsert({ alias: 'kaputt', options: [opt('GibtEsNicht', 'x')] }),
        (err) => err.code === 'CONFIG_INVALID'
      );
      await hostFile.upsert({
        alias: 'my1',
        options: [opt('HostName', 'MyServer.Local'), opt('User', 'u1'), opt('Port', '2222'),
          opt('IdentityFile', '~/.ssh/my_key'), opt('IdentitiesOnly', 'yes')]
      });
      await hostFile.upsert({ alias: 'ohne', options: [] });
      const content = fs.readFileSync(managedPath, 'utf8');
      assert.ok(content.includes('Host my1\n    HostName MyServer.Local\n'));
      assert.ok(content.includes('\nHost ohne\n'));
      assert.ok(!content.includes('kaputt'));
    } finally {
      cleanup();
    }
  });
});
