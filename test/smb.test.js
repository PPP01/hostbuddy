import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createSmb, buildSmbView, buildSmbHosts, defaultProbe } from '../server/smb.js';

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
    await assert.rejects(e.smb.mount({ host: 'nashome.local', share: 'Filme' }), (x) => x.code === 'MOUNT_FAILED' && x.message === 'gio nicht gefunden');
    const u = setup({ probe: async () => false });
    await rejectsWith(u.smb.mount({ host: 'nashome.local', share: 'Filme' }), 'UNREACHABLE');
    assert.equal(u.state.calls.length, 0);
  });
  it('sonstiger Fehler: MOUNT_FAILED mit Text', async () => {
    const { smb } = setup({ runImpl: () => ({ code: 1, stdout: '', stderr: ' Fehler: kaputt \n' }) });
    await assert.rejects(smb.mount({ host: 'nashome.local', share: 'Filme' }), (e) => e.code === 'MOUNT_FAILED' && e.message === 'Fehler: kaputt');
  });
  it('Exit 0 ohne gvfs-Eintrag: MOUNT_FAILED', async () => {
    const { smb } = setup();
    await assert.rejects(
      smb.mount({ host: 'nashome.local', share: 'Filme' }),
      (e) => e.code === 'MOUNT_FAILED' && e.message === 'Freigabe erscheint nach dem Einhängen nicht im gvfs-Ordner.'
    );
  });
  it('Passwort aus stderr wird maskiert', async () => {
    const { smb } = setup({ runImpl: () => ({ code: 1, stdout: '', stderr: 'Fehler pw123' }) });
    await assert.rejects(
      smb.mount({ host: 'nashome.local', share: 'Filme', user: 'm', password: 'pw123' }),
      (e) => e.code === 'MOUNT_FAILED' && !e.message.includes('pw123')
    );
  });
  it('fehlgeschlagener Mount vergiftet die Warteschlange nicht', async () => {
    let n = 0;
    const { smb } = setup({ runImpl: (s) => (++n === 1 ? { code: 1, stdout: '', stderr: 'x' } : addFilme(s)) });
    await rejectsWith(smb.mount({ host: 'nashome.local', share: 'Filme' }), 'MOUNT_FAILED');
    assert.equal((await smb.mount({ host: 'nashome.local', share: 'Filme' })).share, 'filme');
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
      args: ['mount', '-u', `/g/${FILME}`],
      opts: { timeoutMs: 10000 }
    });
  });
  it('nutzt den gvfs-Pfad auch bei Mounts mit user= im Namen', async () => {
    const entry = 'smb-share:server=nashome.local,share=filme,user=max';
    const { smb, state } = setup({
      names: [entry],
      runImpl: (s) => { s.names.length = 0; return { code: 0, stdout: '', stderr: '' }; }
    });
    await smb.unmount({ host: 'nashome.local', share: 'Filme' });
    assert.deepEqual(state.calls[0].args, ['mount', '-u', `/g/${entry}`]);
  });
  it('Fehler, wenn noch eingehängt, und TIMEOUT', async () => {
    const a = setup({ names: [FILME], runImpl: () => ({ code: 1, stdout: '', stderr: 'busy' }) });
    await rejectsWith(a.smb.unmount({ host: 'nashome.local', share: 'Filme' }), 'MOUNT_FAILED');
    const b = setup({ names: [FILME], runImpl: () => ({ code: null, stdout: '', stderr: '', timedOut: true }) });
    await rejectsWith(b.smb.unmount({ host: 'nashome.local', share: 'Filme' }), 'TIMEOUT');
  });
});

describe('createSmb.isLoaded', () => {
  it('false ohne Laden, true danach (auch leere Liste), Schreibweise egal', async () => {
    const { smb } = setup({ runImpl: () => ({ code: 0, stdout: 'A\n', stderr: '' }) });
    assert.equal(smb.isLoaded('NasHome.local'), false);
    await smb.listShares({ host: 'nashome.local' });
    assert.equal(smb.isLoaded('NASHOME.local'), true);
    const empty = setup({ runImpl: () => ({ code: 0, stdout: '', stderr: '' }) });
    await empty.smb.listShares({ host: 'h' });
    assert.equal(empty.smb.isLoaded('h'), true);
  });
  it('buildSmbView liefert loaded; ohne vierten Parameter gilt cached(host).length > 0', () => {
    const servers = [{ host: 'nas', user: '', domain: '', favorites: [] }];
    const mounted = [{ host: 'nas', share: 'incoming', mountpoint: '/g' }];
    assert.equal(buildSmbView(servers, mounted, () => [], () => false).servers[0].loaded, false);
    assert.equal(buildSmbView(servers, mounted, () => [], () => true).servers[0].loaded, true);
    assert.equal(buildSmbView(servers, mounted, () => []).servers[0].loaded, false);
    assert.equal(buildSmbView(servers, [], () => ['A']).servers[0].loaded, true);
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
  it('ohne Passwort: list, Login-Schritt, list', async () => {
    let listCalls = 0;
    const { smb, state } = setup({
      runImpl: (s, cmd, args) => {
        if (args[0] === 'list') {
          listCalls += 1;
          return listCalls === 1
            ? { code: 2, stdout: '', stderr: 'nicht eingehängt' }
            : { code: 0, stdout: 'Filme\n', stderr: '' };
        }
        return { code: 0, stdout: 'Anmeldung erforderlich\nDomain [WORKGROUP]: Password: ', stderr: '' };
      }
    });
    const res = await smb.listShares({ host: 'nashome.local', user: 'max' });
    assert.deepEqual(res, ['Filme']);
    assert.deepEqual(state.calls.map((c) => c.args), [
      ['list', 'smb://max@nashome.local'],
      ['mount', 'smb://max@nashome.local'],
      ['list', 'smb://max@nashome.local']
    ]);
    assert.equal(state.calls[1].opts.timeoutMs, 20000);
  });
  it('Login-Schritt mit Marker: AUTH_REQUIRED, mit Passwort AUTH_FAILED ohne vorheriges list', async () => {
    const runImpl = (s, cmd, args) =>
      args[0] === 'list'
        ? { code: 2, stdout: '', stderr: 'nicht eingehängt' }
        : { code: 2, stdout: 'Anmeldung erforderlich\nDomain [WORKGROUP]: Password: ', stderr: '' };
    const a = setup({ runImpl });
    await rejectsWith(a.smb.listShares({ host: 'nashome.local' }), 'AUTH_REQUIRED');
    await rejectsWith(a.smb.listShares({ host: 'nashome.local', user: 'm', password: 'pw' }), 'AUTH_FAILED');
    const last = a.state.calls.slice(-1)[0];
    assert.equal(last.args[0], 'mount');
    assert.equal(last.opts.input, '\npw\n');
    assert.ok(!JSON.stringify(last.args).includes('pw'));
    assert.equal(last.opts.env, undefined);
    assert.equal(a.state.calls.slice(2).filter((c) => c.args[0] === 'list').length, 0);
  });
  it('Login-Schritt: Prompts bei Exit 0 sind Erfolg (richtiges Passwort), auch nach vorherigem Mount', async () => {
    const { smb, state } = setup({
      runImpl: (s, cmd, args) =>
        args[0] === 'list'
          ? { code: 0, stdout: 'Filme\n', stderr: '' }
          : { code: 0, stdout: 'Anmeldung erforderlich\nDomain [WORKGROUP]: Password: ', stderr: '' }
    });
    assert.deepEqual(await smb.listShares({ host: 'nashome.local', user: 'm', password: 'pw' }), ['Filme']);
    assert.deepEqual(state.calls.map((c) => c.args[0]), ['mount', 'list']);
  });
  it('Login-Schritt: Timeout → TIMEOUT, ENOENT → gio nicht gefunden', async () => {
    const t = setup({
      runImpl: (s, cmd, args) =>
        args[0] === 'list'
          ? { code: 2, stdout: '', stderr: 'nicht eingehängt' }
          : { code: null, stdout: '', stderr: '', timedOut: true }
    });
    await rejectsWith(t.smb.listShares({ host: 'nashome.local' }), 'TIMEOUT');
    const e = setup({
      runImpl: (s, cmd, args) =>
        args[0] === 'list'
          ? { code: 2, stdout: '', stderr: 'nicht eingehängt' }
          : { code: null, stdout: '', stderr: '', spawnError: 'ENOENT' }
    });
    await assert.rejects(e.smb.listShares({ host: 'nashome.local' }), (x) => x.code === 'MOUNT_FAILED' && x.message === 'gio nicht gefunden');
  });
  it('erstes gio list mit Timeout oder ENOENT scheitert sofort ohne Login-Schritt', async () => {
    const t = setup({ runImpl: () => ({ code: null, stdout: '', stderr: '', timedOut: true }) });
    await rejectsWith(t.smb.listShares({ host: 'nashome.local' }), 'TIMEOUT');
    assert.deepEqual(t.state.calls.map((c) => c.args[0]), ['list']);
    const e = setup({ runImpl: () => ({ code: null, stdout: '', stderr: '', spawnError: 'ENOENT' }) });
    await assert.rejects(e.smb.listShares({ host: 'nashome.local' }), (x) => x.code === 'MOUNT_FAILED' && x.message === 'gio nicht gefunden');
    assert.deepEqual(e.state.calls.map((c) => c.args[0]), ['list']);
  });
  it('mit Passwort: erst Login, dann list; zweites list scheitert → MOUNT_FAILED', async () => {
    const { smb, state } = setup({
      runImpl: (s, cmd, args) =>
        args[0] === 'list'
          ? { code: 2, stdout: '', stderr: 'Fehler pw123 kaputt' }
          : { code: 0, stdout: 'Anmeldung erforderlich\nDomain [WORKGROUP]: Password: ', stderr: '' }
    });
    await assert.rejects(
      smb.listShares({ host: 'nashome.local', user: 'm', password: 'pw123' }),
      (e) => e.code === 'MOUNT_FAILED' && !e.message.includes('pw123')
    );
    assert.deepEqual(state.calls.map((c) => c.args[0]), ['mount', 'list']);
  });
  it('liefert eine Kopie des Caches', async () => {
    const { smb } = setup({ runImpl: () => ({ code: 0, stdout: 'A\n', stderr: '' }) });
    const res = await smb.listShares({ host: 'h' });
    res.push('X');
    assert.deepEqual(smb.cachedShares('h'), ['A']);
  });
  it('UNREACHABLE und INVALID', async () => {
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

describe('buildSmbHosts', () => {
  it('liefert Server-Einträge mit Zähler, Schlüssel und Favoriten', () => {
    const hosts = buildSmbHosts(
      [
        { host: 'nas.local', user: 'max', domain: 'WG', favorites: ['Filme'] },
        { host: 'leer', user: '', domain: '', favorites: [] }
      ],
      [
        { host: 'NAS.local', share: 'a', mountpoint: '/g/a' },
        { host: 'nas.local', share: 'b', mountpoint: '/g/b' },
        { host: 'anderer', share: 'x', mountpoint: '/g/c' }
      ]
    );
    assert.deepEqual(hosts[0], {
      kind: 'smb-server', alias: 'smb:nas.local', host: 'nas.local', user: 'max', domain: 'WG',
      hostName: 'nas.local', mounted: true, mountedCount: 2, favorites: ['Filme']
    });
    assert.equal(hosts[1].user, undefined);
    assert.equal(hosts[1].mounted, false);
    assert.equal(hosts[1].mountedCount, 0);
  });

  it('toleriert fehlende Favoriten', () => {
    assert.deepEqual(buildSmbHosts([{ host: 'nas', user: '', domain: '' }], [])[0].favorites, []);
  });

  it('kopiert die Favoriten statt sie zu teilen', () => {
    const servers = [{ host: 'nas', user: '', domain: '', favorites: ['A'] }];
    buildSmbHosts(servers, [])[0].favorites.push('X');
    buildSmbView(servers, [], () => []).servers[0].favorites.push('Y');
    assert.deepEqual(servers[0].favorites, ['A']);
  });
});

describe('buildSmbView favorites', () => {
  it('reicht favorites je Server durch', () => {
    const view = buildSmbView([{ host: 'nas', user: '', domain: '', favorites: ['Filme'] }], [], () => []);
    assert.deepEqual(view.servers[0].favorites, ['Filme']);
  });
});
