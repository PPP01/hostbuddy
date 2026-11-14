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
});
