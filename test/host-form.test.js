import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NEW_GROUP, groupPayload, optionsFromForm } from '../ui/src/lib/hostForm.js';

describe('groupPayload', () => {
  it('ohne Gruppe sendet group leer', () => {
    assert.deepEqual(groupPayload('', ''), { group: '' });
  });

  it('bestehende Gruppe ignoriert den Namen des Textfelds', () => {
    assert.deepEqual(groupPayload('Docker', 'x'), { group: 'Docker' });
  });

  it('neue Gruppe sendet den getrimmten Namen', () => {
    assert.deepEqual(groupPayload(NEW_GROUP, '  Labor '), { newGroup: 'Labor' });
  });
});

describe('optionsFromForm', () => {
  it('lässt leere Grundfelder und Zeilen ohne Schlüssel weg und ergänzt IdentitiesOnly', () => {
    assert.deepEqual(
      optionsFromForm({ alias: 'a', hostName: 'h', user: '', port: '', identityFile: 'k1', extra: [{ key: '', value: 'x' }] }),
      [
        { key: 'HostName', value: 'h' },
        { key: 'IdentityFile', value: '~/.ssh/k1' },
        { key: 'IdentitiesOnly', value: 'yes' }
      ]
    );
  });

  it('hält die Reihenfolge HostName, User, Port, IdentityFile, dann extra ein', () => {
    assert.deepEqual(
      optionsFromForm({
        hostName: ' 1.2.3.4 ', user: ' git ', port: 2222, identityFile: 'k',
        extra: [{ key: 'identitiesonly', value: 'no' }, { key: 'ProxyJump', value: 'bastion' }]
      }),
      [
        { key: 'HostName', value: '1.2.3.4' },
        { key: 'User', value: 'git' },
        { key: 'Port', value: '2222' },
        { key: 'IdentityFile', value: '~/.ssh/k' },
        { key: 'identitiesonly', value: 'no' },
        { key: 'ProxyJump', value: 'bastion' }
      ]
    );
  });

  it('ohne extra und ohne Schlüssel bleibt nur, was gesetzt ist', () => {
    assert.deepEqual(optionsFromForm({ hostName: '', user: 'u', port: '', identityFile: '' }), [{ key: 'User', value: 'u' }]);
  });
});
