import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { parseSshConfig } from '../server/sshconfig.js';
import { validateHostInput, renderHostFile, renameInclude } from '../server/hostfile.js';

const HEADER = '# Von HostBuddy verwaltet. Werte dürfen von Hand geändert werden; Kommentare schreibt HostBuddy bei jeder Änderung neu.\n';

describe('renderHostFile', () => {
  it('rendert Hosts ohne Gruppe zuerst, dann je Gruppe', () => {
    const out = renderHostFile(
      [{ alias: 'x', options: [{ key: 'HostName', value: '1.2.3.4' }] },
       { alias: 'y', options: [{ key: 'User', value: 'git' }, { key: 'ProxyCommand', value: 'ssh -W %h:%p "b h"' }] },
       { alias: 'z', options: [] }],
      { groups: ['Docker'], hostGroup: { Y: 'Docker' } }
    );
    assert.equal(out,
      HEADER +
      '\nHost x\n    HostName 1.2.3.4\n' +
      '\nHost z\n' +
      '\n# ── Docker ──\n\nHost y\n    User git\n    ProxyCommand ssh -W %h:%p "b h"\n');
  });

  it('lässt leere Gruppen weg und ignoriert unbekannte Gruppen', () => {
    const out = renderHostFile(
      [{ alias: 'a', options: [] }],
      { groups: ['Leer'], hostGroup: { a: 'Unbekannt' } }
    );
    assert.equal(out, HEADER + '\nHost a\n');
  });

  it('beachtet die Gruppen-Reihenfolge und trennt Hosts einer Gruppe mit einer Leerzeile', () => {
    const out = renderHostFile(
      [{ alias: 'a', options: [] }, { alias: 'b', options: [] }, { alias: 'c', options: [] }],
      { groups: ['Zwei', 'Eins'], hostGroup: { a: 'Eins', b: 'Zwei', c: 'Zwei' } }
    );
    assert.equal(out,
      HEADER +
      '\n# ── Zwei ──\n\nHost b\n\nHost c\n' +
      '\n# ── Eins ──\n\nHost a\n');
  });

  it('behandelt einen Gruppennamen mit Steuerzeichen wie »ohne Gruppe«', () => {
    const out = renderHostFile(
      [{ alias: 'a', options: [] }],
      { groups: ['Bö\nse'], hostGroup: { a: 'Bö\nse' } }
    );
    assert.equal(out, HEADER + '\nHost a\n');
  });

  it('verändert die Eingaben nicht', () => {
    const options = [{ key: 'User', value: 'u' }];
    const hosts = [{ alias: 'a', options }];
    const groups = ['G'];
    const hostGroup = { a: 'G' };
    const snapshot = JSON.stringify({ hosts, groups, hostGroup });
    renderHostFile(hosts, { groups, hostGroup });
    assert.equal(JSON.stringify({ hosts, groups, hostGroup }), snapshot);
  });

  it('ergibt beim Wiederlesen dieselben Optionen und den Gruppenhinweis', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const hosts = [
        { alias: 'x', options: [{ key: 'HostName', value: '1.2.3.4' }] },
        { alias: 'y', options: [{ key: 'User', value: 'git' }, { key: 'ProxyCommand', value: 'ssh -W %h:%p "b h"' }] }
      ];
      const file = path.join(home, 'hostbuddy.config');
      fs.writeFileSync(file, renderHostFile(hosts, { groups: ['Docker'], hostGroup: { y: 'Docker' } }));
      const parsed = parseSshConfig(file, { home, managedPath: file });
      assert.deepEqual(parsed.hosts.map((h) => h.options), hosts.map((h) => h.options));
      assert.equal(parsed.groupHints.y, 'Docker');
      assert.equal(parsed.groupHints.x, undefined);
    } finally {
      cleanup();
    }
  });
});

describe('validateHostInput', () => {
  const ctx = { existingAliases: ['alt', 'Zwei'] };
  const ok = (input, c = ctx) => validateHostInput(input, c);
  const opts = (...pairs) => pairs.map(([key, value]) => ({ key, value }));

  it('akzeptiert einen gültigen Host und gibt neue Objekte zurück', () => {
    const input = { alias: 'neu', options: opts(['HostName', ' 1.2.3.4 '], ['LocalForward', '8080 localhost:80']) };
    const res = ok(input);
    assert.equal(res.ok, true);
    assert.deepEqual(res.value, { alias: 'neu', options: opts(['HostName', '1.2.3.4'], ['LocalForward', '8080 localhost:80']) });
    assert.notEqual(res.value.options, input.options);
    assert.equal(input.options[0].value, ' 1.2.3.4 ');
  });

  it('HostName ist optional', () => {
    assert.equal(ok({ alias: 'neu', options: [] }).ok, true);
  });

  it('weist ungültige Eingaben und Aliase ab', () => {
    assert.deepEqual(ok(null), { ok: false, error: 'Ungültige Eingabe.' });
    assert.deepEqual(ok({ alias: 'a b', options: [] }), { ok: false, error: 'Ungültiger Alias.', field: 'alias' });
    assert.deepEqual(ok({ alias: 5, options: [] }), { ok: false, error: 'Ungültiger Alias.', field: 'alias' });
    assert.deepEqual(ok({ alias: 'neu', options: 'x' }), { ok: false, error: 'Ungültige Optionen.' });
  });

  it('prüft Eindeutigkeit des Alias ohne Beachtung der Schreibweise', () => {
    assert.deepEqual(ok({ alias: 'ALT', options: [] }), { ok: false, error: 'Alias existiert bereits.', field: 'alias' });
  });

  it('erlaubt Umbenennen auf den eigenen Alias in anderer Schreibweise', () => {
    assert.equal(ok({ alias: 'ALT', options: [] }, { existingAliases: ['alt'], previousAlias: 'alt' }).ok, true);
    assert.equal(ok({ alias: 'zwei', options: [] }, { existingAliases: ['alt', 'Zwei'], previousAlias: 'alt' }).ok, false);
  });

  it('begrenzt die Zahl der Optionen auf 64', () => {
    const many = (n) => Array.from({ length: n }, () => ({ key: 'SendEnv', value: 'X' }));
    assert.equal(ok({ alias: 'n', options: many(64) }).ok, true);
    assert.equal(ok({ alias: 'n', options: many(65) }).ok, false);
  });

  it('prüft den Schlüssel', () => {
    for (const key of ['1Abc', 'A-b', '', 'A'.repeat(41), 'a b', 5]) {
      assert.equal(ok({ alias: 'n', options: [{ key, value: 'x' }] }).ok, false, String(key));
    }
    assert.equal(ok({ alias: 'n', options: [{ key: 'A'.repeat(40), value: 'x' }] }).ok, true);
  });

  it('verbietet Host, Match und Include in jeder Schreibweise', () => {
    for (const key of ['Host', 'match', 'Include', 'INCLUDE']) {
      assert.deepEqual(ok({ alias: 'n', options: [{ key, value: 'x' }] }), { ok: false, error: `Option ${key} ist hier nicht erlaubt.`, option: 0 });
    }
  });

  it('prüft Werte: Länge, Steuerzeichen, Kommentarzeichen', () => {
    const bad = ['', '   ', 'x'.repeat(1025), 'a\nHost evil', 'a\tb\x00', 'a\x7f', 'a # b', 5, undefined];
    for (const value of bad) {
      assert.equal(ok({ alias: 'n', options: [{ key: 'ProxyJump', value }] }).ok, false, JSON.stringify(value));
    }
    assert.equal(ok({ alias: 'n', options: [{ key: 'ProxyJump', value: 'x'.repeat(1024) }] }).ok, true);
  });

  it('prüft HostName, User und IdentityFile streng', () => {
    assert.deepEqual(ok({ alias: 'n', options: opts(['HostName', 'a b']) }), { ok: false, error: 'Ungültiger HostName.', option: 0 });
    assert.deepEqual(ok({ alias: 'n', options: opts(['User', '-x']) }), { ok: false, error: 'Ungültiger Benutzername.', option: 0 });
    assert.deepEqual(ok({ alias: 'n', options: opts(['IdentityFile', 'a"b']) }), { ok: false, error: 'Ungültiger Schlüsselname.', option: 0 });
    assert.equal(ok({ alias: 'n', options: opts(['IdentityFile', '~/.ssh/id_ed25519']) }).ok, true);
  });

  it('prüft Port als Ganzzahl 1 bis 65535', () => {
    for (const value of ['0', '65536', '2.5', 'abc', '-1', '1e3']) {
      assert.deepEqual(ok({ alias: 'n', options: opts(['Port', value]) }), { ok: false, error: 'Ungültiger Port.', option: 0 }, value);
    }
    assert.equal(ok({ alias: 'n', options: opts(['port', '22']) }).ok, true);
    assert.equal(ok({ alias: 'n', options: [{ key: 'Port', value: 2222 }] }).ok, true);
  });

  it('erlaubt HostName, User und Port höchstens einmal', () => {
    assert.deepEqual(ok({ alias: 'n', options: opts(['HostName', 'a'], ['hostname', 'b']) }), { ok: false, error: 'Option HostName doppelt.', option: 1 });
    assert.deepEqual(ok({ alias: 'n', options: opts(['User', 'a'], ['User', 'b']) }), { ok: false, error: 'Option User doppelt.', option: 1 });
    assert.deepEqual(ok({ alias: 'n', options: opts(['Port', '1'], ['Port', '2']) }), { ok: false, error: 'Option Port doppelt.', option: 1 });
    assert.equal(ok({ alias: 'n', options: opts(['IdentityFile', 'a'], ['IdentityFile', 'b']) }).ok, true);
  });

  // Übernommen aus den Tests der früheren Prüfung für neue Hosts (R5)
  it('weist eingeschleuste Zeilen und Optionen im Alias und in Grundwerten ab', () => {
    for (const alias of ['-x', 'a\nHost evil', 'a b']) {
      assert.deepEqual(ok({ alias, options: [] }), { ok: false, error: 'Ungültiger Alias.', field: 'alias' }, JSON.stringify(alias));
    }
    for (const value of ['1.2.3.4 5', '1.2\n3', '-x', 'a"b']) {
      assert.equal(ok({ alias: 'n', options: opts(['HostName', value]) }).ok, false, JSON.stringify(value));
    }
    for (const value of ['u\nx', '-oX', 'a#b']) {
      assert.equal(ok({ alias: 'n', options: opts(['User', value]) }).ok, false, JSON.stringify(value));
    }
    assert.equal(ok({ alias: 'n', options: opts(['IdentityFile', 'k\nx']) }).ok, false);
    for (const value of [0, 70000]) {
      assert.deepEqual(ok({ alias: 'n', options: [{ key: 'Port', value }] }), { ok: false, error: 'Ungültiger Port.', option: 0 });
    }
  });

  it('akzeptiert typische gültige Hosts', () => {
    const full = ok({
      alias: 'docker3',
      options: opts(['HostName', '192.168.60.241'], ['User', 'patric'], ['Port', '22'], ['IdentityFile', '~/.ssh/ppp_id_ed'])
    });
    assert.equal(full.ok, true);
    assert.equal(ok({ alias: 'srv1', options: opts(['HostName', 'MyServer.Local']) }).ok, true);
    assert.equal(ok({ alias: 'srv2', options: opts(['HostName', 'fe80::1']) }).ok, true);
  });

  it('weist Include und eingeschleuste Zeilen ab, erlaubt LocalForward', () => {
    assert.equal(ok({ alias: 'n', options: opts(['Include', 'x']) }).ok, false);
    assert.equal(ok({ alias: 'n', options: opts(['ProxyJump', 'a\nHost evil']) }).ok, false);
    assert.equal(ok({ alias: 'n', options: opts(['LocalForward', '8080 localhost:80']) }).ok, true);
  });
});

describe('renameInclude', () => {
  const now = () => new Date(2026, 11, 9, 12, 0, 0);

  // Temp-HOME mit ~/.ssh/config (Modus 0600); from/to wie bei der Übernahme aus hostdock.
  function sshHome(content) {
    const t = makeTempHome();
    const sshDir = path.join(t.home, '.ssh');
    fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 });
    const configPath = path.join(sshDir, 'config');
    if (content !== undefined) fs.writeFileSync(configPath, content, { mode: 0o600 });
    return {
      ...t,
      sshDir,
      configPath,
      args: { configPath, from: path.join(sshDir, 'hostdock.config'), to: path.join(sshDir, 'hostbuddy.config'), home: t.home, now }
    };
  }
  const backups = (dir) => fs.readdirSync(dir).filter((n) => n.includes('.bak-'));

  it('renameInclude ersetzt nur das alte Muster', async () => {
    const s = sshHome('Include ~/.ssh/a.conf ~/.ssh/hostdock.config\n\nHost x\n    HostName 1.2.3.4\n');
    try {
      assert.equal(await renameInclude(s.args), true);
      assert.equal(
        fs.readFileSync(s.configPath, 'utf8'),
        'Include ~/.ssh/a.conf ~/.ssh/hostbuddy.config\n\nHost x\n    HostName 1.2.3.4\n'
      );
    } finally {
      s.cleanup();
    }
  });

  it('renameInclude versteht Gleichheitszeichen und absoluten Pfad', async () => {
    const s = sshHome('');
    try {
      fs.writeFileSync(s.configPath, `include=${s.home}/.ssh/hostdock.config\r\nInclude hostdock.config\r\n`, { mode: 0o600 });
      assert.equal(await renameInclude(s.args), true);
      assert.equal(
        fs.readFileSync(s.configPath, 'utf8'),
        'include=~/.ssh/hostbuddy.config\r\nInclude ~/.ssh/hostbuddy.config\r\n'
      );
    } finally {
      s.cleanup();
    }
  });

  it('renameInclude schreibt durch einen Symlink und behält die Rechte', async () => {
    const s = sshHome();
    try {
      const real = path.join(s.home, 'dotfiles', 'ssh_config');
      fs.mkdirSync(path.dirname(real), { recursive: true });
      fs.writeFileSync(real, 'Include ~/.ssh/hostdock.config\n', { mode: 0o600 });
      fs.chmodSync(real, 0o600);
      fs.symlinkSync(real, s.configPath);
      assert.equal(await renameInclude(s.args), true);
      assert.equal(fs.lstatSync(s.configPath).isSymbolicLink(), true, 'Link bleibt Link');
      assert.equal(fs.readFileSync(real, 'utf8'), 'Include ~/.ssh/hostbuddy.config\n');
      assert.equal(fs.statSync(real).mode & 0o777, 0o600);
      const bak = backups(s.sshDir);
      assert.equal(bak.length, 1, bak.join(', '));
      assert.equal(fs.readFileSync(path.join(s.sshDir, bak[0]), 'utf8'), 'Include ~/.ssh/hostdock.config\n');
    } finally {
      s.cleanup();
    }
  });

  it('renameInclude schreibt nichts und meldet es, wenn die Datei kein gültiges UTF-8 ist', async () => {
    const raw = Buffer.from('# Server f\xFCr Br\xFChl\nInclude ~/.ssh/hostdock.config\n', 'latin1');
    const s = sshHome(raw);
    try {
      await assert.rejects(renameInclude(s.args), (err) => err.code === 'CONFIG_INVALID' && err.message.includes('kein gültiges UTF-8'));
      assert.ok(fs.readFileSync(s.configPath).equals(raw));
      assert.deepEqual(backups(s.sshDir), []);
    } finally {
      s.cleanup();
    }
  });

  it('renameInclude schreibt nichts, wenn kein Muster passt', async () => {
    const content = 'Include ~/.ssh/hostbuddy.config ~/.ssh/hostdock.config.d/*\n# Include ~/.ssh/hostdock.config\nHost x\n';
    const s = sshHome(content);
    try {
      const old = new Date(2020, 0, 1);
      fs.utimesSync(s.configPath, old, old);
      const before = fs.statSync(s.configPath).mtimeMs;
      assert.equal(await renameInclude(s.args), false);
      assert.equal(fs.readFileSync(s.configPath, 'utf8'), content);
      assert.equal(fs.statSync(s.configPath).mtimeMs, before);
      assert.deepEqual(backups(s.sshDir), []);
      assert.deepEqual(fs.readdirSync(s.sshDir), ['config'], 'auch keine Temp-Datei');
    } finally {
      s.cleanup();
    }
  });

  it('renameInclude liefert false, wenn ~/.ssh/config fehlt', async () => {
    const s = sshHome();
    try {
      assert.equal(await renameInclude(s.args), false);
      assert.equal(fs.existsSync(s.configPath), false);
    } finally {
      s.cleanup();
    }
  });
});
