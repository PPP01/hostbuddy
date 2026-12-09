import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { loadState } from '../server/state.js';
import { resolveStoredPassword } from '../server/credentials.js';
import { classifyError, createRunMemory, main, runAutomount } from '../server/automount.js';
import { onAccessName } from '../server/onAccess.js';

const NOW = new Date('2026-11-28T10:00:00.000Z');

function coded(code, message = 'Fehler', extra = {}) {
  return Object.assign(new Error(message), { code }, extra);
}

function makeEnv(overrides = {}) {
  const sshMounted = overrides.sshMounted ?? [];
  const smbMounted = overrides.smbMounted ?? [];
  const notifications = [];
  const logs = [];
  const mountCalls = [];
  const smbCalls = [];
  const secretCalls = [];
  let saved = null;
  const memoryStore = overrides.memory ?? { firstRunAt: null, notified: [] };
  const state = overrides.state ?? {
    persistent: [{ kind: 'ssh', alias: 'alpha' }],
    passwords: [],
    smb: []
  };
  const deps = {
    loadState: overrides.loadState ?? (() => state),
    loadHosts: () => ({ hosts: overrides.hosts ?? [{ alias: 'alpha' }, { alias: 'passwort' }], complete: true }),
    mounts: {
      list: () => sshMounted,
      mount: overrides.mount ?? (async (alias, opts) => {
        mountCalls.push({ alias, opts });
        return { alias };
      })
    },
    smb: {
      list: () => smbMounted,
      mount: overrides.smbMount ?? (async (args) => {
        smbCalls.push(args);
        return { host: args.host, share: args.share };
      })
    },
    secrets: {
      get: overrides.secretsGet ?? (async (arg) => {
        secretCalls.push(arg);
        return 'geheim';
      })
    },
    notify: async (text) => { notifications.push(text); },
    memory: {
      load: () => ({ firstRunAt: memoryStore.firstRunAt, notified: [...memoryStore.notified] }),
      save: (m) => { saved = m; memoryStore.firstRunAt = m.firstRunAt; memoryStore.notified = [...m.notified]; }
    },
    now: overrides.now ?? (() => NOW),
    log: (line) => logs.push(line)
  };
  return { deps, notifications, logs, mountCalls, smbCalls, secretCalls, memoryStore, getSaved: () => saved };
}

describe('resolveStoredPassword', () => {
  it('Schlüsselbund-Fehler mit Code: AUTH_REQUIRED mit keyringCode', async () => {
    const secrets = { get: async () => { throw coded('TIMEOUT'); } };
    await assert.rejects(
      resolveStoredPassword('ssh', 'alpha', {}, { passwords: ['alpha'] }, secrets),
      (err) => err.code === 'AUTH_REQUIRED' && err.keyringCode === 'TIMEOUT' && err.message === 'Schlüsselbund nicht erreichbar.'
    );
  });

  it('Schlüsselbund-Fehler ohne Code: keyringCode KEYRING_FAILED', async () => {
    const secrets = { get: async () => { throw new Error('kaputt'); } };
    await assert.rejects(
      resolveStoredPassword('ssh', 'alpha', {}, { passwords: ['alpha'] }, secrets),
      (err) => err.code === 'AUTH_REQUIRED' && err.keyringCode === 'KEYRING_FAILED'
    );
  });

  it('ohne Merkzeichen: none, ohne secrets.get', async () => {
    let called = false;
    const secrets = { get: async () => { called = true; return 'x'; } };
    const res = await resolveStoredPassword('ssh', 'alpha', {}, { passwords: [] }, secrets);
    assert.equal(res.source, 'none');
    assert.equal(res.password, undefined);
    assert.equal(called, false);
  });

  it('Body-Passwort hat Vorrang', async () => {
    const res = await resolveStoredPassword('ssh', 'alpha', { password: 'p' }, { passwords: [] }, {});
    assert.deepEqual(res, { password: 'p', source: 'body' });
  });
});

describe('classifyError', () => {
  it('dauerhafte Codes', () => {
    for (const code of ['INVALID', 'INVALID_ALIAS', 'UNKNOWN_HOST', 'UNKNOWN_SERVER', 'AUTH_FAILED', 'NOT_INSTALLED']) {
      assert.equal(classifyError(coded(code)), 'permanent', code);
    }
  });
  it('R5: ein als permanent markierter Zielfehler ist dauerhaft, gewöhnliches MOUNT_FAILED nicht', () => {
    assert.equal(classifyError(coded('MOUNT_FAILED', 'Ziel ist nicht leer: /x', { permanent: true })), 'permanent');
    assert.equal(classifyError(coded('MOUNT_FAILED')), 'transient');
  });
  it('AUTH_REQUIRED ohne keyringCode ist dauerhaft, mit TIMEOUT/KEYRING_FAILED vorübergehend, NO_KEYRING dauerhaft', () => {
    assert.equal(classifyError(coded('AUTH_REQUIRED')), 'permanent');
    assert.equal(classifyError(coded('AUTH_REQUIRED', 'x', { keyringCode: 'TIMEOUT' })), 'transient');
    assert.equal(classifyError(coded('AUTH_REQUIRED', 'x', { keyringCode: 'KEYRING_FAILED' })), 'transient');
    assert.equal(classifyError(coded('AUTH_REQUIRED', 'x', { keyringCode: 'NO_KEYRING' })), 'permanent');
  });
  it('unbekannter Host-Schlüssel ist über seinen Code dauerhaft, nicht über den Meldungstext', () => {
    assert.equal(classifyError(coded('HOSTKEY_UNKNOWN', 'egal')), 'permanent');
    assert.equal(classifyError(coded('MOUNT_FAILED', 'Host-Schlüssel unbekannt: bitte verbinden')), 'transient');
    assert.equal(classifyError(coded('MOUNT_FAILED', 'irgendwas')), 'transient');
  });
  it('Rest ist vorübergehend', () => {
    assert.equal(classifyError(coded('TIMEOUT')), 'transient');
    assert.equal(classifyError(coded('UNREACHABLE')), 'transient');
    assert.equal(classifyError(new Error('x')), 'transient');
    assert.equal(classifyError(null), 'transient');
  });
});

describe('runAutomount', () => {
  it('hängt einen dauerhaften Eintrag mit eigenem Ziel dort ein (#9)', async () => {
    const env = makeEnv({
      state: {
        persistent: [{ kind: 'ssh', alias: 'alpha', path: '/opt/app' }],
        targets: [{ kind: 'ssh', alias: 'alpha', path: '/opt/app', target: '~/projekte/app', shared: true }],
        passwords: [],
        smb: []
      }
    });
    env.deps.home = '/home/u';
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 0);
    assert.deepEqual(env.mountCalls, [{ alias: 'alpha', opts: { path: '/opt/app', target: { path: '/home/u/projekte/app', shared: true } } }]);
  });

  it('überspringt eingehängte, hängt fehlende ein, Exit 0', async () => {
    const env = makeEnv({
      state: { persistent: [{ kind: 'ssh', alias: 'alpha' }, { kind: 'ssh', alias: 'passwort' }], passwords: [], smb: [] },
      sshMounted: [{ alias: 'alpha' }]
    });
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 0);
    assert.deepEqual(res.results.map((r) => [r.key, r.status]), [['ssh:alpha', 'skipped'], ['ssh:passwort', 'mounted']]);
    assert.deepEqual(env.mountCalls, [{ alias: 'passwort', opts: undefined }]);
    assert.equal(env.notifications.length, 0);
  });

  it('überspringt Hosts mit »Nur Konfiguration« still (#18)', async () => {
    const env = makeEnv({
      state: {
        persistent: [{ kind: 'ssh', alias: 'alpha' }, { kind: 'ssh', alias: 'alpha', path: '/opt' }, { kind: 'ssh', alias: 'passwort' }],
        configOnly: ['alpha'],
        passwords: [],
        smb: []
      }
    });
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 0);
    assert.deepEqual(res.results.map((r) => [r.key, r.status]), [['ssh:passwort', 'mounted']]);
    assert.deepEqual(env.mountCalls, [{ alias: 'passwort', opts: undefined }]);
    assert.equal(env.notifications.length, 0);
  });

  it('hängt SMB-Freigaben ein und überspringt eingehängte', async () => {
    const env = makeEnv({
      state: {
        persistent: [{ kind: 'smb', host: 'nas', share: 'a' }, { kind: 'smb', host: 'nas', share: 'b' }],
        passwords: [],
        smb: [{ host: 'nas', user: 'u', domain: 'd' }]
      },
      smbMounted: [{ host: 'NAS', share: 'A' }]
    });
    const res = await runAutomount(env.deps);
    assert.deepEqual(res.results.map((r) => r.status), ['skipped', 'mounted']);
    assert.deepEqual(env.smbCalls, [{ host: 'nas', share: 'b', user: 'u', domain: 'd', password: undefined }]);
    assert.equal(res.results[1].label, 'nas: /b');
  });

  it('nutzt das Passwort aus dem Schlüsselbund, wenn das Merkzeichen gesetzt ist', async () => {
    const env = makeEnv({
      state: { persistent: [{ kind: 'ssh', alias: 'passwort' }], passwords: ['passwort'], smb: [] }
    });
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 0);
    assert.deepEqual(env.mountCalls, [{ alias: 'passwort', opts: { password: 'geheim' } }]);
    assert.deepEqual(env.secretCalls, [{ kind: 'ssh', host: 'passwort' }]);
  });

  it('dauerhafter Fehler: Benachrichtigung, Exit 0', async () => {
    const env = makeEnv({ mount: async () => { throw coded('AUTH_FAILED', 'Anmeldung fehlgeschlagen'); } });
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 0);
    assert.equal(res.results[0].status, 'failed');
    assert.equal(res.results[0].kind, 'permanent');
    assert.deepEqual(env.notifications, ['alpha: Anmeldung fehlgeschlagen']);
  });

  it('AUTH_FAILED mit Passwort aus dem Schlüsselbund nennt abgelehntes Passwort', async () => {
    const env = makeEnv({
      state: { persistent: [{ kind: 'ssh', alias: 'passwort' }], passwords: ['passwort'], smb: [] },
      mount: async () => { throw coded('AUTH_FAILED', 'Anmeldung fehlgeschlagen'); }
    });
    await runAutomount(env.deps);
    assert.deepEqual(env.notifications, ['passwort: Gespeichertes Passwort wurde abgelehnt.']);
  });

  it('AUTH_REQUIRED ohne Schlüsselbund-Fehler: Hinweis auf »Passwort…«', async () => {
    const env = makeEnv({ mount: async () => { throw coded('AUTH_REQUIRED', 'x'); } });
    await runAutomount(env.deps);
    assert.deepEqual(env.notifications, ['alpha: Anmeldung erforderlich – Passwort in der App über »Passwort…« speichern.']);
  });

  it('vorübergehender Fehler: keine Benachrichtigung, Exit 1', async () => {
    const env = makeEnv({ mount: async () => { throw coded('UNREACHABLE', 'weg'); } });
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 1);
    assert.equal(res.results[0].kind, 'transient');
    assert.equal(env.notifications.length, 0);
    assert.deepEqual(env.memoryStore.notified, []);
    assert.equal(env.memoryStore.firstRunAt, NOW.toISOString());
  });

  it('Schlüsselbund noch nicht bereit ist vorübergehend', async () => {
    const env = makeEnv({
      state: { persistent: [{ kind: 'ssh', alias: 'passwort' }], passwords: ['passwort'], smb: [] },
      secretsGet: async () => { throw coded('TIMEOUT'); }
    });
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 1);
    assert.equal(env.notifications.length, 0);
    assert.equal(env.mountCalls.length, 0);
  });

  it('NO_KEYRING ist dauerhaft', async () => {
    const env = makeEnv({
      state: { persistent: [{ kind: 'ssh', alias: 'passwort' }], passwords: ['passwort'], smb: [] },
      secretsGet: async () => { throw coded('NO_KEYRING'); }
    });
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 0);
    assert.equal(res.results[0].kind, 'permanent');
    assert.equal(env.notifications.length, 1);
  });

  it('meldet jeden Eintrag je Sitzung nur einmal über mehrere Läufe', async () => {
    const env = makeEnv({ mount: async () => { throw coded('AUTH_FAILED', 'Anmeldung fehlgeschlagen'); } });
    await runAutomount(env.deps);
    await runAutomount(env.deps);
    assert.equal(env.notifications.length, 1);
    assert.deepEqual(env.memoryStore.notified, ['ssh:alpha']);
  });

  it('nach 5 Minuten gelten vorübergehende Fehler als endgültig', async () => {
    const env = makeEnv({
      mount: async () => { throw coded('UNREACHABLE', 'Zeitüberschreitung'); },
      memory: { firstRunAt: new Date(NOW.getTime() - 301000).toISOString(), notified: [] }
    });
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 0);
    assert.deepEqual(env.notifications, ['alpha: nicht erreichbar (Zeitüberschreitung).']);
  });

  it('speichert das Gedächtnis vor dem ersten Einhängen', async () => {
    const env = makeEnv();
    const events = [];
    const origSave = env.deps.memory.save;
    env.deps.memory.save = (m) => { events.push(['save', m.firstRunAt]); origSave(m); };
    env.deps.mounts.mount = async (alias) => { events.push(['mount', alias]); return { alias }; };
    await runAutomount(env.deps);
    assert.deepEqual(events[0], ['save', NOW.toISOString()]);
    assert.equal(events[1][0], 'mount');
  });

  it('speichert nach jeder Meldung sofort', async () => {
    const env = makeEnv({ mount: async () => { throw coded('AUTH_FAILED', 'abgelehnt'); } });
    const snapshots = [];
    const origSave = env.deps.memory.save;
    env.deps.memory.save = (m) => { snapshots.push([...m.notified]); origSave(m); };
    await runAutomount(env.deps);
    assert.deepEqual(snapshots[0], []);
    assert.deepEqual(snapshots[1], ['ssh:alpha']);
  });

  it('nach der Frist werden bereits gemeldete Einträge nicht erneut versucht', async () => {
    const env = makeEnv({
      state: { persistent: [{ kind: 'ssh', alias: 'alpha' }, { kind: 'ssh', alias: 'passwort' }], passwords: [], smb: [] },
      mount: async () => { throw coded('UNREACHABLE', 'Zeitüberschreitung'); },
      memory: { firstRunAt: new Date(NOW.getTime() - 301000).toISOString(), notified: ['ssh:alpha'] }
    });
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 0);
    assert.deepEqual(res.results.map((r) => r.key), ['ssh:passwort']);
    assert.equal(env.notifications.length, 1);
  });

  it('ungültiges firstRunAt zählt wie fehlendes', async () => {
    const env = makeEnv({
      mount: async () => { throw coded('UNREACHABLE', 'Zeitüberschreitung'); },
      memory: { firstRunAt: 'kaputt', notified: [] }
    });
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 1);
    assert.equal(env.notifications.length, 0);
    assert.equal(env.memoryStore.firstRunAt, NOW.toISOString());
  });

  it('Mount, der zwischen Prüfung und Einhängen entstand, zählt als eingehängt', async () => {
    const env = makeEnv({ mount: async (alias) => ({ alias, mountpoint: '/x' }) });
    const res = await runAutomount(env.deps);
    assert.equal(res.results[0].status, 'mounted');
    assert.equal(res.exitCode, 0);
  });

  it('unbekannter Alias und unbekannter SMB-Server sind dauerhaft', async () => {
    const env = makeEnv({
      state: {
        persistent: [{ kind: 'ssh', alias: 'fremd' }, { kind: 'smb', host: 'unbekannt', share: 's' }],
        passwords: [],
        smb: []
      }
    });
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 0);
    assert.deepEqual(res.results.map((r) => r.kind), ['permanent', 'permanent']);
    assert.equal(env.notifications.length, 2);
    assert.equal(env.mountCalls.length, 0);
    assert.equal(env.smbCalls.length, 0);
  });

  it('kaputter oder leerer Zustand: Exit 0 ohne Benachrichtigung', async () => {
    const broken = makeEnv({ loadState: () => { throw new Error('kaputt'); } });
    assert.deepEqual(await runAutomount(broken.deps), { exitCode: 0, results: [] });
    assert.equal(broken.notifications.length, 0);
    const empty = makeEnv({ state: { persistent: [], passwords: [], smb: [] } });
    assert.deepEqual(await runAutomount(empty.deps), { exitCode: 0, results: [] });
    assert.equal(empty.notifications.length, 0);
  });

  it('kein Passwort in log() und notify()', async () => {
    const env = makeEnv({
      state: { persistent: [{ kind: 'ssh', alias: 'passwort' }, { kind: 'ssh', alias: 'alpha' }], passwords: ['passwort', 'alpha'], smb: [] },
      mount: async (alias, opts) => {
        if (alias === 'passwort') throw coded('AUTH_FAILED', `Fehler mit ${opts.password}`);
        return { alias };
      }
    });
    const res = await runAutomount(env.deps);
    const all = [...env.logs, ...env.notifications, JSON.stringify(res)].join('\n');
    assert.ok(!all.includes('geheim'), all);
    assert.ok(env.logs.length >= 2);
  });
});

describe('createRunMemory', () => {
  it('Datei 0600, Ordner 0700, Rundreise', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const dir = path.join(home, 'rt', 'hostbuddy');
      const mem = createRunMemory(dir);
      assert.deepEqual(mem.load(), { firstRunAt: null, notified: [] });
      mem.save({ firstRunAt: 'T', notified: ['ssh:a'] });
      assert.deepEqual(mem.load(), { firstRunAt: 'T', notified: ['ssh:a'] });
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(path.join(dir, 'automount.json')).mode & 0o777, 0o600);
    } finally {
      cleanup();
    }
  });

  it('null-Verzeichnis ist No-Op, kaputte Datei liefert Leerwerte', () => {
    const mem = createRunMemory(null);
    mem.save({ firstRunAt: 'T', notified: ['x'] });
    assert.deepEqual(mem.load(), { firstRunAt: null, notified: [] });
    const { home, cleanup } = makeTempHome();
    try {
      fs.writeFileSync(path.join(home, 'automount.json'), '{kaputt', 'utf8');
      assert.deepEqual(createRunMemory(home).load(), { firstRunAt: null, notified: [] });
    } finally {
      cleanup();
    }
  });
});

describe('Zustandsdatei', () => {
  it('schreibt nicht in eine gültige state.json', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const statePath = path.join(home, 'state.json');
      fs.writeFileSync(statePath, JSON.stringify({ persistent: [{ kind: 'ssh', alias: 'alpha' }] }), 'utf8');
      const before = fs.readFileSync(statePath, 'utf8');
      const mtime = fs.statSync(statePath).mtimeMs;
      const env = makeEnv();
      env.deps.loadState = () => loadState(statePath);
      const res = await runAutomount(env.deps);
      assert.equal(res.results[0].status, 'mounted');
      assert.equal(fs.readFileSync(statePath, 'utf8'), before);
      assert.equal(fs.statSync(statePath).mtimeMs, mtime);
      assert.deepEqual(fs.readdirSync(home), ['state.json']);
    } finally {
      cleanup();
    }
  });
});

describe('runAutomount mit Ordner-Einträgen (Teilmounts)', () => {
  const folderState = (extra = {}) => ({
    persistent: [{ kind: 'ssh', alias: 'alpha', path: '/opt/a' }],
    passwords: [],
    smb: [],
    ...extra
  });

  it('hängt einen fehlenden Teilmount mit path ein und bezeichnet ihn als »alias: /pfad«', async () => {
    const env = makeEnv({ state: folderState() });
    const res = await runAutomount(env.deps);
    assert.deepEqual(env.mountCalls, [{ alias: 'alpha', opts: { path: '/opt/a' } }]);
    assert.equal(res.results[0].status, 'mounted');
    assert.equal(res.results[0].label, 'alpha: /opt/a');
    assert.equal(res.results[0].key, 'ssh:alpha:/opt/a');
  });

  it('hängt den Teilmount auch ein, wenn nur der Ganz-Host eingehängt ist', async () => {
    const env = makeEnv({
      state: folderState(),
      sshMounted: [{ alias: 'alpha', remotePath: '/', mountpoint: '/m/alpha', partial: false }]
    });
    const res = await runAutomount(env.deps);
    assert.equal(res.results[0].status, 'mounted');
  });

  it('überspringt einen schon eingehängten Teilmount', async () => {
    const env = makeEnv({
      state: folderState(),
      sshMounted: [{ alias: 'alpha', remotePath: '/opt/a', mountpoint: '/m/alpha.opt-a', partial: true }]
    });
    const res = await runAutomount(env.deps);
    assert.equal(res.results[0].status, 'skipped');
    assert.equal(env.mountCalls.length, 0);
  });

  it('Eintrag zu unbekanntem Alias scheitert dauerhaft wie beim Host', async () => {
    const env = makeEnv({ state: { persistent: [{ kind: 'ssh', alias: 'weg', path: '/x' }], passwords: [], smb: [] } });
    const res = await runAutomount(env.deps);
    assert.equal(res.results[0].status, 'failed');
    assert.equal(res.results[0].kind, 'permanent');
    assert.equal(res.results[0].label, 'weg: /x');
  });

  it('Ganz-Host- und Teilmount-Eintrag desselben Hosts sind unabhängig', async () => {
    const persistent = [{ kind: 'ssh', alias: 'alpha' }, { kind: 'ssh', alias: 'alpha', path: '/opt/a' }];
    const wholeMounted = makeEnv({
      state: { persistent, passwords: [], smb: [] },
      sshMounted: [{ alias: 'alpha', remotePath: '/', mountpoint: '/m/alpha', partial: false }]
    });
    const r1 = await runAutomount(wholeMounted.deps);
    assert.deepEqual(r1.results.map((r) => [r.key, r.status]), [['ssh:alpha', 'skipped'], ['ssh:alpha:/opt/a', 'mounted']]);
    assert.deepEqual(wholeMounted.mountCalls, [{ alias: 'alpha', opts: { path: '/opt/a' } }]);

    const partMounted = makeEnv({
      state: { persistent, passwords: [], smb: [] },
      sshMounted: [{ alias: 'alpha', remotePath: '/opt/a', mountpoint: '/m/alpha.opt-a', partial: true }]
    });
    const r2 = await runAutomount(partMounted.deps);
    assert.deepEqual(r2.results.map((r) => [r.key, r.status]), [['ssh:alpha', 'mounted'], ['ssh:alpha:/opt/a', 'skipped']]);
    assert.deepEqual(partMounted.mountCalls, [{ alias: 'alpha', opts: undefined }]);
  });

  it('unbekannter Host heißt wie in der App »Unbekannter Host.«', async () => {
    const env = makeEnv({ state: { persistent: [{ kind: 'ssh', alias: 'weg' }], passwords: [], smb: [] } });
    const res = await runAutomount(env.deps);
    assert.equal(res.results[0].message, 'Unbekannter Host.');
    assert.deepEqual(env.notifications, ['weg: Unbekannter Host.']);
  });

  it('übergibt das Schlüsselbund-Passwort zusammen mit path', async () => {
    const env = makeEnv({
      state: { persistent: [{ kind: 'ssh', alias: 'passwort', path: '/opt/a' }], passwords: ['passwort'], smb: [] }
    });
    await runAutomount(env.deps);
    assert.deepEqual(env.mountCalls, [{ alias: 'passwort', opts: { password: 'geheim', path: '/opt/a' } }]);
  });
});

describe('runAutomount: Einhängen bei Zugriff (#15)', () => {
  const access = { idleMinutes: 15, followSymlinks: true };
  const accessState = (extra = {}) => ({
    persistent: [],
    targets: [{ kind: 'ssh', alias: 'alpha', path: '/opt/a', target: '~/ziel/a', shared: true, onAccess: access }],
    passwords: [],
    smb: [],
    ...extra
  });
  const NAME = onAccessName({ alias: 'alpha', path: '/opt/a' });

  function makeAccessEnv({ state = accessState(), mountedNames = [], arm, syncLink } = {}) {
    const env = makeEnv({ state });
    const armCalls = [];
    const syncCalls = [];
    env.deps.home = '/home/u';
    env.deps.onAccess = {
      state: (name) => (mountedNames.includes(name) ? 'mounted' : 'off'),
      agentSocket: () => '/run/user/1000/keyring/ssh',
      arm: async (args) => {
        armCalls.push(args);
        if (arm) await arm(args);
      },
      syncLink: (targetPath, name, wanted) => {
        syncCalls.push([targetPath, name, wanted]);
        if (syncLink) syncLink();
      }
    };
    return { ...env, armCalls, syncCalls };
  }

  it('läuft auch ohne ⚓-Einträge: arm und syncLink je Ziel, Status armed', async () => {
    const env = makeAccessEnv();
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 0);
    assert.deepEqual(env.armCalls, [{ name: NAME, alias: 'alpha', remotePath: '/opt/a', idleMinutes: 15, followSymlinks: true }]);
    assert.deepEqual(env.syncCalls, [['/home/u/ziel/a', NAME, true]]);
    assert.deepEqual(res.results.map((r) => [r.key, r.status]), [['ssh:alpha:/opt/a', 'armed']]);
    assert.ok(env.logs.some((l) => l.endsWith(': scharf')));
    assert.deepEqual(env.mountCalls, []);
  });

  it('zweiter Lauf hintereinander: beide Läufe Status armed', async () => {
    const env = makeAccessEnv();
    const r1 = await runAutomount(env.deps);
    const r2 = await runAutomount(env.deps);
    assert.deepEqual(r1.results.map((r) => r.status), ['armed']);
    assert.deepEqual(r2.results.map((r) => r.status), ['armed']);
  });

  it('eingehängtes Ziel: kein arm, nur syncLink', async () => {
    const env = makeAccessEnv({ mountedNames: [NAME] });
    const res = await runAutomount(env.deps);
    assert.deepEqual(env.armCalls, []);
    assert.deepEqual(env.syncCalls, [['/home/u/ziel/a', NAME, true]]);
    assert.deepEqual(res.results.map((r) => r.status), ['armed']);
  });

  it('BUSY vom Helfer zählt als scharf', async () => {
    const env = makeAccessEnv({ arm: async () => { throw coded('BUSY', 'belegt'); } });
    const res = await runAutomount(env.deps);
    assert.deepEqual(res.results.map((r) => r.status), ['armed']);
    assert.equal(res.exitCode, 0);
    assert.deepEqual(env.notifications, []);
  });

  it('ungültiges Ziel: übersprungen mit Logzeile, kein arm', async () => {
    const state = accessState({ targets: [{ kind: 'ssh', alias: 'alpha', path: '/opt/a', target: '/etc/aussen', shared: true, onAccess: access }] });
    const env = makeAccessEnv({ state });
    const res = await runAutomount(env.deps);
    assert.deepEqual(env.armCalls, []);
    assert.deepEqual(env.syncCalls, []);
    assert.deepEqual(res.results.map((r) => r.status), ['skipped']);
    assert.ok(env.logs.some((l) => l.includes('übersprungen')));
  });

  it('dauerhafter Fehler bei arm: Benachrichtigung sofort', async () => {
    const env = makeAccessEnv({ arm: async () => { throw coded('MOUNT_FAILED', 'Ziel ist nicht leer', { permanent: true }); } });
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 0);
    assert.equal(res.results[0].status, 'failed');
    assert.equal(res.results[0].kind, 'permanent');
    assert.equal(env.notifications.length, 1);
    assert.match(env.notifications[0], /Ziel ist nicht leer/);
  });

  it('fehlender Helfer (dauerhaft): sofortige Meldung, Exit 0 – kein Neustart', async () => {
    const err = Object.assign(coded('MOUNT_FAILED', 'Dafür fehlt der Helfer: sudo bin/install-automount'), { permanent: true });
    const env = makeAccessEnv({ arm: async () => { throw err; } });
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 0);
    assert.equal(res.results[0].kind, 'permanent');
    assert.equal(env.notifications.length, 1);
    assert.match(env.notifications[0], /fehlt der Helfer/);
  });

  it('Scharfschalten ohne SSH-Agent: eine Logzeile, sonst unverändert', async () => {
    const without = makeAccessEnv();
    without.deps.onAccess.agentSocket = () => '-';
    const res = await runAutomount(without.deps);
    assert.deepEqual(res.results.map((r) => r.status), ['armed']);
    assert.ok(without.logs.some((l) => /scharf ohne SSH-Agent/.test(l)));
    const withAgent = makeAccessEnv();
    withAgent.deps.onAccess.agentSocket = () => '/run/user/1000/keyring/ssh';
    await runAutomount(withAgent.deps);
    assert.ok(!withAgent.logs.some((l) => /ohne SSH-Agent/.test(l)));
  });

  it('vorübergehender Fehler bei arm: Exit 1, keine Meldung vor Ablauf der Frist', async () => {
    const env = makeAccessEnv({ arm: async () => { throw coded('MOUNT_FAILED', 'Helfer fehlt'); } });
    const res = await runAutomount(env.deps);
    assert.equal(res.exitCode, 1);
    assert.deepEqual(env.notifications, []);
  });
});

describe('main: Verdrahtung des Login-Laufs (#15)', () => {
  it('reicht onAccess und die Linkliste durch: arm per sudo-Helfer, Link angelegt', async () => {
    const { home, cleanup } = makeTempHome();
    const saved = {};
    const keys = ['HOME', 'XDG_RUNTIME_DIR', 'SSM_AUTOMOUNT_HELPER', 'SSM_AUTOMOUNT_ROOT', 'SSM_PROC_MOUNTS', 'SSH_AUTH_SOCK'];
    for (const k of keys) saved[k] = process.env[k];
    const exitBefore = process.exitCode;
    const writes = [];
    const origWrite = process.stdout.write;
    try {
      fs.mkdirSync(path.join(home, '.config', 'hostbuddy'), { recursive: true });
      fs.writeFileSync(path.join(home, '.config', 'hostbuddy', 'state.json'), JSON.stringify({
        persistent: [],
        targets: [{ kind: 'ssh', alias: 'alpha', target: '~/ziel/a', shared: true, onAccess: { idleMinutes: 10 } }]
      }));
      fs.writeFileSync(path.join(home, 'proc-mounts'), '');
      process.env.HOME = home;
      delete process.env.XDG_RUNTIME_DIR;
      delete process.env.SSH_AUTH_SOCK;
      process.env.SSM_AUTOMOUNT_HELPER = '/nicht/vorhanden/ssm-automount';
      process.env.SSM_AUTOMOUNT_ROOT = path.join(home, 'automount-root');
      process.env.SSM_PROC_MOUNTS = path.join(home, 'proc-mounts');
      const runCalls = [];
      process.stdout.write = (chunk) => { writes.push(String(chunk)); return true; };
      await main({ run: async (cmd, args) => { runCalls.push([cmd, args]); return { code: 0, stdout: '', stderr: '' }; } });
      process.stdout.write = origWrite;
      assert.equal(runCalls.length, 1);
      const [cmd, args] = runCalls[0];
      assert.equal(cmd, 'sudo');
      assert.deepEqual(args.slice(0, 2), ['-n', '/nicht/vorhanden/ssm-automount']);
      assert.equal(args[2], 'arm');
      assert.equal(args[3], onAccessName({ alias: 'alpha' }));
      assert.equal(args[4], 'alpha');
      assert.equal(fs.readlinkSync(path.join(home, 'ziel', 'a')), path.join(home, 'automount-root', os.userInfo().username, onAccessName({ alias: 'alpha' })));
      assert.ok(writes.join('').includes(': scharf'));
      assert.notEqual(process.exitCode, 1);
    } finally {
      process.stdout.write = origWrite;
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
      process.exitCode = exitBefore;
      cleanup();
    }
  });
});
