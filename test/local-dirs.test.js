import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { listLocalDirs } from '../server/localDirs.js';

// Ordnerauswahl im Ziel-Dialog: Unterordner eines Ordners im Home-Verzeichnis.
describe('listLocalDirs', () => {
  async function withHome(fn) {
    const { home, cleanup } = makeTempHome();
    try {
      for (const dir of ['projekte/b', 'projekte/a', 'Musik', '.config', 'mnt/ha', 'auto']) fs.mkdirSync(path.join(home, dir), { recursive: true });
      fs.writeFileSync(path.join(home, 'datei.txt'), 'x');
      fs.symlinkSync(path.join(home, 'projekte'), path.join(home, 'link'));
      return await fn(home);
    } finally {
      cleanup();
    }
  }
  const opts = (home, extra = {}) => ({ home, base: path.join(home, 'mnt'), procMountsText: '', ...extra });

  it('listet nur Ordner, sortiert ohne Beachtung der Schreibweise, versteckte eingeschlossen', () =>
    withHome(async (home) => {
      const res = await listLocalDirs('', opts(home));
      assert.deepEqual(res.dirs.map((d) => d.name), ['.config', 'auto', 'mnt', 'Musik', 'projekte']);
      assert.equal(res.truncated, false);
      assert.deepEqual((await listLocalDirs('projekte', opts(home))).dirs.map((d) => d.name), ['a', 'b']);
    }));

  it('markiert das Basisverzeichnis und alles darin als gesperrt', () =>
    withHome(async (home) => {
      const top = await listLocalDirs('', opts(home));
      assert.equal(top.dirs.find((d) => d.name === 'mnt').blocked, true);
      assert.equal(top.dirs.find((d) => d.name === 'projekte').blocked, false);
      assert.equal((await listLocalDirs('mnt', opts(home))).dirs.find((d) => d.name === 'ha').blocked, true);
    }));

  it('liest keinen eingehängten Ordner (Automount würde sonst einhängen) und kennzeichnet Mountpunkte', () =>
    withHome(async (home) => {
      const real = fs.realpathSync(home);
      const procMountsText = `systemd-1 ${real}/auto autofs rw 0 0\nha:/ ${real}/projekte/a fuse.sshfs rw 0 0`;
      const top = await listLocalDirs('', opts(home, { procMountsText }));
      assert.equal(top.dirs.find((d) => d.name === 'auto').mounted, true);
      assert.equal(top.dirs.find((d) => d.name === 'Musik').mounted, false);
      assert.deepEqual(await listLocalDirs('auto', opts(home, { procMountsText })), { dirs: [], truncated: false, mounted: true });
      assert.equal((await listLocalDirs('projekte', opts(home, { procMountsText }))).dirs.find((d) => d.name === 'a').mounted, true);
    }));

  it('fehlender Ordner oder Datei: leere Liste mit missing', () =>
    withHome(async (home) => {
      assert.deepEqual(await listLocalDirs('gibtsnicht', opts(home)), { dirs: [], truncated: false, missing: true });
      assert.deepEqual(await listLocalDirs('datei.txt', opts(home)), { dirs: [], truncated: false, missing: true });
    }));

  it('begrenzt die Liste', () =>
    withHome(async (home) => {
      const res = await listLocalDirs('', opts(home, { limit: 2 }));
      assert.deepEqual(res.dirs.map((d) => d.name), ['.config', 'auto']);
      assert.equal(res.truncated, true);
    }));

  it('weist Pfade außerhalb des Home und ungültige Eingaben ab', () =>
    withHome(async (home) => {
      for (const rel of ['..', 'projekte/../..', '/etc', '~/x', 'a\nb', 'a\\b', 5, null]) {
        await assert.rejects(() => listLocalDirs(rel, opts(home)), (err) => err.code === 'INVALID', String(rel));
      }
    }));
});
