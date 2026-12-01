import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { expandTarget, validateTarget, entryLabel } from '../server/targets.js';

const home = '/home/u';
const base = '/home/u/mnt';

describe('expandTarget', () => {
  it('löst ~ auf und normalisiert', () => {
    assert.equal(expandTarget('~/projekte/ha/config', home), '/home/u/projekte/ha/config');
    assert.equal(expandTarget('/home/u/x/', home), '/home/u/x');
    assert.equal(expandTarget('~', home), '/home/u');
    assert.equal(expandTarget('/home/u//a/./b', home), '/home/u/a/b');
  });

  it('lehnt ungültige Eingaben ab', () => {
    for (const raw of ['', 'projekte', '~x', '/home/u/../etc', '/a\\b', '/a\nb', 42, null, undefined]) {
      assert.equal(expandTarget(raw, home), null, String(raw));
    }
  });
});

describe('validateTarget', () => {
  it('liefert absoluten Pfad und gespeicherte Form mit ~', () => {
    assert.deepEqual(validateTarget('~/projekte/ha/config', { home, base }), {
      ok: true,
      path: '/home/u/projekte/ha/config',
      stored: '~/projekte/ha/config'
    });
    assert.equal(validateTarget('/home/u/p', { home, base }).stored, '~/p');
    assert.equal(validateTarget('~/mntx', { home, base }).ok, true);
  });

  it('meldet Ziele außerhalb des Home, das Home selbst und ~/mnt', () => {
    const msg = (raw) => validateTarget(raw, { home, base }).message;
    assert.equal(msg('/etc/x'), 'Das Ziel muss im Home-Verzeichnis liegen.');
    assert.equal(msg('/home/user2/x'), 'Das Ziel muss im Home-Verzeichnis liegen.');
    assert.equal(msg('~'), 'Das Home-Verzeichnis selbst ist kein Ziel.');
    assert.equal(msg('/home/u'), 'Das Home-Verzeichnis selbst ist kein Ziel.');
    assert.equal(msg('~/mnt'), 'Ziele unter ~/mnt sind nicht erlaubt.');
    assert.equal(msg('~/mnt/x'), 'Ziele unter ~/mnt sind nicht erlaubt.');
    assert.equal(msg('relativ'), 'Ungültiger Pfad.');
    assert.equal(validateTarget('/etc/x', { home, base }).ok, false);
  });
});

describe('entryLabel', () => {
  it('beschriftet SSH-Hosts, SSH-Ordner und SMB-Freigaben', () => {
    assert.equal(entryLabel({ kind: 'ssh', alias: 'a' }), 'a');
    assert.equal(entryLabel({ kind: 'ssh', alias: 'a', path: '/p' }), 'a: /p');
    assert.equal(entryLabel({ kind: 'smb', host: 'nas', share: 'Filme' }), 'nas: /Filme');
  });
});
