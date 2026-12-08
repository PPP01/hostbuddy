import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createBackends, DEFAULT_AUTOMOUNT_HELPER, DEFAULT_CIFS_HELPER } from '../server/backends.js';
import { systemdPathUnit } from '../server/onAccess.js';
import { makeTempHome } from './helpers.js';

const SSHFS = (home) => `nas:/ ${home}/mnt/nas fuse.sshfs rw 0 0`;

describe('createBackends', () => {
  let home;
  let cleanup;
  beforeEach(() => {
    ({ home, cleanup } = makeTempHome());
  });
  afterEach(() => cleanup());

  it('verdrahtet SSH unter home/mnt und SMB unter SSM_CIFS_MOUNT_ROOT', () => {
    fs.mkdirSync(path.join(home, 'mnt'), { recursive: true });
    const procText = [SSHFS(home), '//srv/daten /x/srv/daten cifs rw 0 0'].join('\n');
    const { mounts, smb, mountsBase } = createBackends({
      home,
      env: { SSM_CIFS_MOUNT_ROOT: '/x', SSM_CIFS_HELPER: '/h', SSM_SMB_PROBE: '0' },
      uid: 1234,
      run: async () => ({ code: 0, stdout: '', stderr: '' }),
      readProcMounts: () => procText
    });
    assert.equal(mountsBase(), path.join(home, 'mnt'));
    assert.deepEqual(mounts.list().map((m) => m.alias), ['nas']);
    assert.deepEqual(smb.list().map((m) => [m.host, m.share, m.mountpoint]), [['srv', 'daten', '/x/srv/daten']]);
  });

  it('übergibt den Helfer aus SSM_CIFS_HELPER an sudo', async () => {
    fs.mkdirSync(path.join(home, 'mnt'), { recursive: true });
    let mounted = false;
    const calls = [];
    const { smb } = createBackends({
      home,
      env: { SSM_CIFS_MOUNT_ROOT: '/x', SSM_CIFS_HELPER: '/h', SSM_SMB_PROBE: '0' },
      uid: 1,
      run: async (cmd, args) => {
        calls.push([cmd, ...args]);
        mounted = true;
        return { code: 0, stdout: '', stderr: '' };
      },
      readProcMounts: () => (mounted ? '//srv/daten /x/srv/daten cifs rw 0 0' : '')
    });
    await smb.mount({ host: 'srv', share: 'daten' });
    assert.deepEqual(calls, [['sudo', '-n', '/h', 'mount', 'srv', 'daten']]);
  });

  it('nimmt ohne env DEFAULT_CIFS_HELPER', async () => {
    fs.mkdirSync(path.join(home, 'mnt'), { recursive: true });
    let mounted = false;
    const calls = [];
    const { smb } = createBackends({
      home,
      env: { SSM_SMB_PROBE: '0' },
      uid: 4711,
      run: async (cmd, args) => {
        calls.push([cmd, ...args]);
        mounted = true;
        return { code: 0, stdout: '', stderr: '' };
      },
      readProcMounts: () => (mounted ? '//srv/daten /run/ssm-cifs/mnt/4711/srv/daten cifs rw 0 0' : '')
    });
    const entry = await smb.mount({ host: 'srv', share: 'daten' });
    assert.equal(entry.mountpoint, '/run/ssm-cifs/mnt/4711/srv/daten');
    assert.deepEqual(calls, [['sudo', '-n', DEFAULT_CIFS_HELPER, 'mount', 'srv', 'daten']]);
  });

  it('reicht run auch an das SSH-Backend durch', async () => {
    let mounted = false;
    const calls = [];
    const { mounts } = createBackends({
      home,
      env: { SSM_SMB_PROBE: '0' },
      uid: 1,
      run: async (cmd, args) => {
        calls.push([cmd, ...args.slice(0, 2)]);
        mounted = true;
        return { code: 0, stdout: '', stderr: '' };
      },
      readProcMounts: () => (mounted ? SSHFS(home) : '')
    });
    const entry = await mounts.mount('nas');
    assert.equal(entry.mountpoint, path.join(home, 'mnt', 'nas'));
    assert.deepEqual(calls, [['sshfs', 'nas:/', path.join(home, 'mnt', 'nas')]]);
  });
  it('reicht eigene SMB-Ziele (linkTargets) an die SMB-Steuerung durch', () => {
    fs.mkdirSync(path.join(home, 'mnt'), { recursive: true });
    const target = path.join(home, 'projekte', 'daten');
    const { smb } = createBackends({
      home,
      env: { SSM_CIFS_MOUNT_ROOT: '/x', SSM_SMB_PROBE: '0' },
      uid: 1,
      readProcMounts: () => '//srv/daten /x/srv/daten cifs rw 0 0',
      linkTargets: () => new Map([['srv/daten', target]])
    });
    assert.equal(smb.list()[0].linkPath, target);
    assert.equal(fs.readlinkSync(target), '/x/srv/daten');
  });
  it('Review Focus 3: ohne mountBase bleibt es bei home/mnt; mit Getter gilt dessen echter Pfad (#8)', async () => {
    const plain = createBackends({ home, env: { SSM_SMB_PROBE: '0' }, uid: 1, readProcMounts: () => '' });
    assert.equal(plain.mountsBase(), path.join(home, 'mnt'));
    fs.mkdirSync(path.join(home, 'platte', 'netz'), { recursive: true });
    fs.symlinkSync(path.join(home, 'platte', 'netz'), path.join(home, 'netz'));
    const calls = [];
    const { mounts, mountsBase } = createBackends({
      home,
      env: { SSM_SMB_PROBE: '0' },
      uid: 1,
      mountBase: () => path.join(home, 'netz'),
      run: async (cmd, args) => { calls.push([cmd, ...args.slice(0, 2)]); return { code: 0, stdout: '', stderr: '' }; },
      readProcMounts: () => (calls.length ? `nas:/ ${fs.realpathSync(home)}/platte/netz/nas fuse.sshfs rw 0 0` : '')
    });
    assert.equal(mountsBase(), path.join(fs.realpathSync(home), 'platte', 'netz'));
    const entry = await mounts.mount('nas');
    assert.equal(entry.mountpoint, path.join(fs.realpathSync(home), 'platte', 'netz', 'nas'));
  });
  it('baut onAccess aus SSM_AUTOMOUNT_*; mounts.list() enthält eingehängte Automounts mit Linkpfad (#15)', async () => {
    const helper = path.join(home, 'ssm-automount');
    fs.writeFileSync(helper, '#!/bin/sh\n', { mode: 0o755 });
    const trigger = path.join(home, 'trigger');
    const fstab = path.join(home, 'fstab');
    fs.writeFileSync(fstab, `ha:/ ${home}/alt fuse.sshfs noauto,x-systemd.automount 0 0\n`);
    const link = path.join(home, 'projekte', 'ha');
    const calls = [];
    const { mounts, onAccess } = createBackends({
      home,
      env: {
        SSM_SMB_PROBE: '0',
        SSM_AUTOMOUNT_HELPER: helper,
        SSM_AUTOMOUNT_ROOT: '/a',
        SSM_AUTOMOUNT_TRIGGER: trigger,
        SSM_FSTAB: fstab
      },
      uid: 1000,
      user: 'patric',
      run: async (cmd, args, opts) => {
        calls.push([cmd, ...args, opts.timeoutMs]);
        return { code: 0, stdout: '', stderr: '' };
      },
      readProcMounts: () => 'ha:/config/ /a/patric/ha.config-1a2b3c4d fuse.sshfs rw,nosuid,nodev,user_id=0,group_id=0,allow_other 0 0',
      links: () => new Map([['ha.config-1a2b3c4d', link]])
    });
    assert.equal(onAccess.available(), true);
    assert.equal(onAccess.treePath('x'), '/a/patric/x');
    assert.deepEqual(onAccess.fstabAt(path.join(home, 'alt')), { unit: systemdPathUnit(path.join(home, 'alt'), 'automount') });
    assert.deepEqual(mounts.list(), [{ alias: 'ha', remotePath: '/config', mountpoint: link, partial: true, onAccess: true }]);
    await onAccess.arm({ name: 'ha-1', alias: 'ha', idleMinutes: 10 });
    await onAccess.mountNow({ name: 'ha.config-1a2b3c4d', alias: 'ha' });
    assert.deepEqual(calls, [
      ['sudo', '-n', helper, 'arm', 'ha-1', 'ha', '/', '-', '600', '-', 25000],
      [trigger, '/a/patric/ha.config-1a2b3c4d', 35000]
    ]);
  });

  it('nimmt ohne env die Standardpfade für den Automount-Helfer; ohne links keine Automounts in der Liste', () => {
    const { mounts, onAccess } = createBackends({
      home,
      env: { SSM_SMB_PROBE: '0' },
      uid: 1000,
      user: 'patric',
      readProcMounts: () => 'ha:/ /run/ssm-automount/patric/ha-1a2b3c4d fuse.sshfs rw,user_id=0,group_id=0 0 0'
    });
    assert.equal(DEFAULT_AUTOMOUNT_HELPER, '/usr/local/sbin/ssm-automount');
    assert.equal(onAccess.treePath('ha-1a2b3c4d'), '/run/ssm-automount/patric/ha-1a2b3c4d');
    assert.equal(onAccess.state('ha-1a2b3c4d'), 'mounted');
    assert.deepEqual(mounts.list(), []);
  });

  it('Review M-1: räumt Ordner in einem verlinkten alten Verzeichnis (ownBases) über den echten Pfad weg', async () => {
    const realOld = path.join(fs.realpathSync(home), 'platte', 'alt');
    fs.mkdirSync(path.join(realOld, 'web'), { recursive: true });
    fs.symlinkSync(realOld, path.join(home, 'alt'));
    let proc = `web:/ ${realOld}/web fuse.sshfs rw 0 0`;
    const { mounts } = createBackends({
      home,
      env: { SSM_SMB_PROBE: '0' },
      uid: 1,
      mountBase: () => path.join(home, 'neu'),
      ownBases: () => [path.join(home, 'alt')],
      run: async (cmd) => { if (cmd === 'fusermount3') proc = ''; return { code: 0, stdout: '', stderr: '' }; },
      readProcMounts: () => proc
    });
    await mounts.unmount('web');
    assert.equal(fs.existsSync(path.join(realOld, 'web')), false);
  });
});
