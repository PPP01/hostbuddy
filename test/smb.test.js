import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createSmb, buildSmbView, defaultProbe } from '../server/smb.js';

const FILME = 'smb-share:server=nashome.local,share=filme';

function setup({ names = [], runImpl, probe = async () => true } = {}) {
  const state = { names: [...names], calls: [] };
  const run = async (cmd, args, opts) => {
    state.calls.push({ cmd, args, opts });
    return runImpl ? runImpl(state, cmd, args, opts) : { code: 0, stdout: '', stderr: '' };
  };
  const smb = createSmb({
    run,
    readGvfsDir: () => {
      if (state.throwEnoent) throw Object.assign(new Error('nope'), { code: 'ENOENT' });
      return state.names;
    },
    gvfsDir: '/g',
    probe
  });
  return { state, smb };
}

const addFilme = (state) => {
  state.names.push(FILME);
  return { code: 0, stdout: '', stderr: '' };
};

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (e) => e instanceof Error && e.code === code, code);
}

describe('createSmb.list', () => {
  it('listet nur smb-share-Einträge', () => {
    const { smb } = setup({ names: [FILME, 'sftp:host=x'] });
    assert.deepEqual(smb.list(), [
      { host: 'nashome.local', share: 'filme', mountpoint: `/g/${FILME}` }
    ]);
  });
  it('liefert [] bei fehlendem Ordner', () => {
    const { smb, state } = setup();
    state.throwEnoent = true;
    assert.deepEqual(smb.list(), []);
  });
  it('filtert ungültige dekodierte Namen', () => {
    const { smb } = setup({
      names: [
        'smb-share:server=nashome.local,share=a%0Ab',
        'smb-share:server=nashome.local,share=..',
        'smb-share:server=na%2Fshome,share=x',
        FILME
      ]
    });
    assert.deepEqual(smb.list().map((e) => e.share), ['filme']);
  });
});

describe('createSmb.mount', () => {
  it('hängt ohne Passwort ein', async () => {
    const { smb, state } = setup({ runImpl: (s) => addFilme(s) });
    const res = await smb.mount({ host: 'nashome.local', share: 'Filme', user: 'max' });
    assert.deepEqual(res, { host: 'nashome.local', share: 'filme', mountpoint: `/g/${FILME}` });
    assert.equal(state.calls.length, 1);
    assert.deepEqual(state.calls[0], {
      cmd: 'gio',
      args: ['mount', 'smb://max@nashome.local/Filme'],
      opts: { timeoutMs: 20000, input: '' }
    });
  });
  it('sendet Passwort nur über stdin (mit Benutzer)', async () => {
    const { smb, state } = setup({ runImpl: (s) => addFilme(s) });
    await smb.mount({ host: 'nashome.local', share: 'Filme', user: 'max', password: 'pass wort' });
    const c = state.calls[0];
    assert.equal(c.opts.input, '\npass wort\n');
    assert.ok(!JSON.stringify(c.args).includes('pass wort'));
    assert.equal(c.opts.env, undefined);
  });
  it('fragt ohne Benutzer zuerst nach User', async () => {
    const { smb, state } = setup({ runImpl: (s) => addFilme(s) });
    await smb.mount({ host: 'nashome.local', share: 'Filme', password: 'Geheim' });
    assert.equal(state.calls[0].opts.input, '\n\nGeheim\n');
    assert.ok(!JSON.stringify(state.calls[0].args).includes('Geheim'));
  });
  it('sendet Domain, wenn angegeben', async () => {
    const { smb, state } = setup({ runImpl: (s) => addFilme(s) });
    await smb.mount({ host: 'nashome.local', share: 'Filme', user: 'max', domain: 'WG', password: 'x' });
    assert.equal(state.calls[0].opts.input, 'WG\nx\n');
  });
  it('ruft run nicht auf, wenn schon eingehängt', async () => {
    const { smb, state } = setup({ names: [FILME] });
    const res = await smb.mount({ host: 'nashome.local', share: 'Filme' });
    assert.equal(res.share, 'filme');
    assert.equal(state.calls.length, 0);
  });
  it('wertet Erfolg über gvfs-Ordner, auch bei Exit-Code ≠ 0', async () => {
    const { smb } = setup({ runImpl: (s) => { addFilme(s); return { code: 1, stdout: '', stderr: 'x' }; } });
    const res = await smb.mount({ host: 'nashome.local', share: 'Filme' });
    assert.equal(res.share, 'filme');
  });
  it('AUTH_REQUIRED / AUTH_FAILED', async () => {
    const runImpl = () => ({ code: 2, stdout: 'Anmeldung erforderlich\nDomain [WORKGROUP]: ', stderr: '' });
    const { smb } = setup({ runImpl });
    await rejectsWith(smb.mount({ host: 'nashome.local', share: 'Filme' }), 'AUTH_REQUIRED');
    await rejectsWith(smb.mount({ host: 'nashome.local', share: 'Filme', password: 'x' }), 'AUTH_FAILED');
  });
  it('TIMEOUT, ENOENT, UNREACHABLE', async () => {
    const t = setup({ runImpl: () => ({ code: null, stdout: '', stderr: '', timedOut: true }) });
    await rejectsWith(t.smb.mount({ host: 'nashome.local', share: 'Filme' }), 'TIMEOUT');
    const e = setup({ runImpl: () => ({ code: null, stdout: '', stderr: '', spawnError: 'ENOENT' }) });
    await rejectsWith(e.smb.mount({ host: 'nashome.local', share: 'Filme' }), 'MOUNT_FAILED');
    const u = setup({ probe: async () => false });
    await rejectsWith(u.smb.mount({ host: 'nashome.local', share: 'Filme' }), 'UNREACHABLE');
    assert.equal(u.state.calls.length, 0);
  });
  it('sonstiger Fehler: MOUNT_FAILED mit Text', async () => {
    const { smb } = setup({ runImpl: () => ({ code: 1, stdout: '', stderr: ' Fehler: kaputt \n' }) });
    await assert.rejects(smb.mount({ host: 'nashome.local', share: 'Filme' }), (e) => e.code === 'MOUNT_FAILED' && e.message === 'Fehler: kaputt');
  });
  it('INVALID ohne run-Aufruf', async () => {
    const { smb, state } = setup();
    await rejectsWith(smb.mount({ host: 'nashome.local', share: 'Filme', password: 'a\nb' }), 'INVALID');
    await rejectsWith(smb.mount({ host: 'nashome.local', share: '../x' }), 'INVALID');
    await rejectsWith(smb.mount({ host: 'bad host', share: 'x' }), 'INVALID');
    await rejectsWith(smb.mount({ host: 'nashome.local', share: 'x', user: 'a@b' }), 'INVALID');
    assert.equal(state.calls.length, 0);
  });
  it('reiht Aufrufe je Freigabe seriell ein', async () => {
    const { smb, state } = setup({ runImpl: async (s) => { await new Promise((r) => setTimeout(r, 20)); return addFilme(s); } });
    const [a, b] = await Promise.all([
      smb.mount({ host: 'nashome.local', share: 'Filme' }),
      smb.mount({ host: 'NASHOME.local', share: 'filme' })
    ]);
    assert.equal(a.share, b.share);
    assert.equal(state.calls.length, 1);
  });
});

describe('createSmb.unmount', () => {
  it('NOT_MOUNTED ohne run', async () => {
    const { smb, state } = setup();
    await rejectsWith(smb.unmount({ host: 'nashome.local', share: 'Filme' }), 'NOT_MOUNTED');
    assert.equal(state.calls.length, 0);
  });
  it('hängt aus', async () => {
    const { smb, state } = setup({
      names: [FILME],
      runImpl: (s) => { s.names.length = 0; return { code: 0, stdout: '', stderr: '' }; }
    });
    await smb.unmount({ host: 'nashome.local', share: 'Filme' });
    assert.deepEqual(state.calls[0], {
      cmd: 'gio',
      args: ['mount', '-u', 'smb://nashome.local/Filme'],
      opts: { timeoutMs: 10000 }
    });
  });
  it('Fehler, wenn noch eingehängt, und TIMEOUT', async () => {
    const a = setup({ names: [FILME], runImpl: () => ({ code: 1, stdout: '', stderr: 'busy' }) });
    await rejectsWith(a.smb.unmount({ host: 'nashome.local', share: 'Filme' }), 'MOUNT_FAILED');
    const b = setup({ names: [FILME], runImpl: () => ({ code: null, stdout: '', stderr: '', timedOut: true }) });
    await rejectsWith(b.smb.unmount({ host: 'nashome.local', share: 'Filme' }), 'TIMEOUT');
  });
});

describe('createSmb.listShares', () => {
  it('filtert, sortiert und merkt', async () => {
    const { smb, state } = setup({
      runImpl: () => ({ code: 0, stdout: 'Meine Fotos\nFilme\nadmin$\nbad/name\n', stderr: '' })
    });
    assert.deepEqual(smb.cachedShares('nashome.local'), []);
    const res = await smb.listShares({ host: 'nashome.local' });
    assert.deepEqual(res, ['Filme', 'Meine Fotos']);
    assert.deepEqual(smb.cachedShares('nashome.local'), res);
    assert.deepEqual(state.calls[0].args, ['list', 'smb://nashome.local']);
    assert.equal(state.calls[0].opts.timeoutMs, 10000);
    await smb.listShares({ host: 'nashome.local', user: 'max' });
    assert.deepEqual(state.calls[1].args, ['list', 'smb://max@nashome.local']);
  });
  it('begrenzt auf 500', async () => {
    const out = Array.from({ length: 600 }, (_, i) => `s${i}`).join('\n');
    const { smb } = setup({ runImpl: () => ({ code: 0, stdout: out, stderr: '' }) });
    assert.equal((await smb.listShares({ host: 'h' })).length, 500);
  });
  it('Fehlerklassen und Passwort über stdin', async () => {
    const a = setup({ runImpl: () => ({ code: 2, stdout: 'Password: ', stderr: '' }) });
    await rejectsWith(a.smb.listShares({ host: 'nashome.local' }), 'AUTH_REQUIRED');
    await rejectsWith(a.smb.listShares({ host: 'nashome.local', user: 'm', password: 'pw' }), 'AUTH_FAILED');
    assert.equal(a.state.calls[1].opts.input, '\npw\n');
    assert.ok(!JSON.stringify(a.state.calls[1].args).includes('pw'));
    const u = setup({ probe: async () => false });
    await rejectsWith(u.smb.listShares({ host: 'nashome.local' }), 'UNREACHABLE');
    await rejectsWith(u.smb.listShares({ host: '-x' }), 'INVALID');
  });
});

describe('buildSmbView', () => {
  it('vereinigt gemerkte und eingehängte Freigaben', () => {
    const view = buildSmbView(
      [{ host: 'nashome.local', user: 'max', domain: '' }],
      [
        { host: 'NASHOME.local', share: 'filme', mountpoint: '/g/a' },
        { host: 'anderer', share: 'x', mountpoint: '/g/b' },
        { host: 'nashome.local', share: 'incoming', mountpoint: '/g/c' }
      ],
      () => ['Filme', 'Musik']
    );
    assert.equal(view.servers.length, 1);
    assert.deepEqual(view.servers[0].shares, [
      { name: 'Filme', mounted: true, mountpoint: '/g/a' },
      { name: 'incoming', mounted: true, mountpoint: '/g/c' },
      { name: 'Musik', mounted: false }
    ]);
    assert.equal(view.servers[0].user, 'max');
  });
});

describe('defaultProbe', () => {
  it('true gegen offenen, false gegen geschlossenen Port', async () => {
    const server = net.createServer((s) => s.destroy());
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    assert.equal(await defaultProbe('127.0.0.1', { port }), true);
    await new Promise((r) => server.close(r));
    assert.equal(await defaultProbe('127.0.0.1', { port, timeoutMs: 1000 }), false);
  });
});
