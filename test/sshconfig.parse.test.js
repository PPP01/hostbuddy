import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { parseSshConfig, listKeys } from '../server/sshconfig.js';

function write(home, rel, text) {
  const full = path.join(home, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text, 'utf8');
  return full;
}

describe('parseSshConfig', () => {
  it('liest Hosts, Include, Match und groupHints korrekt', () => {
    const { home, cleanup } = makeTempHome();
    try {
      write(home, '.ssh/winscp.config', [
        '# ── Home / network ──',
        'Host wrt',
        '  HostName 10.0.0.1',
        '  User root'
      ].join('\n'));
      const cfg = write(home, '.ssh/config', [
        'Include ~/.ssh/winscp.config',
        'Host a',
        '  HostName 1.2.3.4',
        '  Port 2222',
        'Host *',
        '  User wildcard',
        'Match host x',
        '  User q',
        'Host b c'
      ].join('\n'));

      const res = parseSshConfig(cfg, { home });
      assert.equal(res.complete, true);
      assert.deepEqual(res.hosts.map((h) => h.alias), ['wrt', 'a', 'b', 'c']);
      assert.equal(res.hosts[1].port, 2222);
      assert.equal(res.hosts[1].user, undefined);
      assert.equal(res.groupHints.wrt, 'Home / network');
    } finally {
      cleanup();
    }
  });

  it('ignoriert Aliase mit führendem Minus und übernimmt bei Dubletten den ersten', () => {
    const { home, cleanup } = makeTempHome();
    try {
      write(home, '.ssh/extra.conf', 'Host dup\n  HostName 10.0.0.2\n');
      const cfg = write(home, '.ssh/config', [
        'Host -oProxyCommand=x valid',
        '  HostName 10.0.0.1',
        'Host dup',
        '  HostName 10.0.0.3',
        'Include extra.conf'
      ].join('\n'));

      const res = parseSshConfig(cfg, { home });
      assert.deepEqual(res.hosts.map((h) => h.alias), ['valid', 'dup']);
      assert.equal(res.hosts[1].hostName, '10.0.0.3');
    } finally {
      cleanup();
    }
  });

  it('liefert bei fehlender Config oder fehlendem Include complete: true', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const missing = path.join(home, '.ssh/config');
      assert.deepEqual(parseSshConfig(missing, { home }), {
        hosts: [],
        groupHints: {},
        complete: true
      });

      const cfg = write(home, '.ssh/config', [
        'Include ~/.ssh/nicht-da.conf',
        'Host da',
        '  HostName 1.1.1.1'
      ].join('\n'));
      const res = parseSshConfig(cfg, { home });
      assert.equal(res.complete, true);
      assert.deepEqual(res.hosts.map((h) => h.alias), ['da']);
    } finally {
      cleanup();
    }
  });

  it('erkennt Trennung mit =', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const cfg = write(home, '.ssh/config', [
        'Host=x',
        'HostName = 1.2.3.4',
        'Port=2200'
      ].join('\n'));
      const res = parseSshConfig(cfg, { home });
      assert.equal(res.hosts.length, 1);
      assert.equal(res.hosts[0].alias, 'x');
      assert.equal(res.hosts[0].hostName, '1.2.3.4');
      assert.equal(res.hosts[0].port, 2200);
    } finally {
      cleanup();
    }
  });

  it('meldet complete: false bei nicht lesbarer Datei', (t) => {
    if (process.getuid && process.getuid() === 0) {
      t.skip('Als root hat chmod 000 keine Wirkung');
      return;
    }
    const { home, cleanup } = makeTempHome();
    try {
      const cfg = write(home, '.ssh/config', 'Host a\n  HostName 1.2.3.4\n');
      fs.chmodSync(cfg, 0o000);
      const res = parseSshConfig(cfg, { home });
      assert.equal(res.complete, false);
    } finally {
      try {
        fs.chmodSync(path.join(home, '.ssh/config'), 0o600);
      } catch {}
      cleanup();
    }
  });

  it('liest Include-Kette bis Tiefe 6 und bricht bei >16 ab', () => {
    const { home, cleanup } = makeTempHome();
    try {
      for (let i = 1; i <= 6; i++) {
        const next = i < 6 ? `Include inc${i + 1}.conf\n` : '';
        write(home, `.ssh/inc${i}.conf`, `${next}Host h${i}\n`);
      }
      const cfg6 = write(home, '.ssh/config', 'Include inc1.conf\n');
      const res6 = parseSshConfig(cfg6, { home });
      assert.equal(res6.complete, true);
      assert.equal(res6.hosts.length, 6);

      for (let i = 1; i <= 18; i++) {
        const next = i < 18 ? `Include deep${i + 1}.conf\n` : '';
        write(home, `.ssh/deep${i}.conf`, `${next}Host d${i}\n`);
      }
      const cfg18 = write(home, '.ssh/config-deep', 'Include deep1.conf\n');
      const res18 = parseSshConfig(cfg18, { home });
      assert.equal(res18.complete, false);
    } finally {
      cleanup();
    }
  });

  it('meldet complete: false bei unlesbarem Glob-Verzeichnis', (t) => {
    if (process.getuid && process.getuid() === 0) {
      t.skip('Als root hat chmod 000 keine Wirkung');
      return;
    }
    const { home, cleanup } = makeTempHome();
    const dir = path.join(home, '.ssh/config.d');
    try {
      write(home, '.ssh/config.d/a.conf', 'Host inside\n');
      const cfg = write(home, '.ssh/config', 'Include config.d/*.conf\n');
      fs.chmodSync(dir, 0o000);
      const res = parseSshConfig(cfg, { home });
      assert.equal(res.complete, false);
    } finally {
      try {
        fs.chmodSync(dir, 0o700);
      } catch {}
      cleanup();
    }
  });

  it('vergleicht Aliase ohne Beachtung der Groß-/Kleinschreibung', () => {
    const { home, cleanup } = makeTempHome();
    try {
      write(home, '.ssh/other.conf', 'Host docker1\n  HostName 10.0.0.2\n');
      const cfg = write(home, '.ssh/config', [
        'Host Docker1',
        '  HostName 10.0.0.1',
        'Include other.conf'
      ].join('\n'));
      const res = parseSshConfig(cfg, { home });
      assert.equal(res.hosts.length, 1);
      assert.equal(res.hosts[0].alias, 'Docker1');
      assert.equal(res.hosts[0].hostName, '10.0.0.1');
    } finally {
      cleanup();
    }
  });

  it('liefert alle Optionen, Block, sharedBlock und managed', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const configPath = write(home, '.ssh/config', [
        'Host a',
        '    HostName 10.0.0.1',
        '    ProxyCommand ssh -W %h:%p "bastion host"',
        '    LocalForward=8080 localhost:80',
        '',
        '# ── G ──',
        'Host b c',
        '    User git'
      ].join('\n'));
      const { hosts } = parseSshConfig(configPath, { home });
      assert.deepEqual(hosts[0].options, [
        { key: 'HostName', value: '10.0.0.1' },
        { key: 'ProxyCommand', value: 'ssh -W %h:%p "bastion host"' },
        { key: 'LocalForward', value: '8080 localhost:80' }
      ]);
      assert.deepEqual(hosts[0].block, { file: configPath, start: 0, end: 4 });
      assert.equal(hosts[0].sharedBlock, false);
      assert.equal(hosts[0].managed, false);
      assert.equal(hosts[1].sharedBlock, true);
      assert.deepEqual(hosts[1].options, [{ key: 'User', value: 'git' }]);
      assert.equal(hosts[2].alias, 'c');
      assert.deepEqual(hosts[2].block, hosts[1].block);
      assert.deepEqual(hosts[2].block, { file: configPath, start: 6, end: 8 });
    } finally {
      cleanup();
    }
  });

  it('behandelt alles ab einem Token mit # in der Host-Zeile als Kommentar', () => {
    const { home, cleanup } = makeTempHome();
    try {
      for (const line of ['Host gh # alt', 'Host gh #alt']) {
        const cfg = write(home, '.ssh/config', `${line}\n    User git\nHost a#b\n    User x\n`);
        const { hosts } = parseSshConfig(cfg, { home });
        assert.deepEqual(hosts.map((h) => h.alias), ['gh', 'a#b']);
        assert.equal(hosts[0].sharedBlock, false);
      }
    } finally {
      cleanup();
    }
  });

  it('kennzeichnet Hosts der verwalteten Datei mit managed', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const managed = write(home, '.ssh/hostbuddy.config', 'Host m\n    HostName 1.1.1.1\n');
      const cfg = write(home, '.ssh/config', 'Include ~/.ssh/hostbuddy.config\nHost x\n    HostName 2.2.2.2\n');
      const { hosts } = parseSshConfig(cfg, { home, managedPath: managed });
      assert.equal(hosts.find((h) => h.alias === 'm').managed, true);
      assert.equal(hosts.find((h) => h.alias === 'x').managed, false);
    } finally {
      cleanup();
    }
  });

  it('zählt Include im Block nicht als Option, Match beendet den Block, Wildcard macht den Block geteilt', () => {
    const { home, cleanup } = makeTempHome();
    try {
      write(home, '.ssh/extra.config', 'Host e\n    User e\n');
      const cfg = write(home, '.ssh/config', [
        'Host a *.x',
        '    HostName 1.1.1.1',
        '    Include ~/.ssh/extra.config',
        '    Port 22',
        'Match host q',
        '    User nope',
        'Host a',
        '    User dup'
      ].join('\n'));
      const { hosts } = parseSshConfig(cfg, { home });
      const a = hosts.find((h) => h.alias === 'a');
      assert.deepEqual(a.options, [
        { key: 'HostName', value: '1.1.1.1' },
        { key: 'Port', value: '22' }
      ]);
      assert.equal(a.sharedBlock, true);
      assert.deepEqual(a.block, { file: cfg, start: 0, end: 4 });
      assert.equal(hosts.filter((h) => h.alias === 'a').length, 1);
    } finally {
      cleanup();
    }
  });
});

describe('listKeys', () => {
  it('liefert sortierte Schlüssel mit passender .pub-Datei und [] bei fehlendem Ordner', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const sshDir = path.join(home, '.ssh');
      assert.deepEqual(listKeys(sshDir), []);

      write(home, '.ssh/z_key', 'priv');
      write(home, '.ssh/z_key.pub', 'pub');
      write(home, '.ssh/a_key', 'priv');
      write(home, '.ssh/a_key.pub', 'pub');
      write(home, '.ssh/only_priv', 'priv');
      write(home, '.ssh/only_pub.pub', 'pub');

      assert.deepEqual(listKeys(sshDir), ['a_key', 'z_key']);
    } finally {
      cleanup();
    }
  });
});
