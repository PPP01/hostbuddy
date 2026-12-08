import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, createApi } from '../ui/src/lib/api.js';

describe('createApi', () => {
  it('sendet POST mit X-SSM und Content-Type, GET ohne X-SSM und wirft ApiError', async () => {
    const calls = [];
    const fakeFetch = async (url, init = {}) => {
      calls.push({ url, init });
      if (url === '/api/hosts') {
        return new Response(JSON.stringify({ groups: [], complete: true }), { status: 200 });
      }
      if (url === '/api/mount') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url === '/api/unmount') {
        return new Response(JSON.stringify({ error: 'busy', code: 'BUSY' }), { status: 409 });
      }
      return new Response('{}', { status: 200 });
    };

    const api = createApi(fakeFetch);

    await api.hosts();
    assert.equal(calls[0].url, '/api/hosts');
    assert.equal(calls[0].init.headers?.['X-SSM'], undefined);

    await api.mount('a');
    assert.equal(calls[1].url, '/api/mount');
    assert.equal(calls[1].init.method, 'POST');
    assert.equal(calls[1].init.body, '{"alias":"a"}');
    assert.equal(calls[1].init.headers['X-SSM'], '1');
    assert.equal(calls[1].init.headers['Content-Type'], 'application/json');

    await assert.rejects(
      () => api.unmount('a'),
      (err) => err instanceof ApiError && err.code === 'BUSY' && err.message === 'busy'
    );
  });

  it('schickt Einstellungen und Klappzustand per POST', async () => {
    const calls = [];
    const api = createApi(async (url, init = {}) => {
      calls.push({ url, init });
      return new Response('{}', { status: 200 });
    });
    await api.setSettings({ view: 'list' });
    assert.equal(calls[0].url, '/api/settings');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.body, '{"view":"list"}');
    assert.equal(calls[0].init.headers['X-SSM'], '1');
    await api.setGroupCollapsed('Home', true);
    assert.equal(calls[1].url, '/api/groups/collapse');
    assert.equal(calls[1].init.body, '{"name":"Home","collapsed":true}');
  });

  it('setLayout sendet groups an /api/layout', async () => {
    const calls = [];
    const api = createApi(async (url, init = {}) => {
      calls.push({ url, init });
      return new Response('{"ok":true}', { status: 200 });
    });
    const groups = [{ name: 'G', hosts: ['a'] }, { name: '', hosts: [] }];
    await api.setLayout(groups);
    assert.equal(calls[0].url, '/api/layout');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.body, JSON.stringify({ groups }));
    assert.equal(calls[0].init.headers['X-SSM'], '1');
  });

  it('schickt Ordnerbrowser und Öffnen mit Optionen', async () => {
    const calls = [];
    const api = createApi(async (url, init = {}) => {
      calls.push({ url, body: init.body, method: init.method });
      return new Response('{}', { status: 200 });
    });
    await api.browse('a', '/srv');
    await api.browse('a');
    await api.open('a', 'code', { path: '/srv', mode: 'add' });
    await api.open('a', 'terminal');
    assert.equal(calls[0].url, '/api/browse');
    assert.equal(calls[0].body, '{"alias":"a","path":"/srv"}');
    assert.equal(calls[1].body, '{"alias":"a"}');
    assert.equal(calls[2].url, '/api/open');
    assert.equal(calls[2].body, '{"alias":"a","kind":"code","path":"/srv","mode":"add"}');
    assert.equal(calls[3].body, '{"alias":"a","kind":"terminal"}');
    assert.equal(typeof api.setDefaultPath, 'undefined');
    for (const gone of ['setFavorite', 'setPinned', 'setPinnedOrder']) assert.equal(typeof api[gone], 'undefined', gone);
  });
});

describe('createApi SMB', () => {
  function recorder(respond = () => new Response('{}', { status: 200 })) {
    const calls = [];
    const fakeFetch = async (url, init = {}) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body });
      return respond(url);
    };
    return { calls, api: createApi(fakeFetch) };
  }

  it('smbMount sendet Zugangsdaten nur, wenn gesetzt', async () => {
    const { calls, api } = recorder();
    await api.smbMount('nas', 'Filme');
    assert.equal(calls[0].url, '/api/smb/mount');
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].body, '{"host":"nas","share":"Filme"}');
    await api.smbMount('nas', 'Filme', { password: 'x', user: 'm' });
    const body = JSON.parse(calls[1].body);
    assert.deepEqual(body, { host: 'nas', share: 'Filme', user: 'm', password: 'x' });
    await api.smbMount('nas', 'Filme', { user: '', domain: '', password: '' });
    assert.deepEqual(JSON.parse(calls[2].body), { host: 'nas', share: 'Filme', user: '', domain: '' });
  });

  it('setPersistent sendet POST /api/persistent mit entry und persistent', async () => {
    const { calls, api } = recorder();
    const entry = { kind: 'ssh', alias: 'docker1' };
    await api.setPersistent(entry, true);
    assert.equal(calls[0].url, '/api/persistent');
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].headers['X-SSM'], '1');
    assert.deepEqual(JSON.parse(calls[0].body), { entry, persistent: true });
    await api.setPersistent({ kind: 'smb', host: 'nas', share: 'Filme' }, false);
    assert.deepEqual(JSON.parse(calls[1].body), { entry: { kind: 'smb', host: 'nas', share: 'Filme' }, persistent: false });
  });

  it('setMountBase und retryMountBase senden an die Routen des Basisverzeichnisses', async () => {
    const { calls, api } = recorder();
    await api.setMountBase('~/netz');
    assert.equal(calls[0].url, '/api/mount-base');
    assert.deepEqual(JSON.parse(calls[0].body), { mountBase: '~/netz' });
    await api.retryMountBase();
    assert.equal(calls[1].url, '/api/mount-base/retry');
    assert.equal(calls[1].method, 'POST');
  });

  it('setTarget sendet POST /api/targets mit entry, target und shared', async () => {
    const { calls, api } = recorder();
    const entry = { kind: 'ssh', alias: 'fhem', path: '/opt/fhem' };
    await api.setTarget(entry, '~/p/fhem', true);
    assert.equal(calls[0].url, '/api/targets');
    assert.equal(calls[0].method, 'POST');
    assert.deepEqual(JSON.parse(calls[0].body), { entry, target: '~/p/fhem', shared: true, onAccess: null });
    await api.setTarget(entry, null, false);
    assert.deepEqual(JSON.parse(calls[1].body), { entry, target: null, shared: false, onAccess: null });
    const onAccess = { idleMinutes: 5, followSymlinks: true };
    await api.setTarget(entry, '~/p/fhem', true, onAccess);
    assert.deepEqual(JSON.parse(calls[2].body), { entry, target: '~/p/fhem', shared: true, onAccess });
  });

  it('ApiError trägt das Feld einer Ablehnung (field), ohne Feld fehlt es', async () => {
    const api = createApi(async () => ({ status: 400, json: async () => ({ error: 'x', code: 'INVALID', field: 'target' }) }));
    await assert.rejects(() => api.setTarget({ kind: 'ssh', alias: 'a' }, '/etc', false), (err) => err.field === 'target');
    await assert.rejects(
      () => createApi(async () => ({ status: 409, json: async () => ({ error: 'x', code: 'BUSY' }) })).hosts(),
      (err) => !('field' in err)
    );
  });

  it('ApiError trägt den Optionsindex einer Host-Ablehnung (option), auch 0', async () => {
    const api = createApi(async () => ({ status: 400, json: async () => ({ error: 'Ungültiger Port.', option: 0 }) }));
    await assert.rejects(() => api.addHost({ alias: 'a', options: [] }), (err) => err.option === 0);
    await assert.rejects(
      () => createApi(async () => ({ status: 409, json: async () => ({ error: 'x', code: 'BUSY' }) })).hosts(),
      (err) => !('option' in err)
    );
  });

  it('localDirs fragt Unterordner relativ zum Home ab', async () => {
    const calls = [];
    const api = createApi(async (url, init) => {
      calls.push({ url, body: init.body });
      return { status: 200, json: async () => ({ dirs: [] }) };
    });
    await api.localDirs('projekte');
    assert.deepEqual(calls, [{ url: '/api/local-dirs', body: JSON.stringify({ path: 'projekte' }) }]);
  });

  it('ApiError trägt die Unit einer FSTAB-Ablehnung', async () => {
    const api = createApi(async () => ({ status: 409, json: async () => ({ error: 'fstab', code: 'FSTAB', unit: 'home-p.automount' }) }));
    await assert.rejects(
      () => api.setTarget({ kind: 'ssh', alias: 'a' }, '~/p', false, { idleMinutes: 10, followSymlinks: false }),
      (err) => err instanceof ApiError && err.code === 'FSTAB' && err.unit === 'home-p.automount'
    );
    await assert.rejects(
      () => createApi(async () => ({ status: 409, json: async () => ({ error: 'x', code: 'BUSY' }) })).hosts(),
      (err) => !('unit' in err)
    );
  });

  it('setFavoriteLevel, setFavoritesOrder, deleteRecent und clearRecent senden an die Favoriten-Routen', async () => {
    const { calls, api } = recorder();
    const entry = { kind: 'smb', host: 'nas', share: 'Filme' };
    await api.setFavoriteLevel(entry, 2);
    assert.equal(calls[0].url, '/api/favorites');
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].headers['X-SSM'], '1');
    assert.deepEqual(JSON.parse(calls[0].body), { entry, level: 2 });
    await api.setFavoritesOrder([entry]);
    assert.equal(calls[1].url, '/api/favorites/order');
    assert.equal(calls[1].headers['X-SSM'], '1');
    assert.deepEqual(JSON.parse(calls[1].body), { entries: [entry] });
    await api.deleteRecent(entry);
    assert.equal(calls[2].url, '/api/recent/delete');
    assert.equal(calls[2].headers['X-SSM'], '1');
    assert.deepEqual(JSON.parse(calls[2].body), { entry });
    await api.clearRecent();
    assert.equal(calls[3].url, '/api/recent/delete');
    assert.deepEqual(JSON.parse(calls[3].body), { all: true });
  });

  it('smbOpen sendet kind und mode nur, wenn gesetzt', async () => {
    const { calls, api } = recorder();
    await api.smbOpen('nas', 'Filme', { kind: 'code', mode: 'add' });
    assert.equal(calls[0].url, '/api/smb/open');
    assert.deepEqual(JSON.parse(calls[0].body), { host: 'nas', share: 'Filme', kind: 'code', mode: 'add' });
    await api.smbOpen('nas', 'Filme');
    assert.deepEqual(JSON.parse(calls[1].body), { host: 'nas', share: 'Filme' });
  });

  it('die übrigen SMB-Methoden nutzen die Routen', async () => {
    const { calls, api } = recorder();
    await api.smb();
    await api.addSmbServer({ host: 'nas', user: 'max', domain: '' });
    await api.removeSmbServer('nas');
    await api.smbShares('nas');
    await api.smbUnmount('nas', 'Filme');
    await api.smbOpen('nas', 'Filme');
    assert.deepEqual(
      calls.map((c) => [c.method, c.url]),
      [
        ['GET', '/api/smb'],
        ['POST', '/api/smb/servers'],
        ['POST', '/api/smb/servers/delete'],
        ['POST', '/api/smb/shares'],
        ['POST', '/api/smb/unmount'],
        ['POST', '/api/smb/open']
      ]
    );
    assert.equal(calls[3].body, '{"host":"nas"}');
    assert.equal(calls[2].body, '{"host":"nas"}');
  });

  it('updateSmbServer sendet den Body unverändert an /api/smb/servers/update', async () => {
    const { calls, api } = recorder();
    const input = { host: 'nas', newHost: 'nas2', user: 'u', domain: '', group: 'Samba' };
    await api.updateSmbServer(input);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, '/api/smb/servers/update');
    assert.deepEqual(JSON.parse(calls[0].body), input);
  });

  it('addSmbServer sendet die Gruppe nur, wenn gesetzt', async () => {
    const { calls, api } = recorder();
    await api.addSmbServer({ host: 'n', newGroup: 'G' });
    await api.addSmbServer({ host: 'n', group: '' });
    assert.equal(calls[0].body, '{"host":"n","newGroup":"G"}');
    assert.equal(calls[1].body, '{"host":"n","group":""}');
  });

  it('401 mit AUTH_REQUIRED wirft ApiError mit code', async () => {
    const { api } = recorder(() => new Response(JSON.stringify({ error: 'Anmeldung nötig', code: 'AUTH_REQUIRED' }), { status: 401 }));
    await assert.rejects(
      () => api.smbShares('nas'),
      (err) => err instanceof ApiError && err.code === 'AUTH_REQUIRED'
    );
  });

  it('mount sendet password und save nur, wenn gesetzt, save als Boolean', async () => {
    const { calls, api } = recorder();
    await api.mount('a');
    assert.deepEqual(JSON.parse(calls[0].body), { alias: 'a' });
    await api.mount('a', { password: 'x', save: true });
    assert.deepEqual(JSON.parse(calls[1].body), { alias: 'a', password: 'x', save: true });
    await api.mount('a', { save: false });
    assert.deepEqual(JSON.parse(calls[2].body), { alias: 'a', save: false });
    await api.mount('a', {});
    assert.deepEqual(JSON.parse(calls[3].body), { alias: 'a' });
    await api.mount('a', { password: '' });
    assert.deepEqual(JSON.parse(calls[4].body), { alias: 'a' });
  });

  it('smbUnmount sendet lazy nur, wenn true', async () => {
    const { calls, api } = recorder();
    await api.smbUnmount('nas', 'Filme');
    assert.deepEqual(JSON.parse(calls[0].body), { host: 'nas', share: 'Filme' });
    await api.smbUnmount('nas', 'Filme', { lazy: true });
    assert.deepEqual(JSON.parse(calls[1].body), { host: 'nas', share: 'Filme', lazy: true });
    await api.smbUnmount('nas', 'Filme', {});
    assert.deepEqual(JSON.parse(calls[2].body), { host: 'nas', share: 'Filme' });
  });

  it('updateHost und deleteHost treffen die richtigen Routen mit dem erwarteten Body', async () => {
    const { calls, api } = recorder();
    await api.updateHost({ alias: 'a', newAlias: 'b', options: [{ key: 'Port', value: '22' }], group: 'G' });
    await api.deleteHost('b');
    assert.deepEqual(calls.map((c) => [c.method, c.url]), [
      ['POST', '/api/hosts/update'],
      ['POST', '/api/hosts/delete']
    ]);
    assert.deepEqual(JSON.parse(calls[0].body), { alias: 'a', newAlias: 'b', options: [{ key: 'Port', value: '22' }], group: 'G' });
    assert.deepEqual(JSON.parse(calls[1].body), { alias: 'b' });
  });

  it('setConfigOnly schickt Alias und Schalter an /api/hosts/config-only', async () => {
    const { calls, api } = recorder();
    await api.setConfigOnly('github.com', true);
    await api.setConfigOnly('github.com', false);
    assert.deepEqual(calls.map((c) => [c.method, c.url]), [['POST', '/api/hosts/config-only'], ['POST', '/api/hosts/config-only']]);
    assert.deepEqual(JSON.parse(calls[0].body), { alias: 'github.com', configOnly: true });
    assert.deepEqual(JSON.parse(calls[1].body), { alias: 'github.com', configOnly: false });
  });

  it('adoptHost schickt den Alias an /api/hosts/adopt', async () => {
    const { calls, api } = recorder();
    await api.adoptHost('gh.test');
    assert.deepEqual(calls.map((c) => [c.method, c.url]), [['POST', '/api/hosts/adopt']]);
    assert.deepEqual(JSON.parse(calls[0].body), { alias: 'gh.test' });
  });

  it('setSmbPassword, deleteSmbPassword, setHostPassword, deleteHostPassword treffen die richtigen Routen', async () => {
    const { calls, api } = recorder();
    await api.setSmbPassword({ host: 'nas', password: 'x', user: 'max', domain: 'WORK' });
    await api.deleteSmbPassword('nas');
    await api.setHostPassword('myhost', 'secret');
    await api.deleteHostPassword('myhost');
    assert.deepEqual(calls.map((c) => [c.method, c.url]), [
      ['POST', '/api/smb/password'],
      ['POST', '/api/smb/password/delete'],
      ['POST', '/api/hosts/password'],
      ['POST', '/api/hosts/password/delete']
    ]);
    assert.deepEqual(JSON.parse(calls[0].body), { host: 'nas', password: 'x', user: 'max', domain: 'WORK' });
    assert.deepEqual(JSON.parse(calls[1].body), { host: 'nas' });
    assert.deepEqual(JSON.parse(calls[2].body), { alias: 'myhost', password: 'secret' });
    assert.deepEqual(JSON.parse(calls[3].body), { alias: 'myhost' });
  });
});

describe('createApi mit path (Teilmounts)', () => {
  function capture() {
    const calls = [];
    const api = createApi(async (url, init = {}) => {
      calls.push({ url, body: init.body });
      return new Response('{}', { status: 200 });
    });
    return { api, calls };
  }

  it('mount und unmount senden path nur, wenn gesetzt', async () => {
    const { api, calls } = capture();
    await api.mount('fhem', undefined, '/opt/fhem');
    await api.mount('fhem');
    await api.unmount('fhem', true, '/opt/fhem');
    await api.unmount('fhem', false);
    assert.equal(calls[0].body, '{"alias":"fhem","path":"/opt/fhem"}');
    assert.equal(calls[1].body, '{"alias":"fhem"}');
    assert.equal(calls[2].body, '{"alias":"fhem","lazy":true,"path":"/opt/fhem"}');
    assert.equal(calls[3].body, '{"alias":"fhem"}');
  });
});
