import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

// Svelte-Runes-Shim für node --test: $state gibt den Anfangswert zurück (Reaktivität nicht benötigt).
globalThis.$state = (v) => v;

const { createHostActions } = await import('../ui/src/lib/hostActions.svelte.js');
const { mountTarget } = await import('../ui/src/lib/mountTarget.js');
const { mountedItems, rowTarget } = await import('../ui/src/lib/viewModel.js');

function makeApi() {
  const calls = [];
  const api = {
    calls,
    smbUnmount: (host, share, opts) => { calls.push({ fn: 'smbUnmount', host, share, opts }); return Promise.resolve({}); },
    smbMount: (host, share, creds) => { calls.push({ fn: 'smbMount', host, share, creds }); return Promise.resolve({}); },
    setFavoriteLevel: (entry, level) => { calls.push({ fn: 'setFavoriteLevel', entry, level }); return Promise.resolve({}); },
    setPersistent: (entry, persistent) => { calls.push({ fn: 'setPersistent', entry, persistent }); return Promise.resolve(api.persistRes ?? { ok: true }); },
    smbOpen: (host, share, opts) => { calls.push({ fn: 'smbOpen', host, share, opts }); return Promise.resolve({}); },
    mount: (alias, creds) => { calls.push({ fn: 'mount', alias, creds }); return Promise.resolve({}); },
    unmount: (alias, lazy) => { calls.push({ fn: 'unmount', alias, lazy }); return Promise.resolve({}); },
    open: (alias, kind, opts) => { calls.push({ fn: 'open', alias, kind, opts }); return Promise.resolve({}); }
  };
  return api;
}

describe('createHostActions', () => {
  it('SMB unmount sendet kein lazy, lazyUnmount sendet lazy: true', async () => {
    const api = makeApi();
    const ha = createHostActions(api, () => Promise.resolve());

    await ha.run('nas/Filme', 'unmount');
    assert.equal(api.calls.length, 1);
    assert.equal(api.calls[0].fn, 'smbUnmount');
    assert.equal(api.calls[0].host, 'nas');
    assert.equal(api.calls[0].share, 'Filme');
    assert.equal(api.calls[0].opts, undefined);

    await ha.run('nas/Filme', 'lazyUnmount');
    assert.equal(api.calls.length, 2);
    assert.equal(api.calls[1].fn, 'smbUnmount');
    assert.deepEqual(api.calls[1].opts, { lazy: true });
  });

  it('favorite ruft setFavoriteLevel mit Eintrag und Stufe und lädt neu', async () => {
    const api = makeApi();
    let refreshed = 0;
    const ha = createHostActions(api, async () => { refreshed++; });
    const fhem = { alias: 'fhem', mounted: false, favorites: [], pinnedPaths: [], mounts: [] };
    const nasServer = { kind: 'smb-server', alias: 'smb:nas', host: 'nas', pinned: true };

    await ha.runAt(mountTarget(fhem, '/a'), 'favorite', { level: 1 });
    await ha.runAt(mountTarget(nasServer), 'favorite', { level: 0 });
    await ha.run('nas/Filme', 'favorite', { level: 2 });
    await ha.run('web1', 'favorite', { level: 1 });
    assert.deepEqual(api.calls, [
      { fn: 'setFavoriteLevel', entry: { kind: 'ssh', alias: 'fhem', path: '/a' }, level: 1 },
      { fn: 'setFavoriteLevel', entry: { kind: 'smb', host: 'nas' }, level: 0 },
      { fn: 'setFavoriteLevel', entry: { kind: 'smb', host: 'nas', share: 'Filme' }, level: 2 },
      { fn: 'setFavoriteLevel', entry: { kind: 'ssh', alias: 'web1' }, level: 1 }
    ]);
    assert.equal(refreshed, 4);
  });

  it('password-Aktion ruft onLogin mit mode store und macht keinen API-Aufruf', async () => {
    const api = makeApi();
    const logins = [];
    const smbServerHost = { kind: 'smb-server', alias: 'smb:nas', host: 'nas', user: 'max', domain: 'WORK', hasPassword: true };
    const sshHost = { alias: 'meinserver', hasPassword: false };
    const hosts = [smbServerHost, sshHost];
    const findHost = (alias) => hosts.find((h) => h.alias === alias);
    const ha = createHostActions(api, () => Promise.resolve(), { onLogin: (req) => logins.push(req), findHost });

    await ha.runAt(mountTarget(smbServerHost), 'password');
    assert.equal(api.calls.length, 0, 'Kein API-Aufruf bei password-Aktion');
    assert.equal(logins.length, 1);
    assert.deepEqual(logins[0], { kind: 'smb', mode: 'store', host: 'nas', user: 'max', domain: 'WORK', hasPassword: true });

    await ha.runAt(mountTarget(sshHost), 'password');
    assert.equal(api.calls.length, 0, 'Noch immer kein API-Aufruf');
    assert.equal(logins.length, 2);
    assert.deepEqual(logins[1], { kind: 'ssh', mode: 'store', alias: 'meinserver', hasPassword: false });

    // Ohne bekannten Eintrag kein Dialog.
    await ha.run('unbekannt', 'password');
    assert.equal(logins.length, 2);
  });

  it('SSH mount mit AUTH_REQUIRED ruft onLogin mit mode auth', async () => {
    const authErr = new Error('Anmeldung nötig');
    authErr.code = 'AUTH_REQUIRED';
    const api = { ...makeApi(), mount: () => Promise.reject(authErr) };
    api.calls = [];
    const logins = [];
    const ha = createHostActions(api, () => Promise.resolve(), { onLogin: (req) => logins.push(req) });

    await ha.run('meinserver', 'mount');
    assert.equal(logins.length, 1);
    assert.deepEqual(logins[0], { kind: 'ssh', mode: 'auth', alias: 'meinserver', error: 'Anmeldung nötig' });

    // AUTH_REQUIRED mit generischem Text → kein Fehler im Dialog
    const genericErr = new Error('Anmeldung erforderlich.');
    genericErr.code = 'AUTH_REQUIRED';
    const api3 = { ...makeApi(), mount: () => Promise.reject(genericErr) };
    const logins3 = [];
    const ha3 = createHostActions(api3, () => Promise.resolve(), { onLogin: (req) => logins3.push(req) });
    await ha3.run('meinserver', 'mount');
    assert.equal(logins3[0].error, '', 'generischer AUTH_REQUIRED-Text wird nicht als Fehler gezeigt');

    // AUTH_FAILED liefert die Fehlermeldung
    const failedErr = new Error('Passwort falsch');
    failedErr.code = 'AUTH_FAILED';
    const api2 = { ...makeApi(), mount: () => Promise.reject(failedErr) };
    const logins2 = [];
    const ha2 = createHostActions(api2, () => Promise.resolve(), { onLogin: (req) => logins2.push(req) });
    await ha2.run('meinserver', 'mount');
    assert.equal(logins2[0].error, 'Passwort falsch');
    assert.equal(logins2[0].mode, 'auth');
  });

  describe('persist', () => {
    it('persist setzt Markierung und hängt nicht eingehängte Einträge danach ein', async () => {
      const api = makeApi();
      let refreshed = 0;
      const ha = createHostActions(api, async () => { refreshed++; });
      await ha.run('docker1', 'persist', { persistent: true, mounted: false });
      assert.deepEqual(api.calls.map((c) => c.fn), ['setPersistent', 'mount']);
      assert.deepEqual(api.calls[0].entry, { kind: 'ssh', alias: 'docker1' });
      assert.equal(api.calls[0].persistent, true);
      assert.equal(api.calls[1].alias, 'docker1');
      assert.ok(refreshed >= 1);
      assert.equal(ha.stateFor('docker1').busy, false);

      const api2 = makeApi();
      const ha2 = createHostActions(api2, async () => {});
      await ha2.run('nas/Filme', 'persist', { persistent: true, mounted: false });
      assert.deepEqual(api2.calls.map((c) => c.fn), ['setPersistent', 'smbMount']);
      assert.deepEqual(api2.calls[0].entry, { kind: 'smb', host: 'nas', share: 'Filme' });
    });

    it('persist bei eingehängtem Eintrag hängt nicht ein und zeigt den Hinweis', async () => {
      const api = makeApi();
      api.persistRes = { ok: true, note: 'Hinweis A' };
      const ha = createHostActions(api, async () => {});
      await ha.run('docker1', 'persist', { persistent: true, mounted: true });
      assert.deepEqual(api.calls.map((c) => c.fn), ['setPersistent']);
      assert.equal(ha.stateFor('docker1').note, 'Hinweis A');
      assert.equal(ha.stateFor('docker1').busy, false);
    });

    it('Hinweis aus persist bleibt nach dem Mount stehen, ein eigener Mount-Hinweis ersetzt ihn', async () => {
      const api = makeApi();
      api.persistRes = { ok: true, note: 'Hinweis A' };
      const ha = createHostActions(api, async () => {});
      await ha.run('docker1', 'persist', { persistent: true, mounted: false });
      assert.equal(ha.stateFor('docker1').note, 'Hinweis A');

      const api2 = makeApi();
      api2.persistRes = { ok: true, note: 'Hinweis A' };
      api2.mount = () => Promise.resolve({ note: 'Hinweis B' });
      const ha2 = createHostActions(api2, async () => {});
      await ha2.run('docker1', 'persist', { persistent: true, mounted: false });
      assert.equal(ha2.stateFor('docker1').note, 'Hinweis B');
    });

    it('persist: false hängt nie ein und nie aus', async () => {
      const api = makeApi();
      const ha = createHostActions(api, async () => {});
      await ha.run('docker1', 'persist', { persistent: false, mounted: false });
      await ha.run('docker1', 'persist', { persistent: false, mounted: true });
      assert.deepEqual(api.calls.map((c) => c.fn), ['setPersistent', 'setPersistent']);
      assert.deepEqual(api.calls.map((c) => c.persistent), [false, false]);
    });

    it('Fehler bei setPersistent zeigt den Fehler und hängt nicht ein', async () => {
      const api = makeApi();
      api.setPersistent = () => Promise.reject(new Error('Dienst fehlt'));
      const ha = createHostActions(api, async () => {});
      await ha.run('docker1', 'persist', { persistent: true, mounted: false });
      assert.deepEqual(api.calls, []);
      assert.equal(ha.stateFor('docker1').error, 'Dienst fehlt');
      assert.equal(ha.stateFor('docker1').busy, false);
    });

    it('Anmeldebedarf nach persist öffnet den Dialog mit persistent: true', async () => {
      const authErr = new Error('Anmeldung erforderlich.');
      authErr.code = 'AUTH_REQUIRED';
      const api = makeApi();
      api.mount = () => Promise.reject(authErr);
      api.smbMount = () => Promise.reject(authErr);
      const logins = [];
      const ha = createHostActions(api, async () => {}, { onLogin: (req) => logins.push(req) });
      await ha.run('docker1', 'persist', { persistent: true, mounted: false });
      await ha.run('nas/Filme', 'persist', { persistent: true, mounted: false });
      assert.deepEqual(logins, [
        { kind: 'ssh', mode: 'auth', alias: 'docker1', error: '', persistent: true },
        { kind: 'smb', mode: 'auth', host: 'nas', share: 'Filme', error: '', persistent: true }
      ]);
      assert.equal(ha.stateFor('docker1').busy, false);
      // Normaler Mount ohne persistent trägt das Feld nicht
      await ha.run('docker1', 'mount');
      assert.equal('persistent' in logins[2], false);
    });
  });
});

describe('createHostActions mit path (Teilmounts)', () => {
  function makePathApi() {
    const calls = [];
    return {
      calls,
      mount: (alias, creds, path) => { calls.push({ fn: 'mount', alias, creds, path }); return Promise.resolve({}); },
      unmount: (alias, lazy, path) => { calls.push({ fn: 'unmount', alias, lazy, path }); return Promise.resolve({}); },
      setPersistent: (entry, persistent) => { calls.push({ fn: 'setPersistent', entry, persistent }); return Promise.resolve({ ok: true }); },
      open: (alias, kind, opts) => { calls.push({ fn: 'open', alias, kind, opts }); return Promise.resolve({}); }
    };
  }

  it('mount, unmount und lazyUnmount reichen path an die API', async () => {
    const api = makePathApi();
    const ha = createHostActions(api, () => Promise.resolve());
    await ha.run('fhem', 'mount', { path: '/opt/fhem' });
    await ha.run('fhem', 'unmount', { path: '/opt/fhem' });
    await ha.run('fhem', 'lazyUnmount', { path: '/opt/fhem' });
    await ha.run('fhem', 'mount');
    assert.deepEqual(api.calls, [
      { fn: 'mount', alias: 'fhem', creds: undefined, path: '/opt/fhem' },
      { fn: 'unmount', alias: 'fhem', lazy: false, path: '/opt/fhem' },
      { fn: 'unmount', alias: 'fhem', lazy: true, path: '/opt/fhem' },
      { fn: 'mount', alias: 'fhem', creds: undefined, path: undefined }
    ]);
  });

  it('persist mit path setzt den Ordner-Eintrag und hängt danach denselben Ordner ein', async () => {
    const api = makePathApi();
    const ha = createHostActions(api, () => Promise.resolve());
    await ha.run('fhem', 'persist', { path: '/opt/fhem', persistent: true, mounted: false });
    assert.deepEqual(api.calls, [
      { fn: 'setPersistent', entry: { kind: 'ssh', alias: 'fhem', path: '/opt/fhem' }, persistent: true },
      { fn: 'mount', alias: 'fhem', creds: undefined, path: '/opt/fhem' }
    ]);
    api.calls.length = 0;
    await ha.run('fhem', 'persist', { persistent: true, mounted: true });
    assert.deepEqual(api.calls, [{ fn: 'setPersistent', entry: { kind: 'ssh', alias: 'fhem' }, persistent: true }]);
  });

  it('ein Fehler beim Aushängen eines Ordners merkt den Pfad, damit Wiederholen und »Trotzdem lösen« den Ordner treffen', async () => {
    const api = makePathApi();
    api.unmount = () => Promise.reject(Object.assign(new Error('busy'), { code: 'BUSY' }));
    const ha = createHostActions(api, () => Promise.resolve());
    await ha.run('fhem', 'unmount', { path: '/opt/fhem' });
    assert.equal(ha.stateFor('fhem').error, 'busy');
    assert.equal(ha.stateFor('fhem').failedAction, 'unmount');
    assert.equal(ha.stateFor('fhem').failedPath, '/opt/fhem');
    await ha.run('fhem', 'unmount');
    assert.equal(ha.stateFor('fhem').failedAction, 'unmount');
    assert.equal(ha.stateFor('fhem').failedPath, '');
  });

  it('path »/« ist bei Ein-/Aushängen und Dauerhaft der ganze Host, beim Öffnen ein Ordner', async () => {
    const api = makePathApi();
    api.unmount = (alias, lazy, path) => {
      api.calls.push({ fn: 'unmount', alias, lazy, path });
      return Promise.reject(Object.assign(new Error('busy'), { code: 'BUSY' }));
    };
    const ha = createHostActions(api, () => Promise.resolve());
    await ha.run('fhem', 'mount', { path: '/' });
    await ha.run('fhem', 'unmount', { path: '/' });
    // Der Fehler gehört zum ganzen Host, nicht zu einem Ordner »/«.
    assert.equal(ha.stateFor('fhem').failedPath, '');
    assert.equal(ha.stateFor('fhem').failedAction, 'unmount');
    await ha.run('fhem', 'persist', { path: '/', persistent: true, mounted: true });
    await ha.run('fhem', 'remote', { path: '/' });
    assert.deepEqual(api.calls, [
      { fn: 'mount', alias: 'fhem', creds: undefined, path: undefined },
      { fn: 'unmount', alias: 'fhem', lazy: false, path: undefined },
      { fn: 'setPersistent', entry: { kind: 'ssh', alias: 'fhem' }, persistent: true },
      { fn: 'open', alias: 'fhem', kind: 'remote', opts: { path: '/', mode: undefined } }
    ]);
  });

  it('runAt führt die Aktion am Target aus: Alias plus roher Pfad', async () => {
    const api = makePathApi();
    api.setFavoriteLevel = (entry, level) => { api.calls.push({ fn: 'setFavoriteLevel', entry, level }); return Promise.resolve({}); };
    api.smbMount = (host, share) => { api.calls.push({ fn: 'smbMount', host, share }); return Promise.resolve({}); };
    const ha = createHostActions(api, () => Promise.resolve());
    const fhem = { alias: 'fhem', mounted: true, favorites: ['/opt/fhem'], mounts: [] };
    await ha.runAt(mountTarget(fhem, '/opt/fhem'), 'mount');
    await ha.runAt(mountTarget(fhem), 'unmount');
    await ha.runAt(mountTarget(fhem, '/'), 'unmount');
    await ha.runAt(mountTarget(fhem, '/'), 'remote');
    await ha.runAt(mountTarget(fhem, '/opt/fhem'), 'favorite', { level: 0 });
    await ha.runAt(mountTarget(fhem, '/opt/fhem'), 'persist', { persistent: false, mounted: false });
    await ha.runAt(mountTarget({ kind: 'smb', alias: 'nas/Filme', host: 'nas', share: 'Filme', mounted: false }), 'mount');
    assert.deepEqual(api.calls, [
      { fn: 'mount', alias: 'fhem', creds: undefined, path: '/opt/fhem' },
      { fn: 'unmount', alias: 'fhem', lazy: false, path: undefined },
      { fn: 'unmount', alias: 'fhem', lazy: false, path: undefined },
      { fn: 'open', alias: 'fhem', kind: 'remote', opts: { path: '/', mode: undefined } },
      { fn: 'setFavoriteLevel', entry: { kind: 'ssh', alias: 'fhem', path: '/opt/fhem' }, level: 0 },
      { fn: 'setPersistent', entry: { kind: 'ssh', alias: 'fhem', path: '/opt/fhem' }, persistent: false },
      { fn: 'smbMount', host: 'nas', share: 'Filme' }
    ]);
  });

  it('menuFor: Kontextmenü eines Ziels, jede Aktion läuft über runAt', async () => {
    const api = makePathApi();
    api.setFavoriteLevel = (entry, level) => { api.calls.push({ fn: 'setFavoriteLevel', entry, level }); return Promise.resolve({}); };
    const ha = createHostActions(api, () => Promise.resolve());
    const fhem = { alias: 'fhem', mounted: false, favorites: ['/srv'], mounts: [], persistentPaths: [] };
    const extra = [{ label: 'Aus Verlauf entfernen', onSelect: () => {} }];
    const items = ha.menuFor(mountTarget(fhem, '/srv'), extra);
    assert.deepEqual(items.map((i) => i.type ?? i.label), [
      'Remote', 'Terminal', 'separator',
      'Einhängen', 'Beim Login einhängen', 'Ziel ändern …', 'separator',
      'label', 'Nicht gemerkt', 'Favorit', 'Pinned', 'separator',
      'Aus Verlauf entfernen'
    ]);
    await items.find((i) => i.label === 'Einhängen').onSelect();
    await items.find((i) => i.label === 'Nicht gemerkt').onSelect();
    assert.deepEqual(api.calls, [
      { fn: 'mount', alias: 'fhem', creds: undefined, path: '/srv' },
      { fn: 'setFavoriteLevel', entry: { kind: 'ssh', alias: 'fhem', path: '/srv' }, level: 0 }
    ]);
    assert.deepEqual(ha.menuFor(mountTarget(fhem)).map((i) => i.type ?? i.label), [
      'Remote', 'Terminal', 'separator',
      'Einhängen', 'Beim Login einhängen', 'Ziel ändern …', 'separator',
      'Pinnen', 'separator',
      'Passwort …'
    ]);
  });

  it('menuFor sperrt bei unvollständiger SSH-Konfiguration nur Login, Ziel und Merken von SSH-Zielen', () => {
    let complete = false;
    const ha = createHostActions(makePathApi(), () => Promise.resolve(), { isConfigComplete: () => complete });
    const fhem = { alias: 'fhem', mounted: false, favorites: [], mounts: [], persistentPaths: [] };
    const share = { kind: 'smb', alias: 'nas/Filme', host: 'nas', share: 'Filme', mounted: false };
    const lockedLabels = (items) => items.filter((i) => i.disabled).map((i) => i.label);
    assert.deepEqual(lockedLabels(ha.menuFor(mountTarget(fhem))), ['Beim Login einhängen', 'Ziel ändern …', 'Pinnen']);
    assert.deepEqual(lockedLabels(ha.menuFor(mountTarget(fhem, '/srv'))), ['Beim Login einhängen', 'Ziel ändern …', 'Nicht gemerkt', 'Favorit', 'Pinned']);
    assert.deepEqual(lockedLabels(ha.menuFor(mountTarget(share))), []);
    // Gelesen wird beim Öffnen des Menüs, nicht beim Anlegen der Aktionen.
    complete = true;
    assert.deepEqual(lockedLabels(ha.menuFor(mountTarget(fhem))), []);
    // Ohne isConfigComplete gilt die Konfiguration als vollständig.
    const plain = createHostActions(makePathApi(), () => Promise.resolve());
    assert.deepEqual(lockedLabels(plain.menuFor(mountTarget(fhem))), []);
  });

  it('manageMenuFor: Verwaltungseinträge mit Sperre wie menuFor, Aktionen über runAt', async () => {
    let complete = false;
    const logins = [];
    const fhem = { alias: 'fhem', mounted: false, favorites: [], mounts: [], persistentPaths: [] };
    const ha = createHostActions(makePathApi(), () => Promise.resolve(), {
      isConfigComplete: () => complete,
      findHost: () => fhem,
      onLogin: (req) => logins.push(req)
    });
    const extra = [{ label: 'X', onSelect: () => {} }];
    const items = ha.manageMenuFor(mountTarget(fhem), extra);
    assert.deepEqual(items.map((i) => i.label), ['Passwort …', 'Ziel ändern …', 'X']);
    assert.deepEqual(items.filter((i) => i.disabled).map((i) => i.label), ['Ziel ändern …']);
    await items[0].onSelect();
    assert.deepEqual(logins, [{ mode: 'store', hasPassword: false, kind: 'ssh', alias: 'fhem' }]);
    complete = true;
    assert.deepEqual(ha.manageMenuFor(mountTarget(fhem)).filter((i) => i.disabled), []);
  });

  it('fehlende Anmeldung beim Einhängen eines Ordners öffnet den Dialog mit path', async () => {
    const api = makePathApi();
    api.mount = () => Promise.reject(Object.assign(new Error('Anmeldung erforderlich.'), { code: 'AUTH_REQUIRED' }));
    const logins = [];
    const ha = createHostActions(api, () => Promise.resolve(), { onLogin: (req) => logins.push(req) });
    await ha.run('fhem', 'mount', { path: '/opt/fhem' });
    assert.equal(logins.length, 1);
    assert.equal(logins[0].kind, 'ssh');
    assert.equal(logins[0].alias, 'fhem');
    assert.equal(logins[0].path, '/opt/fhem');
    assert.equal(logins[0].mode, 'auth');
  });
});

describe('visibleError', () => {
  const failing = (fn, message, code) => () => {
    fn();
    return Promise.reject(Object.assign(new Error(message), { code }));
  };

  function setup(hosts) {
    const calls = [];
    const api = {
      calls,
      mount: (alias, creds, path) => { calls.push({ fn: 'mount', alias, path }); return Promise.resolve({}); },
      unmount: (alias, lazy, path) => { calls.push({ fn: 'unmount', alias, lazy, path }); return Promise.resolve({}); },
      open: () => Promise.resolve({})
    };
    const findHost = (alias) => hosts.find((h) => h.alias.toLowerCase() === String(alias).toLowerCase());
    return { api, findHost };
  }

  it('Host-Fehler erscheint am Host, nicht an einem Ordner', async () => {
    const fhem = { alias: 'fhem', mounted: false, mounts: [] };
    const { api, findHost } = setup([fhem]);
    api.mount = failing(() => {}, 'Verbindung abgelehnt', 'MOUNT_FAILED');
    const ha = createHostActions(api, async () => {}, { findHost });
    assert.equal(ha.visibleError(mountTarget(fhem)), null);
    await ha.run('fhem', 'mount');
    assert.deepEqual(ha.visibleError(mountTarget(fhem)), { text: 'Verbindung abgelehnt', code: 'MOUNT_FAILED' });
    assert.equal(ha.visibleError(mountTarget(fhem, '/opt/fhem')), null);
    // Ruling 19: »/« ist ein Ordner und zeigt den Host-Fehler nicht, der steht im Kopf des Panels.
    assert.equal(ha.visibleError(mountTarget(fhem, '/')), null);
  });

  it('Ordner-Fehler erscheint am eigenen Ordner und am Host, nicht an anderen Ordnern', async () => {
    const fhem = { alias: 'fhem', mounted: false, mounts: [{ path: '/opt/fhem', mountpoint: '/m/x' }] };
    const { api, findHost } = setup([fhem]);
    api.unmount = failing(() => {}, 'busy', 'BUSY');
    const ha = createHostActions(api, async () => {}, { findHost });
    await ha.run('fhem', 'unmount', { path: '/opt/fhem' });
    const [row] = mountedItems([{ name: '', hosts: [fhem] }], []);
    assert.deepEqual(ha.visibleError(mountTarget(fhem, '/opt/fhem')), { text: 'busy', code: 'BUSY' });
    assert.deepEqual(ha.visibleError(rowTarget(row)), { text: 'busy', code: 'BUSY' });
    assert.equal(ha.visibleError(mountTarget(fhem, '/srv')), null);
    assert.deepEqual(ha.visibleError(mountTarget(fhem)), { text: 'busy', code: 'BUSY' });
    // Wiederholen und »Trotzdem lösen« lesen weiter Aktion und Pfad aus dem Zustand.
    assert.equal(ha.stateFor('fhem').failedAction, 'unmount');
    assert.equal(ha.stateFor('fhem').failedPath, '/opt/fhem');
  });

  it('Favoritenzeile: »/« zeigt keinen Host-Fehler, ein Ordner seinen eigenen', async () => {
    const fhem = { alias: 'fhem', mounted: false, mounts: [{ path: '/opt/fhem', mountpoint: '/m/x' }] };
    const { api, findHost } = setup([fhem]);
    api.mount = failing(() => {}, 'Verbindung abgelehnt', 'MOUNT_FAILED');
    api.unmount = failing(() => {}, 'busy', 'BUSY');
    const ha = createHostActions(api, async () => {}, { findHost });
    await ha.run('fhem', 'mount');
    assert.equal(ha.visibleError(mountTarget(fhem, '/')), null);
    assert.equal(ha.visibleError(mountTarget(fhem, '/opt/fhem')), null);
    await ha.run('fhem', 'unmount', { path: '/opt/fhem' });
    assert.deepEqual(ha.visibleError(mountTarget(fhem, '/opt/fhem')), { text: 'busy', code: 'BUSY' });
    assert.equal(ha.visibleError(mountTarget(fhem, '/')), null);
    assert.equal(ha.visibleError(mountTarget(fhem, '/srv')), null);
  });

  it('Review-Focus 3: Favorit »/« – Aushänge-Fehler steht am Host, Wiederholen trifft den Host, Öffnen »/«', async () => {
    const fhem = { alias: 'fhem', mounted: true, favorites: ['/'], mounts: [] };
    const { api, findHost } = setup([fhem]);
    const calls = [];
    api.unmount = (alias, lazy, path) => {
      calls.push(['unmount', alias, lazy, path]);
      return Promise.reject(Object.assign(new Error('target is busy'), { code: 'BUSY' }));
    };
    api.open = (alias, kind, opts) => { calls.push(['open', alias, kind, opts.path]); return Promise.resolve({}); };
    const ha = createHostActions(api, async () => { ha.discardStale(); }, { findHost });
    const root = mountTarget(fhem, '/');

    await ha.runAt(root, 'unmount');
    const busy = { text: 'target is busy', code: 'BUSY' };
    assert.deepEqual(ha.visibleError(mountTarget(fhem)), busy);
    assert.equal(ha.visibleError(root), null);
    // Der Host ist weiter eingehängt: der Fehler bleibt auch nach dem Neuladen der Ansicht stehen.
    ha.discardStale();
    assert.deepEqual(ha.visibleError(mountTarget(fhem)), busy);
    assert.equal(ha.visibleError(root), null);

    // Wie HostActions: »Erneut versuchen« und »Trotzdem lösen« nehmen den Pfad aus failedPath – hier keiner.
    const st = ha.stateFor('fhem');
    const retryOpts = st.failedPath ? { path: st.failedPath } : {};
    await ha.run('fhem', 'unmount', retryOpts);
    await ha.run('fhem', 'lazyUnmount', retryOpts);
    await ha.runAt(root, 'files');
    assert.deepEqual(calls, [
      ['unmount', 'fhem', false, undefined],
      ['unmount', 'fhem', false, undefined],
      ['unmount', 'fhem', true, undefined],
      ['open', 'fhem', 'files', '/']
    ]);
  });

  it('veralteter Aushänge-Fehler: sofort ausgeblendet, nach dem Neuladen einer Aktion verworfen', async () => {
    const fhem = { alias: 'fhem', mounted: true, mounts: [{ path: '/opt/fhem', mountpoint: '/m/x' }] };
    const nas = { alias: 'nas', mounted: true, mounts: [] };
    const web = { alias: 'web', mounted: false, mounts: [] };
    const hosts = [fhem, nas, web];
    const { api, findHost } = setup(hosts);
    let refreshes = 0;
    // Wie App: jedes Neuladen der Ansicht ruft danach discardStale.
    const ha = createHostActions(api, async () => { refreshes++; ha.discardStale(); }, { findHost });
    api.unmount = failing(() => {}, 'busy', 'BUSY');
    await ha.run('FHEM', 'unmount');
    await ha.run('nas', 'unmount', { path: '/x' });
    api.mount = failing(() => {}, 'kaputt', 'MOUNT_FAILED');
    await ha.run('web', 'mount');
    assert.equal(refreshes, 0);
    assert.deepEqual(ha.visibleError(mountTarget(fhem)), { text: 'busy', code: 'BUSY' });

    // Der Mount verschwindet von außen: der Fehler gilt nicht mehr und wird nicht mehr gezeigt.
    hosts[0] = { ...fhem, mounted: false };
    assert.equal(ha.visibleError(mountTarget(hosts[0])), null);
    // Der Ordner /x war nie eingehängt: auch am Host kein Fehler.
    assert.equal(ha.visibleError(mountTarget(nas)), null);
    assert.equal(ha.stateFor('fhem').error, 'busy');

    // Nächstes Neuladen nach einer Aktion: veraltete Aushänge-Fehler sind endgültig weg, andere Fehler bleiben.
    api.open = () => Promise.resolve({});
    await ha.run('other', 'terminal');
    assert.equal(refreshes, 1);
    assert.equal(ha.stateFor('fhem').error, '');
    assert.equal(ha.stateFor('fhem').failedAction, '');
    assert.equal(ha.stateFor('nas').error, '');
    assert.equal(ha.stateFor('web').error, 'kaputt');
    // Kommt der Mount zurück, taucht der alte Fehler nicht wieder auf.
    hosts[0] = { ...fhem, mounted: true };
    assert.equal(ha.visibleError(mountTarget(hosts[0])), null);
  });

  it('veralteter Aushänge-Fehler wird beim Neuladen der Ansicht ohne vorherige Aktion verworfen und kehrt nicht zurück', async () => {
    const fhem = { alias: 'fhem', mounted: true, mounts: [] };
    const hosts = [fhem];
    const { api, findHost } = setup(hosts);
    api.unmount = failing(() => {}, 'busy', 'BUSY');
    const ha = createHostActions(api, async () => {}, { findHost });
    await ha.run('fhem', 'unmount');
    // Von außen ausgehängt (z. B. auf der Kommandozeile), App lädt neu (Fokus, Anmeldung, …).
    hosts[0] = { ...fhem, mounted: false };
    ha.discardStale();
    assert.equal(ha.stateFor('fhem').error, '');
    assert.equal(ha.stateFor('fhem').failedAction, '');
    // Automount bringt den Mount zurück, bevor irgendeine Aktion lief: kein BUSY-Kasten mehr.
    hosts[0] = { ...fhem, mounted: true };
    ha.discardStale();
    assert.equal(ha.visibleError(mountTarget(hosts[0])), null);
  });

  it('discardStale lässt laufende Aktionen in Ruhe, auch die anderer Aliase', async () => {
    const fhem = { alias: 'fhem', mounted: true, mounts: [] };
    const web = { alias: 'web', mounted: false, mounts: [] };
    const hosts = [fhem, web];
    const { api, findHost } = setup(hosts);
    api.unmount = failing(() => {}, 'busy', 'BUSY');
    const ha = createHostActions(api, async () => {}, { findHost });
    await ha.run('fhem', 'unmount');
    hosts[0] = { ...fhem, mounted: false };
    let release;
    api.mount = () => new Promise((resolve) => { release = resolve; });
    const pending = ha.run('web', 'mount');
    assert.equal(ha.stateFor('web').busy, true);
    ha.discardStale();
    assert.equal(ha.stateFor('web').busy, true);
    assert.equal(ha.stateFor('fhem').failedAction, '');
    release({});
    await pending;
    assert.equal(ha.stateFor('web').busy, false);
  });

  it('ohne findHost bleibt ein Aushänge-Fehler sichtbar und wird nicht verworfen', async () => {
    const fhem = { alias: 'fhem', mounted: true, mounts: [] };
    const { api } = setup([fhem]);
    api.unmount = failing(() => {}, 'busy', 'BUSY');
    const ha = createHostActions(api, async () => {});
    await ha.run('fhem', 'unmount');
    ha.discardStale();
    assert.deepEqual(ha.visibleError(mountTarget({ ...fhem, mounted: false })), { text: 'busy', code: 'BUSY' });
    assert.equal(ha.stateFor('fhem').failedAction, 'unmount');
  });

  it('Kopf der Ordneransicht (panelHead) zeigt einen fehlgeschlagenen Ordner-Mount, die Ordnerzeile nicht', async () => {
    const fhem = { alias: 'fhem', mounted: false, mounts: [] };
    const { api, findHost } = setup([fhem]);
    api.mount = failing(() => {}, 'Host nicht erreichbar', 'MOUNT_FAILED');
    const ha = createHostActions(api, async () => {}, { findHost });
    await ha.run('fhem', 'mount', { path: '/opt/fhem' });
    const folder = mountTarget(fhem, '/opt/fhem');
    assert.deepEqual(ha.visibleError(folder, { panelHead: true }), { text: 'Host nicht erreichbar', code: 'MOUNT_FAILED' });
    // Als Zeile unter dem Host-Kopf bleibt der Ordner still; der Host-Kopf zeigt den Fehler wie bisher.
    assert.equal(ha.visibleError(folder), null);
    assert.deepEqual(ha.visibleError(mountTarget(fhem)), { text: 'Host nicht erreichbar', code: 'MOUNT_FAILED' });
  });

  it('panelHead übernimmt die Regel des Host-Kopfs: veralteter Aushänge-Fehler bleibt unsichtbar', async () => {
    const fhem = { alias: 'fhem', mounted: false, mounts: [{ path: '/opt/fhem', mountpoint: '/m/x' }] };
    const { api, findHost } = setup([fhem]);
    api.unmount = failing(() => {}, 'busy', 'BUSY');
    const ha = createHostActions(api, async () => {}, { findHost });
    await ha.run('fhem', 'unmount', { path: '/opt/fhem' });
    assert.deepEqual(ha.visibleError(mountTarget(fhem, '/opt/fhem'), { panelHead: true }), { text: 'busy', code: 'BUSY' });
    fhem.mounts = [];
    assert.equal(ha.visibleError(mountTarget(fhem, '/opt/fhem'), { panelHead: true }), null);
  });

  it('visibleNote: Host-Kopf und panelHead zeigen den Hinweis, Ordnerzeilen nicht', async () => {
    const fhem = { alias: 'fhem', mounted: true, mounts: [] };
    const { api, findHost } = setup([fhem]);
    api.open = () => Promise.resolve({ note: 'Ordner wurde auf dem Mount nicht gefunden.' });
    const ha = createHostActions(api, async () => {}, { findHost });
    await ha.run('fhem', 'files', { path: '/opt/fhem' });
    const folder = mountTarget(fhem, '/opt/fhem');
    assert.equal(ha.visibleNote(folder, { panelHead: true }), 'Ordner wurde auf dem Mount nicht gefunden.');
    assert.equal(ha.visibleNote(mountTarget(fhem)), 'Ordner wurde auf dem Mount nicht gefunden.');
    assert.equal(ha.visibleNote(folder), '');
  });
});

describe('dismiss', () => {
  const reject = (message, code) => () => Promise.reject(Object.assign(new Error(message), { code }));

  function setup(hosts) {
    const api = {
      mount: () => Promise.resolve({}),
      unmount: () => Promise.resolve({}),
      open: () => Promise.resolve({})
    };
    const findHost = (alias) => hosts.find((h) => h.alias.toLowerCase() === String(alias).toLowerCase());
    return { api, ha: createHostActions(api, async () => {}, { findHost }) };
  }

  it('schließt einen Host-Fehler', async () => {
    const fhem = { alias: 'fhem', mounted: false, mounts: [] };
    const { api, ha } = setup([fhem]);
    api.mount = reject('Verbindung abgelehnt', 'MOUNT_FAILED');
    await ha.run('fhem', 'mount');
    assert.notEqual(ha.visibleError(mountTarget(fhem)), null);
    ha.dismiss('fhem');
    assert.equal(ha.visibleError(mountTarget(fhem)), null);
    assert.equal(ha.stateFor('fhem').error, '');
  });

  it('schließt einen Ordnerfehler samt Wiederholen-Kontext', async () => {
    const fhem = { alias: 'fhem', mounted: false, mounts: [{ path: '/opt/fhem', mountpoint: '/m/x' }] };
    const { api, ha } = setup([fhem]);
    api.unmount = reject('busy', 'BUSY');
    await ha.run('fhem', 'unmount', { path: '/opt/fhem' });
    assert.notEqual(ha.visibleError(mountTarget(fhem, '/opt/fhem')), null);
    ha.dismiss('fhem');
    assert.equal(ha.visibleError(mountTarget(fhem, '/opt/fhem')), null);
    assert.equal(ha.visibleError(mountTarget(fhem)), null);
    assert.equal(ha.stateFor('fhem').failedAction, '');
    assert.equal(ha.stateFor('fhem').failedPath, '');
    // Der Mount besteht weiter; das Aufräumen veralteter Fehler darf den geschlossenen nicht zurückbringen.
    ha.discardStale();
    assert.equal(ha.visibleError(mountTarget(fhem, '/opt/fhem')), null);
    assert.equal(ha.visibleError(mountTarget(fhem)), null);
  });

  it('trifft den Alias unabhängig von der Schreibweise', async () => {
    const fhem = { alias: 'fhem', mounted: false, mounts: [] };
    const { api, ha } = setup([fhem]);
    api.mount = reject('Verbindung abgelehnt', 'MOUNT_FAILED');
    await ha.run('fhem', 'mount');
    ha.dismiss('FHEM');
    assert.equal(ha.visibleError(mountTarget(fhem)), null);
  });

  it('lässt den Fehler anderer Server stehen', async () => {
    const fhem = { alias: 'fhem', mounted: false, mounts: [] };
    const nas = { alias: 'nas', mounted: false, mounts: [] };
    const { api, ha } = setup([fhem, nas]);
    api.mount = reject('Verbindung abgelehnt', 'MOUNT_FAILED');
    await ha.run('fhem', 'mount');
    await ha.run('nas', 'mount');
    ha.dismiss('fhem');
    assert.equal(ha.visibleError(mountTarget(fhem)), null);
    assert.deepEqual(ha.visibleError(mountTarget(nas)), { text: 'Verbindung abgelehnt', code: 'MOUNT_FAILED' });
  });

  it('ein neuer Fehlschlag erscheint wieder', async () => {
    const fhem = { alias: 'fhem', mounted: false, mounts: [] };
    const { api, ha } = setup([fhem]);
    api.mount = reject('Verbindung abgelehnt', 'MOUNT_FAILED');
    await ha.run('fhem', 'mount');
    ha.dismiss('fhem');
    await ha.run('fhem', 'mount');
    assert.deepEqual(ha.visibleError(mountTarget(fhem)), { text: 'Verbindung abgelehnt', code: 'MOUNT_FAILED' });
  });

  it('ändert nichts ohne Fehler', async () => {
    const fhem = { alias: 'fhem', mounted: false, mounts: [] };
    const { ha } = setup([fhem]);
    await ha.run('fhem', 'mount');
    const before = { ...ha.stateFor('fhem') };
    ha.dismiss('fhem');
    assert.deepEqual({ ...ha.stateFor('fhem') }, before);
    // Ein unbekannter Server bekommt keinen eigenen Zustand.
    ha.dismiss('unbekannt');
    assert.equal(Object.isFrozen(ha.stateFor('unbekannt')), true);
  });
});

describe('Eigenes Mount-Ziel (#9)', () => {
  it('»target« öffnet den Dialog ohne API-Aufruf und ohne busy', async () => {
    const api = makeApi();
    const requests = [];
    const fhem = { alias: 'fhem', mounted: false, mounts: [] };
    const ha = createHostActions(api, () => Promise.resolve(), {
      findHost: () => fhem,
      findMountTarget: (entry) => (entry.path === '/opt/fhem' ? { target: '~/p/fhem', shared: true } : null),
      onEditTarget: (req) => requests.push(req)
    });
    await ha.run('fhem', 'target', { path: '/opt/fhem' });
    assert.equal(api.calls.length, 0);
    assert.equal(ha.stateFor('fhem').busy, false);
    assert.deepEqual(requests, [{
      entry: { kind: 'ssh', alias: 'fhem', path: '/opt/fhem' },
      label: 'fhem: /opt/fhem',
      current: { target: '~/p/fhem', shared: true },
      kind: 'ssh-folder',
      mounted: false,
      hasPassword: false
    }]);
  });

  it('mountTargetOf liefert das Ziel eines Eintrags oder null', () => {
    const ha = createHostActions(makeApi(), () => Promise.resolve(), {
      findMountTarget: (entry) => (entry.kind === 'smb' ? { target: '~/f', shared: false } : null)
    });
    assert.deepEqual(ha.mountTargetOf({ alias: 'nas/Filme' }), { target: '~/f', shared: false });
    assert.equal(ha.mountTargetOf({ alias: 'fhem', path: '/x' }), null);
    assert.equal(createHostActions(makeApi(), () => Promise.resolve()).mountTargetOf({ alias: 'fhem' }), null);
    // Basisverzeichnis (#8) für die Anzeige des Standard-Orts; ohne Angabe ~/mnt.
    assert.equal(ha.mountBase(), '~/mnt');
    assert.equal(createHostActions(makeApi(), () => Promise.resolve(), { mountBase: () => '~/netz' }).mountBase(), '~/netz');
  });
});
