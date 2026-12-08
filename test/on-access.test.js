import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createOnAccess, fstabAutomountAt, onAccessLinks, onAccessName, remotePathAllowed, systemdPathUnit } from '../server/onAccess.js';
import { entryKey } from '../server/state.js';
import { makeTempHome } from './helpers.js';

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ROOT = '/run/ssm-automount';
const TREE = `${ROOT}/patric`;
const HELPER = '/usr/local/sbin/ssm-automount';
const hex = (key) => crypto.createHash('sha1').update(key).digest('hex').slice(0, 8);

// Patrics Zeile aus der Spec (Vorbild der erzeugten Units).
const PATRIC_FSTAB = 'root@192.168.60.20:/homeassistant /home/patric/projekte/homeassistant/config fuse.sshfs port=222,IdentityFile=/home/patric/.ssh/ppp_id_ed,IdentitiesOnly=yes,IdentityAgent=/run/user/1000/keyring/ssh,UserKnownHostsFile=/home/patric/.ssh/known_hosts,ConnectTimeout=10,ServerAliveInterval=15,ServerAliveCountMax=3,reconnect,uid=1000,gid=1000,allow_other,default_permissions,noauto,_netdev,x-systemd.automount,x-systemd.idle-timeout=600,x-systemd.mount-timeout=30 0 0';

// Wie gemessen (Task 0): eingehängt stehen autofs und fuse.sshfs am selben Pfad.
const PROC = [
  `systemd-1 ${TREE}/wartet-11111111 autofs rw,relatime,fd=47,pgrp=1,timeout=600,minproto=5,maxproto=5,direct 0 0`,
  `systemd-1 ${TREE}/ha-22222222 autofs rw,relatime,fd=48,pgrp=1,timeout=600,minproto=5,maxproto=5,direct 0 0`,
  `ha:/ ${TREE}/ha-22222222 fuse.sshfs rw,nosuid,nodev,relatime,user_id=0,group_id=0,default_permissions,allow_other 0 0`,
  `ha:/addon_configs/ ${TREE}/ha.addon_configs-33333333 fuse.sshfs rw,nosuid,nodev,relatime,user_id=0,group_id=0,allow_other 0 0`,
  `nas:/ ${TREE}/unbekannt-44444444 fuse.sshfs rw,nosuid,nodev,user_id=0,group_id=0,allow_other 0 0`,
  `nas:/ ${ROOT}/fremd/nas-55555555 fuse.sshfs rw,nosuid,nodev,user_id=0,group_id=0,allow_other 0 0`,
  'nas:/ /home/patric/mnt/nas fuse.sshfs rw,nosuid,nodev,user_id=1000,group_id=1000 0 0'
].join('\n');

function setup({ proc = '', runImpl, env = {}, triggerFn, triggerTimeoutMs, fstab = '', helperPath = HELPER } = {}) {
  const state = { calls: [], proc };
  const onAccess = createOnAccess({
    helperPath,
    root: ROOT,
    user: 'patric',
    uid: 1000,
    runFn: async (cmd, args, opts) => {
      state.calls.push({ cmd, args, opts });
      return runImpl ? runImpl(state, cmd, args, opts) : { code: 0, stdout: '', stderr: '' };
    },
    readProcMounts: () => state.proc,
    readFstab: () => fstab,
    triggerFn,
    triggerTimeoutMs,
    env
  });
  return { state, onAccess };
}

describe('onAccessName', () => {
  it('Ganz-Host: Alias in Kleinbuchstaben plus Prüfsumme des Eintrags', () => {
    assert.equal(onAccessName({ alias: 'HA' }), `ha-${hex('ssh:ha')}`);
    assert.equal(onAccessName({ alias: 'HA' }), onAccessName({ kind: 'ssh', alias: 'ha' }));
  });

  it('Ordner: Alias, Punkt und Pfad-Slug wie partialMountName', () => {
    assert.equal(onAccessName({ alias: 'ha', path: '/addon_configs' }), `ha.addon_configs-${hex('ssh:ha:/addon_configs')}`);
    assert.equal(onAccessName({ alias: 'ha', path: '/a/b' }), `ha.a-b-${hex('ssh:ha:/a/b')}`);
  });

  it('filtert Sonderzeichen weg und stellt x voran, wenn der Rest nicht mit Buchstabe oder Ziffer beginnt', () => {
    const name = onAccessName({ alias: 'Mein.Server', path: '/Daten/Ä b/c' });
    assert.equal(name, `mein.server.daten-b-c-${hex('ssh:mein.server:/Daten/Ä b/c')}`);
    assert.equal(onAccessName({ alias: 'ä-host' }), `x-host-${hex('ssh:ä-host')}`);
    assert.match(name, NAME_RE);
  });

  it('zwei ähnliche Pfade mit gleichem Slug ergeben verschiedene Namen', () => {
    const a = onAccessName({ alias: 'ha', path: '/a-b' });
    const b = onAccessName({ alias: 'ha', path: '/a/b' });
    assert.notEqual(a, b);
    assert.equal(a.slice(0, -9), b.slice(0, -9));
  });

  it('kürzt lange Namen auf 64 Zeichen, die Regex bleibt erfüllt', () => {
    const name = onAccessName({ alias: 'h'.repeat(100), path: `/${'p'.repeat(100)}` });
    assert.equal(name.length, 64);
    assert.match(name, NAME_RE);
    // Endet der gekürzte Slug mit einem Punkt, bleibt der Name gültig.
    assert.match(onAccessName({ alias: 'x'.repeat(54), path: '/y' }), NAME_RE);
  });
});

describe('systemdPathUnit', () => {
  it('escapt wie systemd-escape --path (gemessen mit systemd 255)', () => {
    assert.equal(systemdPathUnit('/home/patric/projekte/homeassistant/config', 'automount'), 'home-patric-projekte-homeassistant-config.automount');
    assert.equal(systemdPathUnit('/run/ssm-automount/patric/ha-1a2b', 'mount'), 'run-ssm\\x2dautomount-patric-ha\\x2d1a2b.mount');
    assert.equal(systemdPathUnit('/home/p/a b/ä:_.~', 'mount'), 'home-p-a\\x20b-\\xc3\\xa4:_.\\x7e.mount');
    assert.equal(systemdPathUnit('/home/p/a-b\\c', 'mount'), 'home-p-a\\x2db\\x5cc.mount');
  });

  it('escapt nur einen führenden Punkt des ganzen Pfads, nicht den einer späteren Komponente', () => {
    // systemd-escape --path /home/p/.x → home-p-.x (gemessen); nur »/.x« am Anfang wird zu \x2ex.
    assert.equal(systemdPathUnit('/home/p/.x', 'mount'), 'home-p-.x.mount');
    assert.equal(systemdPathUnit('/.x//y/', 'mount'), '\\x2ex-y.mount');
  });

  it('vereinfacht doppelte und abschließende Schrägstriche sowie ».«; Wurzel ist »-«', () => {
    assert.equal(systemdPathUnit('/a/./b/', 'mount'), 'a-b.mount');
    assert.equal(systemdPathUnit('/', 'mount'), '-.mount');
  });
});

describe('fstabAutomountAt', () => {
  const target = '/home/patric/projekte/homeassistant/config';

  it('erkennt Patrics fstab-Zeile mit x-systemd.automount', () => {
    assert.deepEqual(fstabAutomountAt({ fstabText: `# Kommentar\n\n${PATRIC_FSTAB}\n`, procMountsText: '', target }), {
      unit: 'home-patric-projekte-homeassistant-config.automount'
    });
    // Abschließender »/« im Mountpunkt zählt nicht.
    const slash = PATRIC_FSTAB.replace(`${target} `, `${target}/ `);
    assert.deepEqual(fstabAutomountAt({ fstabText: slash, procMountsText: '', target }), {
      unit: 'home-patric-projekte-homeassistant-config.automount'
    });
  });

  it('ignoriert Kommentarzeilen, Zeilen ohne x-systemd.automount und andere Mountpunkte', () => {
    assert.equal(fstabAutomountAt({ fstabText: `#${PATRIC_FSTAB}`, procMountsText: '', target }), null);
    assert.equal(fstabAutomountAt({ fstabText: `  # ${PATRIC_FSTAB}`, procMountsText: '', target }), null);
    const plain = PATRIC_FSTAB.replace('x-systemd.automount,', '');
    assert.equal(fstabAutomountAt({ fstabText: plain, procMountsText: '', target }), null);
    assert.equal(fstabAutomountAt({ fstabText: PATRIC_FSTAB, procMountsText: '', target: `${target}/tief` }), null);
    assert.equal(fstabAutomountAt({ fstabText: '', procMountsText: '', target }), null);
  });

  it('dekodiert fstab-Escapes wie \\040 im Mountpunkt', () => {
    const line = 'ha:/x /home/p/mit\\040leer fuse.sshfs noauto,x-systemd.automount 0 0';
    assert.deepEqual(fstabAutomountAt({ fstabText: line, procMountsText: '', target: '/home/p/mit leer' }), {
      unit: 'home-p-mit\\x20leer.automount'
    });
  });

  it('erkennt ohne fstab-Zeile ein autofs am Ziel (alte Unit nach Löschen der Zeile)', () => {
    const proc = `systemd-1 ${target} autofs rw,relatime,fd=60 0 0`;
    assert.deepEqual(fstabAutomountAt({ fstabText: '', procMountsText: proc, target }), {
      unit: 'home-patric-projekte-homeassistant-config.automount'
    });
  });

  it('ein autofs im eigenen Baum oder ein anderer Typ am Ziel zählt nicht', () => {
    const proc = [`systemd-1 ${TREE}/ha-1a2b autofs rw 0 0`, `ha:/ ${target} fuse.sshfs rw 0 0`].join('\n');
    assert.equal(fstabAutomountAt({ fstabText: '', procMountsText: proc, target }), null);
  });
});

describe('createOnAccess: Zustand und Erkennung', () => {
  it('treePath liegt im Baum des Benutzers', () => {
    const { onAccess } = setup();
    assert.equal(onAccess.treePath('ha-1a2b'), `${TREE}/ha-1a2b`);
  });

  it('state: fuse.sshfs am Baumpfad → mounted (auch neben autofs), nur autofs → waiting, sonst off', () => {
    const { onAccess } = setup({ proc: PROC });
    assert.equal(onAccess.state('ha-22222222'), 'mounted');
    assert.equal(onAccess.state('ha.addon_configs-33333333'), 'mounted');
    assert.equal(onAccess.state('wartet-11111111'), 'waiting');
    assert.equal(onAccess.state('aus-66666666'), 'off');
    // Gleichnamiger Eintrag eines anderen Benutzers zählt nicht.
    assert.equal(onAccess.state('nas-55555555'), 'off');
  });

  it('mountedLinks: eingehängte Automounts mit bekanntem Namen, Linkpfad als Mountpunkt', () => {
    const { onAccess } = setup({ proc: PROC });
    const links = new Map([
      ['ha-22222222', '/home/patric/projekte/ha'],
      ['ha.addon_configs-33333333', '/home/patric/projekte/addons'],
      ['wartet-11111111', '/home/patric/projekte/wartet'],
      ['nas-55555555', '/home/patric/projekte/fremd']
    ]);
    assert.deepEqual(onAccess.mountedLinks(links), [
      { alias: 'ha', remotePath: '/', mountpoint: '/home/patric/projekte/ha', partial: false, onAccess: true },
      { alias: 'ha', remotePath: '/addon_configs', mountpoint: '/home/patric/projekte/addons', partial: true, onAccess: true }
    ]);
    assert.deepEqual(onAccess.mountedLinks(new Map()), []);
  });

  it('fstabAt liest fstab und /proc/mounts; eine unlesbare fstab zählt als leer', () => {
    const target = '/home/patric/projekte/homeassistant/config';
    assert.deepEqual(setup({ fstab: PATRIC_FSTAB }).onAccess.fstabAt(target), { unit: 'home-patric-projekte-homeassistant-config.automount' });
    const broken = createOnAccess({
      helperPath: HELPER,
      root: ROOT,
      user: 'patric',
      uid: 1000,
      readProcMounts: () => `systemd-1 ${target} autofs rw 0 0`,
      readFstab: () => {
        throw Object.assign(new Error('fehlt'), { code: 'ENOENT' });
      }
    });
    assert.deepEqual(broken.fstabAt(target), { unit: 'home-patric-projekte-homeassistant-config.automount' });
    assert.equal(setup().onAccess.fstabAt(target), null);
  });

  it('available: nur mit ausführbarem Helfer', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const helper = path.join(home, 'ssm-automount');
      assert.equal(setup({ helperPath: helper }).onAccess.available(), false);
      fs.writeFileSync(helper, '#!/bin/sh\n', { mode: 0o644 });
      assert.equal(setup({ helperPath: helper }).onAccess.available(), false);
      fs.chmodSync(helper, 0o755);
      assert.equal(setup({ helperPath: helper }).onAccess.available(), true);
      assert.equal(setup({ helperPath: home }).onAccess.available(), false);
    } finally {
      cleanup();
    }
  });
});

describe('createOnAccess: Helferaufrufe', () => {
  const armEntry = { name: 'ha-1a2b', alias: 'ha', remotePath: '/homeassistant', idleMinutes: 10, followSymlinks: false };

  it('arm: Agent aus SSH_AUTH_SOCK unter /run/user/<uid>/, Leerlauf in Sekunden, follow bzw. -', async () => {
    const { state, onAccess } = setup({ env: { SSH_AUTH_SOCK: '/run/user/1000/keyring/ssh' } });
    await onAccess.arm(armEntry);
    await onAccess.arm({ ...armEntry, idleMinutes: 1, followSymlinks: true });
    assert.deepEqual(state.calls.map((c) => [c.cmd, ...c.args]), [
      ['sudo', '-n', HELPER, 'arm', 'ha-1a2b', 'ha', '/homeassistant', '/run/user/1000/keyring/ssh', '600', '-'],
      ['sudo', '-n', HELPER, 'arm', 'ha-1a2b', 'ha', '/homeassistant', '/run/user/1000/keyring/ssh', '60', 'follow']
    ]);
  });

  it('arm: ohne passendes SSH_AUTH_SOCK geht »-« an den Helfer; Ganz-Host mit »/«', async () => {
    for (const sock of [undefined, '/tmp/ssh-abc/agent.1', '/run/user/10000/keyring/ssh', '/run/user/1000']) {
      const { state, onAccess } = setup({ env: sock === undefined ? {} : { SSH_AUTH_SOCK: sock } });
      await onAccess.arm({ name: 'ha-1a2b', alias: 'ha', idleMinutes: 10 });
      assert.deepEqual(state.calls[0].args, ['-n', HELPER, 'arm', 'ha-1a2b', 'ha', '/', '-', '600', '-'], String(sock));
    }
  });

  it('arm: Exit 5 → BUSY, andere Fehler → MOUNT_FAILED mit Helfertext, fehlendes sudo-Recht → Hinweis auf den Installer', async () => {
    const fail = (res) => setup({ runImpl: () => ({ stdout: '', stderr: '', ...res }) }).onAccess;
    await assert.rejects(fail({ code: 5, stderr: 'ssm-automount: belegt: »/run/ssm-automount/patric/ha-1a2b« ist eingehängt\n' }).arm(armEntry), (err) => {
      assert.equal(err.code, 'BUSY');
      assert.match(err.message, /belegt/);
      return true;
    });
    await assert.rejects(fail({ code: 2, stderr: 'ssm-automount: Ungültiger Alias: »-x«\n' }).arm(armEntry), (err) => {
      assert.equal(err.code, 'MOUNT_FAILED');
      assert.equal(err.message, 'Bei Zugriff einhängen ließ sich nicht einrichten: Ungültiger Alias: »-x«');
      return true;
    });
    await assert.rejects(fail({ code: 1, stderr: 'sudo: a password is required\n' }).arm(armEntry), {
      code: 'MOUNT_FAILED',
      message: 'Dafür fehlt der Helfer: sudo bin/install-automount'
    });
    await assert.rejects(fail({ code: null, spawnError: 'ENOENT' }).arm(armEntry), {
      code: 'MOUNT_FAILED',
      message: 'Dafür fehlt der Helfer: sudo bin/install-automount'
    });
    await assert.rejects(fail({ code: null, timedOut: true }).arm(armEntry), (err) => {
      assert.equal(err.code, 'MOUNT_FAILED');
      assert.match(err.message, /Zeitüberschreitung/);
      return true;
    });
  });

  it('dauerhafte Helferfehler tragen das Dauerhaft-Kennzeichen, Exit 4, 5 und Zeitlimit nicht (Login-Lauf)', async () => {
    const call = (res) => setup({ runImpl: () => ({ stdout: '', stderr: '', ...res }) }).onAccess.arm(armEntry);
    const permanent = [
      { code: 1, stderr: 'sudo: a password is required\n' },
      { code: null, spawnError: 'ENOENT' },
      { code: 2, stderr: 'ssm-automount: Ungültiger Alias: »-x«\n' },
      { code: 3, stderr: 'ssm-automount: Falscher Eigentümer: »x«\n' }
    ];
    for (const res of permanent) await assert.rejects(call(res), { code: 'MOUNT_FAILED', permanent: true }, JSON.stringify(res));
    for (const res of [{ code: 4, stderr: 'x\n' }, { code: 5, stderr: 'belegt\n' }, { code: null, timedOut: true }]) {
      await assert.rejects(call(res), (err) => err.permanent !== true, JSON.stringify(res));
    }
  });

  it('disarm und unmount rufen den Helfer mit Namen (und --lazy)', async () => {
    const { state, onAccess } = setup();
    await onAccess.disarm('ha-1a2b');
    await onAccess.unmount('ha-1a2b');
    await onAccess.unmount('ha-1a2b', { lazy: true });
    assert.deepEqual(state.calls.map((c) => c.args), [
      ['-n', HELPER, 'disarm', 'ha-1a2b'],
      ['-n', HELPER, 'unmount', 'ha-1a2b'],
      ['-n', HELPER, 'unmount', 'ha-1a2b', '--lazy']
    ]);
  });

  it('unmount: belegt (Exit 5) → BUSY; disarm-Fehler → MOUNT_FAILED', async () => {
    const busy = setup({ runImpl: () => ({ code: 5, stdout: '', stderr: 'ssm-automount: belegt: »x«\n' }) }).onAccess;
    await assert.rejects(busy.unmount('ha-1a2b'), { code: 'BUSY' });
    const broken = setup({ runImpl: () => ({ code: 4, stdout: '', stderr: 'ssm-automount: Automount lässt sich nicht stoppen: »u«\n' }) }).onAccess;
    await assert.rejects(broken.disarm('ha-1a2b'), {
      code: 'MOUNT_FAILED',
      message: 'Bei Zugriff einhängen ließ sich nicht abbauen: Automount lässt sich nicht stoppen: »u«'
    });
  });
});

describe('createOnAccess: syncLink', () => {
  let home;
  let cleanup;
  let onAccess;
  let state;
  const tree = (name) => `${TREE}/${name}`;
  beforeEach(() => {
    ({ home, cleanup } = makeTempHome());
    ({ onAccess, state } = setup());
  });
  afterEach(() => cleanup());

  const busy = (target) => (err) => {
    assert.equal(err.code, 'MOUNT_FAILED');
    assert.equal(err.permanent, true);
    assert.equal(err.message, `Ziel ist belegt: ${target}`);
    return true;
  };

  it('legt den Link samt Elternordnern an; ein richtiger Link bleibt', () => {
    const target = path.join(home, 'projekte', 'ha', 'config');
    onAccess.syncLink(target, 'ha-1a2b', true);
    assert.equal(fs.readlinkSync(target), tree('ha-1a2b'));
    onAccess.syncLink(target, 'ha-1a2b', true);
    assert.equal(fs.readlinkSync(target), tree('ha-1a2b'));
  });

  it('ersetzt einen eigenen Link mit anderem Ziel', () => {
    const target = path.join(home, 'ziel');
    fs.symlinkSync(tree('alt-00000000'), target);
    onAccess.syncLink(target, 'ha-1a2b', true);
    assert.equal(fs.readlinkSync(target), tree('ha-1a2b'));
  });

  it('ersetzt einen leeren Ordner (alter Mountpunkt) durch den Link', () => {
    const target = path.join(home, 'ziel');
    fs.mkdirSync(target);
    onAccess.syncLink(target, 'ha-1a2b', true);
    assert.equal(fs.readlinkSync(target), tree('ha-1a2b'));
  });

  it('wirft bei Ordner mit Inhalt, Datei und fremdem Link und lässt sie stehen', () => {
    const full = path.join(home, 'voll');
    fs.mkdirSync(full);
    fs.writeFileSync(path.join(full, 'datei'), 'x');
    assert.throws(() => onAccess.syncLink(full, 'ha-1a2b', true), busy(full));
    assert.ok(fs.existsSync(path.join(full, 'datei')));

    const file = path.join(home, 'datei');
    fs.writeFileSync(file, 'x');
    assert.throws(() => onAccess.syncLink(file, 'ha-1a2b', true), busy(file));
    assert.equal(fs.readFileSync(file, 'utf8'), 'x');

    const foreign = path.join(home, 'fremd');
    fs.symlinkSync('/run/ssm-automount/anderer/ha-1a2b', foreign);
    assert.throws(() => onAccess.syncLink(foreign, 'ha-1a2b', true), busy(foreign));
    assert.equal(fs.readlinkSync(foreign), '/run/ssm-automount/anderer/ha-1a2b');
  });

  it('ein leerer Ordner, an dem laut /proc/mounts etwas eingehängt ist, bleibt stehen', () => {
    const target = path.join(home, 'ziel');
    fs.mkdirSync(target);
    state.proc = `systemd-1 ${target} autofs rw 0 0`;
    assert.throws(() => onAccess.syncLink(target, 'ha-1a2b', true), busy(target));
    assert.ok(fs.lstatSync(target).isDirectory());
    // Über einen verlinkten Elternordner: /proc/mounts nennt den echten Pfad.
    fs.mkdirSync(path.join(home, 'echt', 'leer'), { recursive: true });
    fs.symlinkSync(path.join(home, 'echt'), path.join(home, 'verlinkt'));
    const viaLink = path.join(home, 'verlinkt', 'leer');
    state.proc = `systemd-1 ${fs.realpathSync(home)}/echt/leer autofs rw 0 0`;
    assert.throws(() => onAccess.syncLink(viaLink, 'ha-1a2b', true), busy(viaLink));
    assert.ok(fs.lstatSync(viaLink).isDirectory());
  });

  it('false entfernt nur einen eigenen Link', () => {
    const own = path.join(home, 'eigen');
    fs.symlinkSync(tree('ha-1a2b'), own);
    onAccess.syncLink(own, 'ha-1a2b', false);
    assert.equal(fs.existsSync(own) || isLink(own), false);

    const foreign = path.join(home, 'fremd');
    fs.symlinkSync('/somewhere/else', foreign);
    onAccess.syncLink(foreign, 'ha-1a2b', false);
    assert.equal(fs.readlinkSync(foreign), '/somewhere/else');

    const dir = path.join(home, 'ordner');
    fs.mkdirSync(dir);
    onAccess.syncLink(dir, 'ha-1a2b', false);
    assert.ok(fs.lstatSync(dir).isDirectory());

    onAccess.syncLink(path.join(home, 'gibtsnicht'), 'ha-1a2b', false);
  });
});

function isLink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

describe('createOnAccess: mountNow und checkConnection', () => {
  const NAME = 'ha-1a2b';
  const MOUNTED = `systemd-1 ${TREE}/${NAME} autofs rw 0 0\nha:/ ${TREE}/${NAME} fuse.sshfs rw,user_id=0,group_id=0 0 0`;

  it('checkConnection: ssh als Benutzer mit BatchMode und Zeitlimit 15 s', async () => {
    const { state, onAccess } = setup();
    await onAccess.checkConnection('ha');
    assert.equal(state.calls[0].cmd, 'ssh');
    assert.deepEqual(state.calls[0].args, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '--', 'ha', 'true']);
    assert.equal(state.calls[0].opts.timeoutMs, 15000);
  });

  it('checkConnection: Fehler über runFailure, nie AUTH_REQUIRED', async () => {
    const denied = setup({ runImpl: () => ({ code: 255, stdout: '', stderr: 'patric@ha: Permission denied (publickey,password).\n' }) }).onAccess;
    await assert.rejects(denied.checkConnection('ha'), { code: 'MOUNT_FAILED', message: 'patric@ha: Permission denied (publickey,password).' });
    const slow = setup({ runImpl: () => ({ code: null, stdout: '', stderr: '', timedOut: true }) }).onAccess;
    await assert.rejects(slow.checkConnection('ha'), { code: 'TIMEOUT' });
  });

  it('Standard-Zugriff: ls -1 auf den Baumpfad über runFn mit Zeitlimit 35 s', async () => {
    const { state, onAccess } = setup({
      runImpl: (s, cmd) => {
        if (cmd === 'ls') s.proc = MOUNTED;
        return { code: 0, stdout: '', stderr: '' };
      }
    });
    await onAccess.mountNow({ name: NAME, alias: 'ha' });
    assert.deepEqual(state.calls.map((c) => [c.cmd, ...c.args]), [['ls', '-1', '--', `${TREE}/${NAME}/`]]);
    assert.equal(state.calls[0].opts.timeoutMs, 35000);
  });

  it('hängender Zugriff → Zeitlimit-Text', async () => {
    const { state, onAccess } = setup({ triggerFn: () => new Promise(() => {}), triggerTimeoutMs: 20 });
    await assert.rejects(onAccess.mountNow({ name: NAME, alias: 'ha' }), {
      code: 'TIMEOUT',
      message: 'Server antwortet nicht (Zeitlimit beim Einhängen).'
    });
    assert.deepEqual(state.calls.map((c) => c.cmd), ['ssh']);
    // Zeitlimit des Kindprozesses (run meldet timedOut) ergibt denselben Text.
    const killed = setup({ triggerFn: async () => ({ code: null, stdout: '', stderr: '', timedOut: true }) }).onAccess;
    await assert.rejects(killed.mountNow({ name: NAME, alias: 'ha' }), { code: 'TIMEOUT', message: 'Server antwortet nicht (Zeitlimit beim Einhängen).' });
  });

  it('zwei gleichzeitige Aufrufe teilen sich einen Zugriff; danach ist ein neuer Versuch möglich', async () => {
    const triggers = [];
    let release;
    const { state, onAccess } = setup({
      triggerFn: (p, opts) => {
        triggers.push([p, opts]);
        return new Promise((resolve) => {
          release = () => {
            state.proc = MOUNTED;
            resolve({ code: 0, stdout: '', stderr: '' });
          };
        });
      }
    });
    const first = onAccess.mountNow({ name: NAME, alias: 'ha' });
    const second = onAccess.mountNow({ name: NAME, alias: 'ha' });
    await new Promise((r) => setImmediate(r));
    release();
    await Promise.all([first, second]);
    assert.deepEqual(triggers, [[`${TREE}/${NAME}`, { timeoutMs: 35000 }]]);
    const third = onAccess.mountNow({ name: NAME, alias: 'ha' });
    await new Promise((r) => setImmediate(r));
    release();
    await third;
    assert.equal(triggers.length, 2);
  });

  it('Anmeldefehler bei der Verbindungsprüfung → MOUNT_FAILED mit dessen Text, nie AUTH_*', async () => {
    const { onAccess } = setup({
      triggerFn: async () => ({ code: 2, stdout: '', stderr: 'ls: Zugriff verweigert' }),
      runImpl: () => ({ code: 255, stdout: '', stderr: 'patric@ha: Permission denied (publickey).\n' })
    });
    await assert.rejects(onAccess.mountNow({ name: NAME, alias: 'ha' }), {
      code: 'MOUNT_FAILED',
      message: 'patric@ha: Permission denied (publickey).'
    });
  });

  it('Verbindung in Ordnung, aber nicht eingehängt → Text mit journalctl -u der Mount-Unit', async () => {
    for (const triggerFn of [async () => ({ code: 0, stdout: '', stderr: '' }), async () => ({ code: 2, stdout: '', stderr: 'ls: x' }), async () => { throw new Error('kaputt'); }]) {
      const { state, onAccess } = setup({ triggerFn });
      await assert.rejects(onAccess.mountNow({ name: NAME, alias: 'ha' }), {
        code: 'MOUNT_FAILED',
        message: 'Einhängen gescheitert. Details: journalctl -u run-ssm\\x2dautomount-patric-ha\\x2d1a2b.mount'
      });
      assert.deepEqual(state.calls.map((c) => c.cmd), ['ssh']);
    }
  });

  it('eingehängt trotz Fehler beim Zugriff zählt als Erfolg, ohne Verbindungsprüfung', async () => {
    const { state, onAccess } = setup({
      proc: MOUNTED,
      triggerFn: async () => ({ code: 2, stdout: '', stderr: 'ls: Zugriff verweigert' })
    });
    await onAccess.mountNow({ name: NAME, alias: 'ha' });
    assert.deepEqual(state.calls, []);
  });
});

describe('onAccessLinks', () => {
  it('Name im Helferbaum → absoluter Linkpfad, nur Ziele mit onAccess und ohne Nur-Konfiguration-Hosts', () => {
    const state = {
      configOnly: ['aus'],
      targets: [
        { kind: 'ssh', alias: 'ha', target: '~/p/ha', shared: true, onAccess: { idleMinutes: 10 } },
        { kind: 'ssh', alias: 'ha', path: '/addon_configs', target: '/home/patric/p/addons', shared: true, onAccess: { idleMinutes: 5 } },
        { kind: 'ssh', alias: 'ohne', target: '~/p/ohne', shared: true },
        { kind: 'ssh', alias: 'aus', target: '~/p/aus', shared: true, onAccess: { idleMinutes: 10 } }
      ]
    };
    assert.deepEqual(onAccessLinks(state, '/home/patric'), new Map([
      [onAccessName({ alias: 'ha' }), '/home/patric/p/ha'],
      [onAccessName({ alias: 'ha', path: '/addon_configs' }), '/home/patric/p/addons']
    ]));
    assert.deepEqual(onAccessLinks({}, '/home/patric'), new Map());
  });

  it('Ziel außerhalb des Home oder im Basisverzeichnis (unbrauchbar) fehlt in der Liste', () => {
    const state = {
      targets: [
        { kind: 'ssh', alias: 'gut', target: '~/p/gut', shared: true, onAccess: { idleMinutes: 10 } },
        { kind: 'ssh', alias: 'fremd', target: '/etc/fremd', shared: true, onAccess: { idleMinutes: 10 } },
        { kind: 'ssh', alias: 'basis', target: '~/mnt/basis', shared: true, onAccess: { idleMinutes: 10 } }
      ]
    };
    assert.deepEqual(onAccessLinks(state, '/home/patric'), new Map([[onAccessName({ alias: 'gut' }), '/home/patric/p/gut']]));
  });
});

describe('onAccessName: Namen bestehender Units bleiben byte-gleich', () => {
  // Die Bildung vor der Wiederverwendung von partialMountName, wörtlich als Referenz.
  function referenceName({ alias, path: remotePath }) {
    const raw = remotePath === undefined ? alias : `${alias}.${remotePath.replace(/^\//, '').replaceAll('/', '-')}`;
    let slug = raw.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 55);
    if (!/^[a-z0-9]/.test(slug)) slug = `x${slug}`.slice(0, 55);
    return `${slug}-${hex(entryKey({ kind: 'ssh', alias, path: remotePath }))}`;
  }

  it('liefert für Ganz-Host und viele Pfade denselben Namen wie die frühere Bildung', () => {
    const paths = [
      undefined, '/', '/opt', '/opt/app', '/opt/app/sub/dir', '/a b/c', '/Gross/Klein', '/ä/ö', '/a.b/c_d-e', '/.hidden', '/-x', '/a/b/',
      `/${'x'.repeat(80)}`, '/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t/u/v/w/x/y/z/0/1/2/3/4/5/6/7/8/9', '/$HOME/`x`/(y)'
    ];
    for (const alias of ['ha', 'HA', 'nas-1', 'a.b', 'Server_2']) {
      for (const p of paths) {
        assert.equal(onAccessName({ alias, path: p }), referenceName({ alias, path: p }), `${alias} ${p}`);
      }
    }
  });
});

describe('remotePathAllowed: spiegelt die Prüfung in system/ssm-automount', () => {
  const allowed = ['/', '/opt', '/opt/app', '/opt/app/', '/a b/c', '/ä/ö', '/a..b', '/..a/b', '/a/b..', '/.hidden', '/a/./b', '/a//b', "/it's", '/a;b|c', '/$x`y`', '/a\u0080b'];
  const refused = ['', 'opt', 'a/b', '/a,b', ',', '/a\\b', '/a/../b', '/..', '/../a', '/a/..', '/a/../', '/a\nb', '/a\tb', '/a\u0000b', '/a\u007fb', '/a\u001fb', null, undefined, 5, {}];

  it('lässt die erlaubten Pfade zu', () => {
    for (const p of allowed) assert.equal(remotePathAllowed(p), true, JSON.stringify(p));
  });

  it('lehnt die übrigen ab', () => {
    for (const p of refused) assert.equal(remotePathAllowed(p), false, JSON.stringify(p));
  });
});

describe('createOnAccess: vorab gelesene Texte', () => {
  it('state, mountedLinks und fstabAt nehmen übergebene Texte statt selbst zu lesen', () => {
    const { onAccess } = setup({ proc: '', fstab: '' });
    assert.equal(onAccess.state('ha-22222222'), 'off');
    assert.equal(onAccess.state('ha-22222222', PROC), 'mounted');
    assert.equal(onAccess.mountedLinks(new Map([['ha-22222222', '/home/patric/ha']]), PROC).length, 1);
    const target = '/home/patric/projekte/homeassistant/config';
    assert.equal(onAccess.fstabAt(target), null);
    assert.deepEqual(onAccess.fstabAt(target, { fstabText: PATRIC_FSTAB, procMountsText: '' }), { unit: 'home-patric-projekte-homeassistant-config.automount' });
  });

  it('readProcMounts und readFstabText liefern die Quellen; eine unlesbare fstab ist leer', () => {
    const { onAccess } = setup({ proc: PROC, fstab: PATRIC_FSTAB });
    assert.equal(onAccess.readProcMounts(), PROC);
    assert.equal(onAccess.readFstabText(), PATRIC_FSTAB);
    const broken = createOnAccess({ user: 'patric', uid: 1000, readProcMounts: () => '', readFstab: () => { throw new Error('weg'); } });
    assert.equal(broken.readFstabText(), '');
  });
});
