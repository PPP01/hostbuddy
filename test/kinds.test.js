import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KIND, MOUNT_KINDS } from '../server/kinds.js';
import { findSmbServer } from '../server/state.js';
import { findShare } from '../server/smb.js';
import { onAccessName } from '../server/onAccess.js';

const hosts = [{ alias: 'Fhem' }, { alias: 'pi' }];
const state = { smb: [{ host: 'NAS', user: 'ich', domain: 'HOME' }], passwords: [] };
const sshMounts = [
  { alias: 'fhem', remotePath: '/', mountpoint: '/m/fhem', partial: false },
  { alias: 'pi', remotePath: '/opt/x', mountpoint: '/m/pi.opt-x', partial: true }
];
const smbMounts = [{ host: 'nas', share: 'filme', mountpoint: '/r/nas/filme' }];

function fakeBackends(calls = []) {
  return {
    mounts: {
      list: () => sshMounts,
      mount: async (...args) => { calls.push(['ssh.mount', ...args]); return { mountpoint: '/m' }; },
      unmount: async (...args) => { calls.push(['ssh.unmount', ...args]); }
    },
    smb: {
      list: () => smbMounts,
      mount: async (arg) => { calls.push(['smb.mount', arg]); return { mountpoint: '/r' }; },
      unmount: async (arg) => { calls.push(['smb.unmount', arg]); }
    },
    onAccess: { state: () => 'off' }
  };
}

test('KIND und MOUNT_KINDS decken beide Arten ab', () => {
  assert.deepEqual({ ...KIND }, { SSH: 'ssh', SMB: 'smb' });
  assert.ok(Object.isFrozen(KIND));
  assert.deepEqual(Object.keys(MOUNT_KINDS).sort(), ['smb', 'ssh']);
});

test('findSmbServer und findShare ignorieren die Schreibweise', () => {
  assert.equal(findSmbServer(state.smb, 'nas'), state.smb[0]);
  assert.equal(findSmbServer(state.smb, 'x'), undefined);
  assert.equal(findShare(smbMounts, 'NAS', 'Filme'), smbMounts[0]);
  assert.equal(findShare(smbMounts, 'nas', 'andere'), undefined);
  assert.equal(findShare(smbMounts, 'nas', undefined), undefined);
});

const ctx = { state, hosts };
const cases = [
  {
    kind: 'ssh',
    whole: { kind: 'ssh', alias: 'FHEM' },
    partial: { kind: 'ssh', alias: 'pi', path: '/opt/x' },
    partialOther: { kind: 'ssh', alias: 'pi', path: '/opt/y' },
    unknown: { kind: 'ssh', alias: 'weg' },
    targetCanon: { kind: 'ssh', alias: 'Fhem' },
    labels: ['FHEM', 'pi: /opt/x'],
    recent: [{ kind: 'ssh', alias: 'Fhem' }, null],
    unknownCode: 'UNKNOWN_HOST'
  },
  {
    kind: 'smb',
    whole: { kind: 'smb', host: 'nas', share: 'Filme' },
    unknown: { kind: 'smb', host: 'weg', share: 'x' },
    targetCanon: { kind: 'smb', host: 'NAS', share: 'Filme' },
    labels: ['nas: /Filme'],
    recent: [{ kind: 'smb', host: 'NAS', share: 'Filme' }],
    unknownCode: 'UNKNOWN_SERVER'
  }
];

for (const c of cases) {
  const k = MOUNT_KINDS[c.kind];
  test(`${c.kind}: findTarget, targetEntry, label, recentEntry, unknownError`, () => {
    const target = k.findTarget(c.whole, ctx);
    assert.ok(target);
    assert.equal(k.findTarget(c.unknown, ctx), null);
    assert.deepEqual(k.targetEntry(target, c.whole), c.targetCanon);
    const entries = c.kind === 'ssh' ? [c.whole, c.partial] : [c.whole];
    entries.forEach((e, i) => assert.equal(k.label(e), c.labels[i]));
    // Der Verlauf bekommt den kanonischen Eintrag (targetEntry), nicht die Eingabe.
    assert.deepEqual(k.recentEntry(k.targetEntry(target, c.whole)), c.recent[0]);
    if (c.partial) assert.equal(k.recentEntry(c.partial), null);
    const err = k.unknownError();
    assert.ok(err instanceof Error);
    assert.equal(err.code, c.unknownCode);
  });

  test(`${c.kind}: isMounted`, () => {
    const b = fakeBackends();
    const target = k.findTarget(c.whole, ctx);
    assert.equal(k.isMounted(target, c.whole, b), true);
    if (c.partial) {
      assert.equal(k.isMounted(k.findTarget(c.partial, ctx), c.partial, b), true);
      assert.equal(k.isMounted(k.findTarget(c.partialOther, ctx), c.partialOther, b), false);
    } else {
      const other = { ...c.whole, share: 'Musik' };
      assert.equal(k.isMounted(target, other, b), false);
    }
  });
}

test('secretKey: Schlüsselbund-Schlüssel des Ziels in kanonischer Schreibweise', () => {
  assert.equal(MOUNT_KINDS.ssh.secretKey(MOUNT_KINDS.ssh.findTarget({ kind: 'ssh', alias: 'FHEM' }, ctx)), 'Fhem');
  assert.equal(MOUNT_KINDS.smb.secretKey(MOUNT_KINDS.smb.findTarget({ kind: 'smb', host: 'nas', share: 'x' }, ctx)), 'NAS');
});

test('ssh: Ganz-Host ist nicht eingehängt, wenn nur ein Teilmount existiert', () => {
  const k = MOUNT_KINDS.ssh;
  const entry = { kind: 'ssh', alias: 'pi' };
  assert.equal(k.isMounted(k.findTarget(entry, ctx), entry, fakeBackends()), false);
});

test('ssh: resolveCreds, mount und unmount delegieren', async () => {
  const k = MOUNT_KINDS.ssh;
  const calls = [];
  const b = fakeBackends(calls);
  const target = k.findTarget({ kind: 'ssh', alias: 'fhem' }, ctx);
  const creds = await k.resolveCreds(target, { password: 'pw' }, state, {});
  assert.deepEqual(creds, { password: 'pw', source: 'body' });
  await k.mount(target, { kind: 'ssh', alias: 'Fhem' }, { password: 'pw' }, b);
  await k.mount(target, { kind: 'ssh', alias: 'Fhem' }, {}, b);
  await k.mount(target, { kind: 'ssh', alias: 'Fhem', path: '/opt/fhem' }, {}, b);
  await k.unmount({ kind: 'ssh', alias: 'pi', path: '/opt/x' }, { lazy: true }, b);
  assert.deepEqual(calls, [
    ['ssh.mount', 'Fhem', { password: 'pw' }],
    ['ssh.mount', 'Fhem', undefined],
    ['ssh.mount', 'Fhem', { path: '/opt/fhem' }],
    ['ssh.unmount', 'pi', { lazy: true, path: '/opt/x' }]
  ]);
});

test('smb: resolveCreds, mount und unmount delegieren', async () => {
  const k = MOUNT_KINDS.smb;
  const calls = [];
  const b = fakeBackends(calls);
  const entry = { kind: 'smb', host: 'nas', share: 'Filme' };
  const target = k.findTarget(entry, ctx);
  const creds = await k.resolveCreds(target, {}, state, {});
  assert.deepEqual(creds, { user: 'ich', domain: 'HOME', password: undefined, source: 'none' });
  await k.mount(target, entry, { ...creds, password: 'pw' }, b);
  await k.unmount(entry, { lazy: false }, b);
  assert.deepEqual(calls, [
    ['smb.mount', { host: 'NAS', share: 'Filme', user: 'ich', domain: 'HOME', password: 'pw' }],
    ['smb.unmount', { host: 'nas', share: 'Filme', lazy: false }]
  ]);
});

// Einhängen bei Zugriff (#15): Fake mit Zustand je Name und Aufrufprotokoll.
function fakeOnAccess(calls, states = {}) {
  const current = new Map(Object.entries(states));
  return {
    state: (name) => current.get(name) ?? 'off',
    arm: async (arg) => { calls.push(['arm', arg]); current.set(arg.name, 'waiting'); },
    syncLink: (...args) => { calls.push(['syncLink', ...args]); },
    mountNow: async (arg) => { calls.push(['mountNow', arg]); current.set(arg.name, 'mounted'); },
    unmount: async (...args) => { calls.push(['unmount', ...args]); current.set(args[0], 'waiting'); },
    disarm: async (name) => { calls.push(['disarm', name]); current.delete(name); }
  };
}

test('ssh: mount mit onAccess-Ziel schaltet bei Bedarf scharf und greift zu, ohne sshfs', async () => {
  const k = MOUNT_KINDS.ssh;
  const calls = [];
  const name = onAccessName({ alias: 'Fhem', path: '/opt/fhem' });
  const b = { ...fakeBackends(calls), onAccess: fakeOnAccess(calls) };
  const target = k.findTarget({ kind: 'ssh', alias: 'fhem' }, ctx);
  const mountTarget = { path: '/h/p/fhem', shared: true, onAccess: { idleMinutes: 10, followSymlinks: true } };
  const info = await k.mount(target, { kind: 'ssh', alias: 'Fhem', path: '/opt/fhem' }, {}, b, mountTarget);
  assert.deepEqual(info, { alias: 'Fhem', remotePath: '/opt/fhem', mountpoint: '/h/p/fhem', partial: true, onAccess: true });
  // Schon scharf: nur zugreifen.
  await k.mount(target, { kind: 'ssh', alias: 'Fhem', path: '/opt/fhem' }, {}, b, mountTarget);
  assert.deepEqual(calls, [
    ['arm', { name, alias: 'Fhem', remotePath: '/opt/fhem', idleMinutes: 10, followSymlinks: true }],
    ['syncLink', '/h/p/fhem', name, true],
    ['mountNow', { name, alias: 'Fhem' }],
    ['mountNow', { name, alias: 'Fhem' }]
  ]);
});

test('ssh: unmount hängt einen Automount über den Helfer aus und pausiert ihn, sonst sshfs', async () => {
  const k = MOUNT_KINDS.ssh;
  const calls = [];
  const name = onAccessName({ alias: 'pi', path: '/opt/x' });
  const b = { ...fakeBackends(calls), onAccess: fakeOnAccess(calls, { [name]: 'mounted' }) };
  await k.unmount({ kind: 'ssh', alias: 'pi', path: '/opt/x' }, { lazy: true }, b);
  await k.unmount({ kind: 'ssh', alias: 'pi' }, { lazy: false }, b);
  assert.deepEqual(calls, [
    ['unmount', name, { lazy: true }],
    // Pausieren bis zum nächsten Einhängen oder Login: sonst hängt jeder Zugriff gleich wieder ein.
    ['disarm', name],
    ['ssh.unmount', 'pi', { lazy: false, path: undefined }]
  ]);
});
