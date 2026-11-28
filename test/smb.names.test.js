import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidHost,
  isValidShare,
  isValidCredField,
  isValidPassword,
  buildMountUrl,
  parseGvfsNames,
  gvfsDirFromEnv,
} from '../server/smb.js';

describe('isValidHost', () => {
  it('akzeptiert Hostnamen und IPv4', () => {
    assert.equal(isValidHost('nashome.local'), true);
    assert.equal(isValidHost('192.168.99.225'), true);
  });
  it('lehnt ungültige Namen ab', () => {
    for (const h of ['', 'a..b', '-x', 'x-', '.x', 'x.', 'x y', 'a/b', 'a;b', 'a'.repeat(254), 5, null, undefined]) {
      assert.equal(isValidHost(h), false, String(h));
    }
  });
});

describe('isValidShare', () => {
  it('akzeptiert Leerzeichen, Umlaute und Prozentzeichen', () => {
    for (const s of ['Filme', 'Meine Fotos', 'Hörspiele', '100%']) assert.equal(isValidShare(s), true, s);
  });
  it('lehnt ungültige Namen ab', () => {
    for (const s of ['', '.', '..', '-x', 'a/b', 'a\\b', 'a\nb', 'a\0b', 'a'.repeat(81), 5, null]) {
      assert.equal(isValidShare(s), false, JSON.stringify(s));
    }
  });
  it('isValidShare lehnt | und , ab', () => {
    assert.equal(isValidShare('a|b'), false);
    assert.equal(isValidShare('a,b'), false);
    assert.equal(isValidShare('Filme'), true);
  });
});

describe('isValidCredField und isValidPassword', () => {
  it('lehnt Steuerzeichen ab', () => {
    assert.equal(isValidCredField('pa\nss'), false);
    assert.equal(isValidCredField('pa\0ss'), false);
    assert.equal(isValidPassword('pa\nss'), false);
    assert.equal(isValidPassword('pa\rss'), false);
    assert.equal(isValidPassword('pa\0ss'), false);
  });
  it('akzeptiert Sonderzeichen und Umlaute im Passwort', () => {
    assert.equal(isValidPassword('pässwörd #1'), true);
  });
  it('Passwort darf nicht leer sein, Domain schon', () => {
    assert.equal(isValidPassword(''), false);
    assert.equal(isValidCredField(''), true);
  });
  it('lehnt / \\ ; @ und zu lange Felder ab', () => {
    for (const c of ['a/b', 'a\\b', 'a;b', 'a@b', 'a'.repeat(65), 5]) assert.equal(isValidCredField(c), false);
    assert.equal(isValidPassword('x'.repeat(255)), false);
    assert.equal(isValidPassword('x'.repeat(254)), true);
  });
  it('isValidCredField lehnt % , = und Randleerzeichen ab', () => {
    assert.equal(isValidCredField('a%b'), false);
    assert.equal(isValidCredField('a,b'), false);
    assert.equal(isValidCredField('a=b'), false);
    assert.equal(isValidCredField(' max'), false);
    assert.equal(isValidCredField('max '), false);
    assert.equal(isValidCredField('max'), true);
  });
  it('Längen zählen Bytes', () => {
    // isValidCredField: 64-Byte-Grenze (ä = 2 Bytes)
    assert.equal(isValidCredField('ä'.repeat(41)), false); // 82 Byte > 64
    assert.equal(isValidCredField('ä'.repeat(32)), true);  // 64 Byte = 64
    // isValidShare: 80-Byte-Grenze
    assert.equal(isValidShare('ä'.repeat(41)), false); // 82 Byte > 80
    assert.equal(isValidShare('ä'.repeat(40)), true);  // 80 Byte = 80
    // isValidPassword: 254-Byte-Grenze
    assert.equal(isValidPassword('ä'.repeat(128)), false); // 256 Byte > 254
    assert.equal(isValidPassword('ä'.repeat(127)), true);  // 254 Byte = 254
  });
});

describe('buildMountUrl', () => {
  it('kodiert Benutzer und Freigabe', () => {
    assert.equal(
      buildMountUrl({ host: 'nashome.local', share: 'Meine Fotos', user: 'max mustermann' }),
      'smb://max%20mustermann@nashome.local/Meine%20Fotos',
    );
  });
  it('lässt den Benutzer ohne Angabe weg', () => {
    assert.equal(buildMountUrl({ host: 'nashome.local', share: 'Filme' }), 'smb://nashome.local/Filme');
  });
  it('liefert ohne Freigabe die Server-URL', () => {
    assert.equal(buildMountUrl({ host: 'nashome.local', user: 'max' }), 'smb://max@nashome.local');
  });
});

describe('parseGvfsNames', () => {
  it('liest nur gültige smb-share-Einträge', () => {
    const a = 'smb-share:server=nashome.local,share=meine%20fotos';
    const b = 'smb-share:server=nas,share=x,user=max';
    assert.deepEqual(
      parseGvfsNames([a, b, 'sftp:host=a', 'smb-share:server=a,share=%ZZ']),
      [
        { host: 'nashome.local', share: 'meine fotos', entry: a },
        { host: 'nas', share: 'x', entry: b },
      ],
    );
  });
});

describe('gvfsDirFromEnv', () => {
  it('nutzt XDG_RUNTIME_DIR', () => {
    assert.equal(gvfsDirFromEnv({ XDG_RUNTIME_DIR: '/run/user/7' }), '/run/user/7/gvfs');
  });
  it('fällt auf /run/user/<uid> zurück', () => {
    assert.equal(gvfsDirFromEnv({}, 1000), '/run/user/1000/gvfs');
  });
});
