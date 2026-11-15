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

  it('schickt Favoriten, Ordnerbrowser und Öffnen mit Optionen', async () => {
    const calls = [];
    const api = createApi(async (url, init = {}) => {
      calls.push({ url, body: init.body, method: init.method });
      return new Response('{}', { status: 200 });
    });
    await api.setFavorite('a', '/srv', true);
    await api.browse('a', '/srv');
    await api.browse('a');
    await api.open('a', 'code', { path: '/srv', mode: 'add' });
    await api.open('a', 'terminal');
    assert.equal(calls[0].url, '/api/favorites');
    assert.equal(calls[0].body, '{"alias":"a","path":"/srv","favorite":true}');
    assert.equal(calls[1].url, '/api/browse');
    assert.equal(calls[1].body, '{"alias":"a","path":"/srv"}');
    assert.equal(calls[2].body, '{"alias":"a"}');
    assert.equal(calls[3].url, '/api/open');
    assert.equal(calls[3].body, '{"alias":"a","kind":"code","path":"/srv","mode":"add"}');
    assert.equal(calls[4].body, '{"alias":"a","kind":"terminal"}');
    assert.equal(typeof api.setDefaultPath, 'undefined');
  });
});
