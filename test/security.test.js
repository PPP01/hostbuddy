import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createGuard } from '../server/security.js';

function makeRes() {
  const headers = {};
  return {
    statusCode: 0,
    headers,
    body: '',
    writeHead(status, hdrs = {}) {
      this.statusCode = status;
      for (const [k, v] of Object.entries(hdrs)) {
        headers[k.toLowerCase()] = v;
      }
    },
    end(chunk = '') {
      this.body += chunk;
    }
  };
}

describe('createGuard', () => {
  it('prüft Host, Cookie und mutierende Header', () => {
    const guard = createGuard({
      bootstrapToken: 'tok123',
      hostHeader: '127.0.0.1:4567',
      newSessionKey: () => 'sess-xyz'
    });

    assert.deepEqual(
      guard.check({ headers: { host: '127.0.0.1:4567', cookie: 'ssm=sess-xyz' } }, { mutating: false }),
      { ok: true, client: 'window' }
    );

    const badHost = guard.check({ headers: { host: '127.0.0.1:1', cookie: 'ssm=sess-xyz' } }, { mutating: false });
    assert.equal(badHost.ok, false);
    assert.equal(badHost.status, 403);

    const noCookie = guard.check({ headers: { host: '127.0.0.1:4567' } }, { mutating: false });
    assert.equal(noCookie.ok, false);
    assert.equal(noCookie.status, 401);

    const tokenAsCookie = guard.check(
      { headers: { host: '127.0.0.1:4567', cookie: 'ssm=tok123' } },
      { mutating: false }
    );
    assert.equal(tokenAsCookie.ok, false);
    assert.equal(tokenAsCookie.status, 401);

    const noSsm = guard.check(
      { headers: { host: '127.0.0.1:4567', cookie: 'ssm=sess-xyz', 'content-type': 'application/json' } },
      { mutating: true }
    );
    assert.equal(noSsm.ok, false);
    assert.equal(noSsm.status, 403);

    const badCt = guard.check(
      { headers: { host: '127.0.0.1:4567', cookie: 'ssm=sess-xyz', 'x-ssm': '1', 'content-type': 'text/plain' } },
      { mutating: true }
    );
    assert.equal(badCt.ok, false);
    assert.equal(badCt.status, 403);
  });

  it('tauscht Einmal-Token einmalig gegen Sitzungsschlüssel mit 200 und prüft Host', () => {
    let exchanged = 0;
    const guard = createGuard({
      bootstrapToken: 'tok-secret',
      hostHeader: '127.0.0.1:9999',
      onExchanged: () => { exchanged += 1; }
    });

    // GET /?t=... wird nicht als Anmeldung behandelt
    assert.equal(
      guard.exchange({ method: 'GET', url: '/?t=tok-secret', headers: { host: '127.0.0.1:9999' } }, makeRes(), ''),
      false
    );

    // Falscher Host beim Tausch -> 403, Token bleibt unverbraucht
    const resWrongHost = makeRes();
    assert.equal(
      guard.exchange({ method: 'POST', url: '/auth', headers: { host: 'evil.local:9999' } }, resWrongHost, 't=tok-secret'),
      true
    );
    assert.equal(resWrongHost.statusCode, 403);
    assert.equal(exchanged, 0);

    // Falsches Token -> 403
    const resWrongTok = makeRes();
    assert.equal(
      guard.exchange({ method: 'POST', url: '/auth', headers: { host: '127.0.0.1:9999' } }, resWrongTok, 't=falsch'),
      true
    );
    assert.equal(resWrongTok.statusCode, 403);

    // Richtiger Tausch -> 200, Set-Cookie mit HttpOnly & SameSite=Strict, Wert != Token
    const resOk = makeRes();
    assert.equal(
      guard.exchange({ method: 'POST', url: '/auth', headers: { host: '127.0.0.1:9999' } }, resOk, 't=tok-secret'),
      true
    );
    assert.equal(resOk.statusCode, 200);
    assert.equal(exchanged, 1);
    const setCookie = resOk.headers['set-cookie'];
    assert.ok(setCookie.includes('HttpOnly'));
    assert.ok(setCookie.includes('SameSite=Strict'));
    const cookiePair = setCookie.split(';')[0];
    assert.notEqual(cookiePair, 'ssm=tok-secret');

    assert.deepEqual(
      guard.check({ headers: { host: '127.0.0.1:9999', cookie: cookiePair } }, { mutating: false }),
      { ok: true, client: 'window' }
    );

    // Zweiter Tausch mit demselben Token -> 403
    const resReplay = makeRes();
    assert.equal(
      guard.exchange({ method: 'POST', url: '/auth', headers: { host: '127.0.0.1:9999' } }, resReplay, 't=tok-secret'),
      true
    );
    assert.equal(resReplay.statusCode, 403);
  });
});

describe('createGuard – Tokens und Client-Schlüssel', () => {
  const HOST = '127.0.0.1:7000';
  const KEY = 'k'.repeat(64);

  function tausch(guard, token) {
    const res = makeRes();
    guard.exchange({ method: 'POST', url: '/auth', headers: { host: HOST } }, res, `t=${token}`);
    return res.statusCode;
  }

  it('stellt mehrere Einmal-Tokens aus, jedes genau einmal gültig', () => {
    const eingelöst = [];
    const guard = createGuard({ hostHeader: HOST, onExchanged: (t) => eingelöst.push(t) });
    const a = guard.issueToken();
    const b = guard.issueToken();
    assert.match(a, /^[0-9a-f]{64}$/);
    assert.match(b, /^[0-9a-f]{64}$/);
    assert.notEqual(a, b);
    assert.equal(tausch(guard, b), 200);
    assert.equal(tausch(guard, a), 200);
    assert.equal(tausch(guard, a), 403);
    assert.deepEqual(eingelöst, [b, a]);
  });

  it('lehnt abgelaufene Tokens ab', () => {
    let jetzt = 1000;
    const guard = createGuard({ hostHeader: HOST, tokenTtlMs: 500, now: () => jetzt });
    const t = guard.issueToken();
    jetzt += 501;
    assert.equal(tausch(guard, t), 403);
  });

  it('akzeptiert den Client-Schlüssel als Zugang der Erweiterung', () => {
    const guard = createGuard({ hostHeader: HOST, clientKey: KEY });
    assert.deepEqual(guard.check({ headers: { host: HOST, 'x-ssm-key': KEY } }, { mutating: false }), {
      ok: true,
      client: 'tray'
    });
    assert.equal(guard.check({ headers: { host: HOST, 'x-ssm-key': 'falsch' } }, { mutating: false }).status, 401);
    assert.equal(guard.check({ headers: { host: 'evil:1', 'x-ssm-key': KEY } }, { mutating: false }).status, 403);
    assert.equal(
      guard.check({ headers: { host: HOST, 'x-ssm-key': KEY, 'content-type': 'application/json' } }, { mutating: true }).status,
      403
    );
    assert.deepEqual(
      guard.check(
        { headers: { host: HOST, 'x-ssm-key': KEY, 'x-ssm': '1', 'content-type': 'application/json' } },
        { mutating: true }
      ),
      { ok: true, client: 'tray' }
    );
  });

  it('ignoriert X-SSM-Key, wenn kein Client-Schlüssel gesetzt ist', () => {
    const guard = createGuard({ hostHeader: HOST });
    assert.equal(guard.check({ headers: { host: HOST, 'x-ssm-key': '' } }, { mutating: false }).status, 401);
    assert.equal(guard.check({ headers: { host: HOST, 'x-ssm-key': KEY } }, { mutating: false }).status, 401);
  });
});
