import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { expandTarget, isFilledFolder, validateTarget, validateBase, entryLabel } from '../server/targets.js';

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
    assert.equal(msg('~/mnt'), 'Ziele im Basisverzeichnis (~/mnt) sind nicht erlaubt.');
    assert.equal(msg('~/mnt/x'), 'Ziele im Basisverzeichnis (~/mnt) sind nicht erlaubt.');
    // Review I-2: die Meldung nennt das tatsächliche Basisverzeichnis.
    assert.equal(validateTarget('~/netz/x', { home, base: '/home/u/netz' }).message, 'Ziele im Basisverzeichnis (~/netz) sind nicht erlaubt.');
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

describe('validateBase', () => {
  it('prüft das Basisverzeichnis wie ein Ziel, aber mit eigenen Meldungen und ohne ~/mnt-Sperre', () => {
    assert.deepEqual(validateBase('~/netz', { home }), { ok: true, path: '/home/u/netz', stored: '~/netz' });
    assert.equal(validateBase('~/mnt', { home }).ok, true);
    assert.equal(validateBase('/etc/x', { home }).message, 'Das Basisverzeichnis muss im Home-Verzeichnis liegen.');
    assert.equal(validateBase('~', { home }).message, 'Das Home-Verzeichnis selbst ist kein Basisverzeichnis.');
    assert.equal(validateBase('rel', { home }).message, 'Ungültiger Pfad.');
  });
});

describe('isFilledFolder', () => {
  it('erkennt Ordner mit Inhalt; leere, fehlende, Links und Mountpunkte zählen nicht', () => {
    const { home: dir, cleanup } = makeTempHome();
    try {
      const real = fs.realpathSync(dir);
      const at = (rel) => path.join(dir, rel);
      fs.mkdirSync(at('voll/sub'), { recursive: true });
      fs.mkdirSync(at('leer'));
      fs.writeFileSync(at('datei'), 'x');
      fs.symlinkSync(at('voll'), at('link'));
      fs.mkdirSync(at('mount'));
      fs.writeFileSync(at('mount/inhalt'), 'x');
      const mountpoints = new Set([path.join(real, 'mount')]);
      assert.equal(isFilledFolder(at('voll'), mountpoints), true);
      for (const rel of ['leer', 'fehlt', 'fehlt/tiefer', 'datei', 'link', 'mount']) {
        assert.equal(isFilledFolder(at(rel), mountpoints), false, rel);
      }
    } finally {
      cleanup();
    }
  });
});
