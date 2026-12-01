import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readSetting, writeSetting } from '../ui/src/lib/settings.js';

function memoryStorage(entries = {}) {
  const m = new Map(Object.entries(entries));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null) };
}

describe('ui/src/lib/settings.js', () => {
  it('liest den neuen Schlüssel vor dem alten', () => {
    assert.equal(readSetting(memoryStorage({ 'hostdock.tab': 'neu', 'ssh-mounter.tab': 'alt' }), 'tab'), 'neu');
  });

  it('übernimmt den Wert aus ssh-mounter, solange es keinen neuen gibt', () => {
    assert.equal(readSetting(memoryStorage({ 'ssh-mounter.leftWidth': '320' }), 'leftWidth'), '320');
  });

  it('writeSetting schreibt neu und vergisst den alten Wert, auch beim Zurücksetzen', () => {
    const m = new Map([['ssh-mounter.leftWidth', '320']]);
    const storage = {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k)
    };
    writeSetting(storage, 'leftWidth', '400');
    assert.deepEqual([...m.entries()], [['hostdock.leftWidth', '400']]);
    m.set('ssh-mounter.leftWidth', '320');
    writeSetting(storage, 'leftWidth', null);
    assert.equal(readSetting(storage, 'leftWidth'), null);
  });

  it('liefert null ohne gespeicherten Wert', () => {
    assert.equal(readSetting(memoryStorage(), 'tab'), null);
  });
});
