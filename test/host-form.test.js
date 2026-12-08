import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NEW_GROUP, SSH_OPTIONS, formFromHost, groupPayload, optionsFromForm } from '../ui/src/lib/hostForm.js';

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

describe('formFromHost', () => {
  const host = {
    alias: 'a',
    options: [
      { key: 'HostName', value: 'h' },
      { key: 'IdentityFile', value: '~/.ssh/k1' },
      { key: 'IdentitiesOnly', value: 'yes' },
      { key: 'ServerAliveInterval', value: '30' }
    ]
  };

  it('übernimmt Grundfelder und Schlüssel, der Rest bleibt in extra', () => {
    assert.deepEqual(formFromHost(host, ['k1']), {
      alias: 'a', hostName: 'h', user: '', port: '', identityFile: 'k1', remote: true, configOnly: false,
      extra: [{ key: 'IdentitiesOnly', value: 'yes' }, { key: 'ServerAliveInterval', value: '30' }]
    });
  });

  it('liefert remote aus dem Host, Standard true', () => {
    assert.equal(formFromHost({ alias: 'a', remote: false, options: [] }, []).remote, false);
    assert.equal(formFromHost({ alias: 'a', options: [] }, []).remote, true);
    assert.equal(formFromHost(null, []).remote, true);
  });

  it('liefert configOnly aus dem Host, Standard false', () => {
    assert.equal(formFromHost({ alias: 'a', configOnly: true, options: [] }, []).configOnly, true);
    assert.equal(formFromHost({ alias: 'a', options: [] }, []).configOnly, false);
    assert.equal(formFromHost(null, []).configOnly, false);
  });

  it('lässt einen fremden IdentityFile in extra', () => {
    const form = formFromHost({ alias: 'a', options: [{ key: 'IdentityFile', value: '/opt/keys/x' }] }, ['k1']);
    assert.equal(form.identityFile, '');
    assert.deepEqual(form.extra, [{ key: 'IdentityFile', value: '/opt/keys/x' }]);
  });

  it('lässt einen unbekannten Schlüsselnamen unter ~/.ssh in extra', () => {
    const form = formFromHost({ alias: 'a', options: [{ key: 'IdentityFile', value: '~/.ssh/weg' }] }, ['k1']);
    assert.equal(form.identityFile, '');
    assert.equal(form.extra.length, 1);
  });

  it('ohne Host entsteht ein leeres Formular', () => {
    assert.deepEqual(formFromHost(null, ['k1']), { alias: '', hostName: '', user: '', port: '', identityFile: '', remote: true, configOnly: false, extra: [] });
  });

  it('Rundreise über optionsFromForm ergibt dieselben Optionen', () => {
    const full = {
      alias: 'b',
      options: [
        { key: 'HostName', value: '1.2.3.4' },
        { key: 'User', value: 'git' },
        { key: 'Port', value: '2222' },
        { key: 'IdentityFile', value: '~/.ssh/k1' },
        { key: 'IdentitiesOnly', value: 'yes' },
        { key: 'ProxyJump', value: 'bastion' }
      ]
    };
    assert.deepEqual(optionsFromForm(formFromHost(full, ['k1'])), full.options);
  });
});

describe('SSH_OPTIONS', () => {
  it('ist sortiert und ohne Doppelte', () => {
    assert.deepEqual([...SSH_OPTIONS].sort(), SSH_OPTIONS);
    assert.equal(new Set(SSH_OPTIONS).size, SSH_OPTIONS.length);
    assert.equal(SSH_OPTIONS.length, 23);
  });
});

describe('IdentitiesOnly beim Bearbeiten', () => {
  const host = {
    alias: 'a',
    options: [{ key: 'IdentityFile', value: '~/.ssh/k1' }, { key: 'Port', value: '22' }, { key: 'HostName', value: 'h' }]
  };

  it('Rundreise ohne IdentitiesOnly bleibt ohne (addIdentitiesOnly: false)', () => {
    assert.deepEqual(optionsFromForm(formFromHost(host, ['k1']), { addIdentitiesOnly: false }), [
      { key: 'HostName', value: 'h' },
      { key: 'Port', value: '22' },
      { key: 'IdentityFile', value: '~/.ssh/k1' }
    ]);
  });

  it('Standardaufruf ergänzt IdentitiesOnly weiterhin', () => {
    const keys = optionsFromForm(formFromHost(host, ['k1'])).map((o) => o.key);
    assert.deepEqual(keys, ['HostName', 'Port', 'IdentityFile', 'IdentitiesOnly']);
  });
});
