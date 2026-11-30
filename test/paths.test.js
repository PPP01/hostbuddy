import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRemotePath, parseFolderPath } from '../server/paths.js';

describe('parseFolderPath', () => {
  it('bildet undefined und »/« auf Ganz-Host (undefined) ab', () => {
    assert.deepEqual(parseFolderPath(undefined), { ok: true, path: undefined });
    assert.deepEqual(parseFolderPath('/'), { ok: true, path: undefined });
  });

  it('normalisiert gültige Ordnerpfade', () => {
    assert.deepEqual(parseFolderPath('/opt/fhem/'), { ok: true, path: '/opt/fhem' });
  });

  it('lehnt leere, relative, unsichere und nicht-String-Pfade ab', () => {
    for (const bad of ['', 'rel', '/a/../b', 5, null]) {
      assert.deepEqual(parseFolderPath(bad), { ok: false }, String(bad));
    }
  });
});

describe('normalizeRemotePath', () => {
  it('bleibt unverändert: »/« ist ein echtes Verzeichnis', () => {
    assert.equal(normalizeRemotePath('/'), '/');
    assert.equal(normalizeRemotePath(''), '');
    assert.equal(normalizeRemotePath('rel'), null);
  });
});
