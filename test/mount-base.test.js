import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkMountBase, migrateFrom } from '../server/mountBase.js';
import { emptyState, setTarget } from '../server/state.js';

const home = '/home/u';

// Fakes für checkMountBase: dirs = vorhandene Ordner mit Inhalt, links = Symlinks (Pfad → echter Pfad).
function fsFake({ dirs = {}, links = {}, mkdirError } = {}) {
  const made = [];
  const realpath = async (p) => {
    for (const [link, real] of Object.entries(links)) {
      if (p === link || p.startsWith(`${link}/`)) return real + p.slice(link.length);
    }
    if (p === home || p in dirs) return p;
    throw Object.assign(new Error(`ENOENT ${p}`), { code: 'ENOENT' });
  };
  const readdir = async (p) => {
    if (p in dirs) return dirs[p];
    throw Object.assign(new Error(`ENOENT ${p}`), { code: 'ENOENT' });
  };
  const mkdir = async (p) => {
    if (mkdirError) throw mkdirError;
    made.push(p);
  };
  return { realpath, readdir, mkdir, made };
}

describe('checkMountBase', () => {
  const check = (raw, { state = emptyState(), proc = '', ...fake } = {}) => {
    const f = fsFake(fake);
    return checkMountBase(raw, { home, state, readProcMounts: () => proc, ...f }).then((r) => ({ r, made: f.made }));
  };

  it('nimmt ein neues Verzeichnis im Home an und legt es an', async () => {
    const { r, made } = await check('~/netz');
    assert.deepEqual(r, { ok: true, stored: '~/netz', path: '/home/u/netz' });
    assert.deepEqual(made, ['/home/u/netz']);
  });

  it('akzeptiert ein vorhandenes leeres Verzeichnis', async () => {
    const { r } = await check('~/netz', { dirs: { '/home/u/netz': [] } });
    assert.equal(r.ok, true);
  });

  it('Review Focus 4: lehnt ab und legt nichts an – nicht leer, in einem Mount, Ziel-Konflikt, Symlink nach außen', async () => {
    let res = await check('~/Dokumente', { dirs: { '/home/u/Dokumente': ['a.txt'] } });
    assert.deepEqual(res.r, { ok: false, message: 'Das neue Basisverzeichnis ist nicht leer: /home/u/Dokumente' });
    assert.deepEqual(res.made, []);

    res = await check('~/mnt/ssh/x', { proc: 'ssh:/ /home/u/mnt/ssh fuse.sshfs rw 0 0\n' });
    assert.deepEqual(res.r, { ok: false, message: 'Das neue Basisverzeichnis liegt in einem eingehängten Laufwerk: /home/u/mnt/ssh' });
    assert.deepEqual(res.made, []);

    const state = setTarget(emptyState(), { kind: 'ssh', alias: 'a', path: '/p' }, '~/netz/a');
    res = await check('~/netz', { state });
    assert.deepEqual(res.r, { ok: false, message: 'Im neuen Basisverzeichnis liegt das Ziel von a: /p.' });

    res = await check('~/netz', { links: { '/home/u/netz': '/data/netz' } });
    assert.deepEqual(res.r, {
      ok: false,
      message: 'Basisverzeichnis führt über einen symbolischen Link aus dem Home-Verzeichnis heraus: ~/netz → /data/netz'
    });
    assert.deepEqual(res.made, []);
  });

  it('ignoriert Mountpunkte außerhalb des Home (z. B. /home als eigene Partition)', async () => {
    const { r } = await check('~/netz', { proc: '/dev/sda2 /home ext4 rw 0 0\n/dev/sda3 /home/u ext4 rw 0 0\n' });
    assert.equal(r.ok, true);
  });

  it('meldet Fehler der Grundprüfung und beim Anlegen', async () => {
    assert.equal((await check('/etc/x')).r.message, 'Das Basisverzeichnis muss im Home-Verzeichnis liegen.');
    const { r } = await check('~/netz', { mkdirError: Object.assign(new Error('EACCES'), { code: 'EACCES' }) });
    assert.deepEqual(r, { ok: false, message: 'Basisverzeichnis kann nicht angelegt werden: /home/u/netz' });
  });

  it('löst einen Symlink innerhalb des Home zum echten Pfad auf', async () => {
    const { r } = await check('~/netz', { links: { '/home/u/netz': '/home/u/platte/netz' } });
    assert.deepEqual(r, { ok: true, stored: '~/netz', path: '/home/u/platte/netz' });
  });
});

describe('migrateFrom', () => {
  const OLD = '/home/u/mnt';

  function setup({ proc, unmountError = {}, mountError = {}, hosts = ['web', 'fhem', 'nas'] } = {}) {
    const calls = [];
    const mounts = {
      unmount: async (alias, opts) => {
        calls.push(['unmount', alias, opts?.path]);
        if (unmountError[alias]) throw unmountError[alias];
      },
      mount: async (alias, opts) => {
        calls.push(['mount', alias, opts?.path, opts?.password]);
        if (mountError[alias]) throw mountError[alias];
        return { mountpoint: opts?.path ? `/home/u/netz/${alias}.x` : `/home/u/netz/${alias}` };
      }
    };
    const deps = {
      readProcMounts: () => proc,
      mounts,
      smb: { list: () => [] },
      mountRoot: '/r',
      findHost: (alias) => (hosts.includes(alias) ? { alias } : null),
      resolveCreds: async (host) => (host.alias === 'web' ? { password: 'geheim' } : {}),
      rmdir: async (p) => calls.push(['rmdir', p])
    };
    return { deps, calls };
  }

  const coded = (code, message = code) => Object.assign(new Error(message), { code });

  it('zieht ganze Hosts und Ordner um und räumt die alten Ordner weg', async () => {
    const { deps, calls } = setup({
      proc: 'web:/ /home/u/mnt/web fuse.sshfs rw 0 0\nfhem:/opt/fhem/ /home/u/mnt/fhem.opt-fhem fuse.sshfs rw 0 0\n'
    });
    const res = await migrateFrom(OLD, deps);
    assert.equal(res.pending, false);
    assert.deepEqual(res.results.map((r) => [r.key, r.status, r.mountpoint]), [
      ['web', 'moved', '/home/u/netz/web'],
      ['fhem:/opt/fhem', 'moved', '/home/u/netz/fhem.x']
    ]);
    assert.deepEqual(calls, [
      ['unmount', 'web', undefined], ['rmdir', '/home/u/mnt/web'], ['mount', 'web', undefined, 'geheim'],
      ['unmount', 'fhem', '/opt/fhem'], ['rmdir', '/home/u/mnt/fhem.opt-fhem'], ['mount', 'fhem', '/opt/fhem', undefined]
    ]);
  });

  it('Review Focus 1: belegt bleibt stehen und hält den Umzug offen', async () => {
    const { deps, calls } = setup({ proc: 'web:/ /home/u/mnt/web fuse.sshfs rw 0 0\n', unmountError: { web: coded('BUSY', 'belegt') } });
    const res = await migrateFrom(OLD, deps);
    assert.deepEqual(res.results.map((r) => [r.status, r.message]), [['busy', 'belegt']]);
    assert.equal(res.pending, true);
    assert.deepEqual(calls, [['unmount', 'web', undefined]]);
  });

  it('Review Focus 2: Wiedereinhängen scheitert → remount_failed, kein offener Umzug', async () => {
    const { deps } = setup({ proc: 'fhem:/ /home/u/mnt/fhem fuse.sshfs rw 0 0\n', mountError: { fhem: coded('AUTH_REQUIRED') } });
    const res = await migrateFrom(OLD, deps);
    assert.deepEqual(res.results.map((r) => [r.status, r.message]), [['remount_failed', 'Anmeldung nötig – bitte normal einhängen.']]);
    assert.equal(res.pending, false);
  });

  it('überspringt unbekannte Hosts und von Hand eingehängte Ganz-Host-Mounts', async () => {
    const { deps, calls } = setup({
      proc: 'weg:/ /home/u/mnt/weg fuse.sshfs rw 0 0\nnas:/volume1 /home/u/mnt/nas fuse.sshfs rw 0 0\n'
    });
    const res = await migrateFrom(OLD, deps);
    assert.deepEqual(res.results.map((r) => [r.key, r.status, r.message]), [
      ['weg', 'skipped', 'Host nicht in der SSH-Konfiguration'],
      ['nas', 'skipped', 'von Hand eingehängt (Quelle nas:/volume1), wird nicht umgezogen']
    ]);
    assert.equal(res.pending, false);
    assert.deepEqual(calls, []);
  });

  it('anderer Aushänge-Fehler → failed und offener Umzug', async () => {
    const { deps } = setup({ proc: 'web:/ /home/u/mnt/web fuse.sshfs rw 0 0\n', unmountError: { web: coded('UNMOUNT_FAILED', 'kaputt') } });
    const res = await migrateFrom(OLD, deps);
    assert.deepEqual(res.results.map((r) => [r.status, r.message]), [['failed', 'kaputt']]);
    assert.equal(res.pending, true);
  });

  it('SMB: entfernt eigene Links im alten Verzeichnis und meldet den neuen Link bzw. »belegt«', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mount-base-smb-'));
    try {
      const old = path.join(root, 'mnt');
      fs.mkdirSync(old);
      fs.symlinkSync('/r/nas/Filme', path.join(old, 'nas-Filme'));
      fs.symlinkSync('/tmp', path.join(old, 'fremd'));
      const { deps } = setup({ proc: '' });
      deps.smb = {
        list: () => [
          { host: 'nas', share: 'Filme', mountpoint: '/r/nas/Filme', linkPath: path.join(root, 'netz', 'nas-Filme') },
          { host: 'nas', share: 'Musik', mountpoint: '/r/nas/Musik' },
          { host: 'nas', share: 'Fotos', mountpoint: '/r/nas/Fotos', linkPath: '/home/u/p/fotos' }
        ]
      };
      deps.linkTargets = new Map([['nas/fotos', '/home/u/p/fotos']]);
      const res = await migrateFrom(old, deps);
      assert.ok(!fs.existsSync(path.join(old, 'nas-Filme')), 'eigener Link entfernt');
      assert.equal(fs.readlinkSync(path.join(old, 'fremd')), '/tmp', 'fremder Link bleibt');
      assert.deepEqual(res.results.map((r) => [r.key, r.status]), [['nas/Filme', 'moved'], ['nas/Musik', 'link_blocked']]);
      assert.equal(res.pending, false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
