import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {
  parseCifsMounts,
  parseSmbclientList,
  syncLinks,
  createSmb,
  buildSmbView,
  buildSmbHosts,
  defaultProbe,
  foreignMountAt
} from '../server/smb.js';

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------

const MOUNT_ROOT = '/r';
const HELPER = '/usr/local/sbin/ssm-cifs';

function setup({ procMountsText = '', runImpl, probe = async () => true, helper = HELPER } = {}) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smb-test-'));
  const state = { calls: [], procText: procMountsText };
  const run = async (cmd, args, opts) => {
    state.calls.push({ cmd, args, opts });
    return runImpl ? runImpl(state, cmd, args, opts) : { code: 0, stdout: '', stderr: '' };
  };
  const smb = createSmb({
    base: baseDir,
    mountRoot: MOUNT_ROOT,
    run,
    readProcMounts: () => state.procText,
    probe,
    helper
  });
  const cleanup = () => { try { fs.rmSync(baseDir, { recursive: true }); } catch {} };
  return { state, smb, baseDir, cleanup };
}

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (e) => e instanceof Error && e.code === code, code);
}

function symlinkExists(p) {
  try { fs.lstatSync(p); return true; } catch { return false; }
}

// ---------------------------------------------------------------------------
// foreignMountAt
// ---------------------------------------------------------------------------

describe('foreignMountAt', () => {
  const proc = [
    'nas:/ /m/x fuse.sshfs rw 0 0',
    'srv:/export /m/n nfs rw 0 0',
    '//nas/a\\040b /r/nas/a\\040b cifs rw 0 0'
  ].join('\n');

  it('meldet einen Eintrag mit anderem Dateisystemtyp am genauen Pfad', () => {
    assert.deepEqual(foreignMountAt(proc, '/m/n', 'fuse.sshfs'), { fstype: 'nfs', source: 'srv:/export' });
    assert.deepEqual(foreignMountAt(proc, '/m/x', 'cifs'), { fstype: 'fuse.sshfs', source: 'nas:/' });
  });

  it('übergeht eigenen Dateisystemtyp, andere Pfade und dekodiert Oktal-Escapes', () => {
    assert.equal(foreignMountAt(proc, '/m/x', 'fuse.sshfs'), null);
    assert.equal(foreignMountAt(proc, '/m', 'cifs'), null);
    assert.equal(foreignMountAt(proc, '/m/n/tief', 'cifs'), null);
    assert.equal(foreignMountAt(proc, '/r/nas/a b', 'cifs'), null);
    assert.deepEqual(foreignMountAt(proc, '/r/nas/a b', 'fuse.sshfs'), { fstype: 'cifs', source: '//nas/a b' });
    assert.equal(foreignMountAt('', '/m/x', 'cifs'), null);
  });
});

// ---------------------------------------------------------------------------
// parseCifsMounts
// ---------------------------------------------------------------------------

describe('parseCifsMounts', () => {
  it('erkennt CIFS-Einträge mit Leerzeichen und ignoriert Fremdes', () => {
    const text = [
      '//nas/Meine\\040Fotos /r/nas/Meine\\040Fotos cifs rw 0 0',
      '//nas/x /r/anders cifs rw 0 0',           // Mountpunkt nur 1 Ebene unter /r
      '//nas/x/sub /r/nas/x cifs rw 0 0',        // Quelle hat 3 Segmente
      'srv:/ /m/srv fuse.sshfs rw 0 0'           // anderer fstype
    ].join('\n');
    const result = parseCifsMounts(text, '/r');
    assert.deepEqual(result, [
      { host: 'nas', share: 'Meine Fotos', mountpoint: '/r/nas/Meine Fotos' }
    ]);
  });

  it('ignoriert Einträge mit ungültigem Host oder Freigabename', () => {
    const text = [
      '//bad host/x /r/bad host/x cifs rw 0 0',
      '//nas/../x /r/nas/../x cifs rw 0 0',
      '//nas/gut /r/nas/gut cifs rw 0 0'
    ].join('\n');
    assert.equal(parseCifsMounts(text, '/r').length, 1);
    assert.equal(parseCifsMounts(text, '/r')[0].share, 'gut');
  });
});

// ---------------------------------------------------------------------------
// syncLinks
// ---------------------------------------------------------------------------

describe('syncLinks', () => {
  it('legt eigene Links an, ersetzt falsche Ziele, entfernt verwaiste und lässt Fremdes stehen', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'synclinks-test-'));
    try {
      const mountRoot = '/r';

      // Vorbereitungen
      fs.mkdirSync(path.join(base, 'nas-daten'));
      fs.symlinkSync('/tmp', path.join(base, 'pve1'));
      fs.symlinkSync('/r/nas/alt', path.join(base, 'nas-alt'));

      const mounted = [{ host: 'nas', share: 'Meine Fotos', mountpoint: '/r/nas/Meine Fotos' }];
      const links = syncLinks(base, mountRoot, mounted);

      // Ordner und fremder Link unverändert
      assert.ok(fs.statSync(path.join(base, 'nas-daten')).isDirectory(), 'Ordner muss bleiben');
      assert.equal(fs.readlinkSync(path.join(base, 'pve1')), '/tmp', 'fremder Link muss bleiben');

      // Verwaister eigener Link entfernt
      assert.ok(!symlinkExists(path.join(base, 'nas-alt')), 'nas-alt muss weg sein');

      // Neuer Link angelegt
      assert.equal(
        fs.readlinkSync(path.join(base, 'nas-Meine Fotos')),
        '/r/nas/Meine Fotos',
        'Link nas-Meine Fotos muss auf Mountpunkt zeigen'
      );

      // Rückgabe enthält den Link
      assert.equal(links.get('nas/meine fotos'), path.join(base, 'nas-Meine Fotos'));

      // Mount 'daten' – Name belegt durch Ordner → kein Link, kein Wurf
      let err = null;
      let links2;
      try {
        links2 = syncLinks(base, mountRoot, [{ host: 'nas', share: 'daten', mountpoint: '/r/nas/daten' }]);
      } catch (e) {
        err = e;
      }
      assert.equal(err, null, 'syncLinks darf nicht werfen');
      assert.ok(!links2.has('nas/daten'), 'kein Link wenn Name belegt');
    } finally {
      fs.rmSync(base, { recursive: true });
    }
  });

  it('legt base bei Bedarf an und erzeugt den Link', () => {
    const base = path.join(os.tmpdir(), `synclinks-mkdir-${Date.now()}`);
    try {
      assert.ok(!fs.existsSync(base), 'base darf vorher nicht existieren');
      const mounted = [{ host: 'nas', share: 'x', mountpoint: '/r/nas/x' }];
      const links = syncLinks(base, '/r', mounted);
      assert.ok(fs.existsSync(base), 'base muss jetzt existieren');
      assert.equal(links.get('nas/x'), path.join(base, 'nas-x'));
      assert.equal(fs.readlinkSync(path.join(base, 'nas-x')), '/r/nas/x');
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('ersetzt eigene Links mit falschem Ziel', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'synclinks-replace-'));
    try {
      const mountRoot = '/r';
      // Eigener Link mit falschem Ziel
      fs.symlinkSync('/r/nas/alt-ziel', path.join(base, 'nas-x'));
      const mounted = [{ host: 'nas', share: 'x', mountpoint: '/r/nas/x' }];
      const links = syncLinks(base, mountRoot, mounted);
      assert.equal(fs.readlinkSync(path.join(base, 'nas-x')), '/r/nas/x');
      assert.equal(links.get('nas/x'), path.join(base, 'nas-x'));
    } finally {
      fs.rmSync(base, { recursive: true });
    }
  });
});

// ---------------------------------------------------------------------------
// createSmb.list
// ---------------------------------------------------------------------------

describe('createSmb.list', () => {
  it('liefert linkPath nur bei vorhandenem Link', () => {
    const { smb, baseDir, cleanup } = setup({
      procMountsText: [
        '//nas/Musik /r/nas/Musik cifs rw 0 0',
        '//nas/daten /r/nas/daten cifs rw 0 0'
      ].join('\n')
    });
    try {
      // Name 'nas-daten' durch Ordner belegen
      fs.mkdirSync(path.join(baseDir, 'nas-daten'));
      const result = smb.list();
      const musik = result.find((m) => m.share === 'Musik');
      const daten = result.find((m) => m.share === 'daten');
      assert.ok(musik && 'linkPath' in musik, 'Musik muss linkPath haben');
      assert.equal(musik.linkPath, path.join(baseDir, 'nas-Musik'));
      assert.ok(daten && !('linkPath' in daten), 'daten darf kein linkPath haben');
    } finally {
      cleanup();
    }
  });

  it('liefert [] bei leerem /proc/mounts', () => {
    const { smb, cleanup } = setup();
    try {
      assert.deepEqual(smb.list(), []);
    } finally {
      cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// createSmb.mount
// ---------------------------------------------------------------------------

describe('createSmb.mount', () => {
  it('ruft sudo -n helper mount mit drei stdin-Zeilen auf', async () => {
    const { state, smb, cleanup } = setup({
      runImpl: (st) => {
        st.procText = '//nas/Musik /r/nas/Musik cifs rw 0 0\n';
        return { code: 0, stdout: '', stderr: '' };
      }
    });
    try {
      const res = await smb.mount({ host: 'nas', share: 'Musik', user: 'patric', domain: 'WG', password: 'geheim' });
      assert.equal(state.calls.length, 1);
      const call = state.calls[0];
      assert.equal(call.cmd, 'sudo');
      assert.deepEqual(call.args, ['-n', HELPER, 'mount', 'nas', 'Musik']);
      assert.equal(call.opts.input, 'patric\nWG\ngeheim\n');
      assert.equal(call.opts.timeoutMs, 25000);
      assert.equal(call.opts.env.LC_ALL, 'C');
      // Passwort nie in args
      assert.ok(!JSON.stringify(call.args).includes('geheim'));
      assert.equal(res.host, 'nas');
      assert.equal(res.share, 'Musik');
      assert.equal(res.mountpoint, '/r/nas/Musik');
      assert.ok('linkPath' in res);
    } finally {
      cleanup();
    }
  });

  it('mount ohne Zugangsdaten sendet leere Zeilen (Gast)', async () => {
    const { state, smb, cleanup } = setup({
      runImpl: (st) => {
        st.procText = '//nas/x /r/nas/x cifs rw 0 0\n';
        return { code: 0, stdout: '', stderr: '' };
      }
    });
    try {
      await smb.mount({ host: 'nas', share: 'x' });
      assert.equal(state.calls[0].opts.input, '\n\n\n');
    } finally {
      cleanup();
    }
  });

  it('mount mit Passwort ohne Benutzer → INVALID ohne run', async () => {
    const { state, smb, cleanup } = setup();
    try {
      await rejectsWith(smb.mount({ host: 'nas', share: 'x', password: 'geheim' }), 'INVALID');
      assert.equal(state.calls.length, 0);
    } finally {
      cleanup();
    }
  });

  it('mount ordnet mount error(13) nach Quelle zu', async () => {
    const runErrno13 = () => ({
      code: 32, stdout: '', stderr: 'mount error(13): Permission denied'
    });
    // ohne Passwort → AUTH_REQUIRED
    const { smb: s1, cleanup: c1 } = setup({ runImpl: runErrno13 });
    try {
      await rejectsWith(s1.mount({ host: 'nas', share: 'x' }), 'AUTH_REQUIRED');
    } finally { c1(); }

    // mit Passwort → AUTH_FAILED
    const { smb: s2, cleanup: c2 } = setup({ runImpl: runErrno13 });
    try {
      await rejectsWith(s2.mount({ host: 'nas', share: 'x', user: 'max', password: 'pw' }), 'AUTH_FAILED');
    } finally { c2(); }

    // sudo-Warnung + mount error(13) → AUTH, nicht NOT_INSTALLED
    const { smb: s3, cleanup: c3 } = setup({
      runImpl: () => ({
        code: 1, stdout: '', stderr: 'sudo: unable to resolve host x\nmount error(13): Permission denied'
      })
    });
    try {
      await rejectsWith(s3.mount({ host: 'nas', share: 'x' }), 'AUTH_REQUIRED');
    } finally { c3(); }
  });

  it('mount ordnet 110/111/112/113 UNREACHABLE, 2/6 »nicht gefunden« und 95 SMB1-Hinweis zu', async () => {
    for (const errno of [110, 111, 112, 113]) {
      const { smb, cleanup } = setup({
        runImpl: () => ({ code: 32, stdout: '', stderr: `mount error(${errno}): Connection timed out` })
      });
      try {
        await rejectsWith(smb.mount({ host: 'nas', share: 'x' }), 'UNREACHABLE');
      } finally { cleanup(); }
    }

    for (const errno of [2, 6]) {
      const { smb, cleanup } = setup({
        runImpl: () => ({ code: 32, stdout: '', stderr: `mount error(${errno}): No such file or directory` })
      });
      try {
        await assert.rejects(
          smb.mount({ host: 'nas', share: 'x' }),
          (e) => e.code === 'MOUNT_FAILED' && e.message.includes('nicht gefunden')
        );
      } finally { cleanup(); }
    }

    const { smb: smb95, cleanup: c95 } = setup({
      runImpl: () => ({ code: 32, stdout: '', stderr: 'mount error(95): Operation not supported' })
    });
    try {
      await assert.rejects(
        smb95.mount({ host: 'nas', share: 'x' }),
        (e) => e.code === 'MOUNT_FAILED' && e.message.includes('SMB1')
      );
    } finally { c95(); }
  });

  it('mount meldet NOT_INSTALLED bei sudo-Verweigerung oder fehlendem sudo', async () => {
    // sudo: a password is required → NOT_INSTALLED
    const { smb: s1, cleanup: c1 } = setup({
      runImpl: () => ({ code: 1, stdout: '', stderr: 'sudo: a password is required' })
    });
    try {
      await assert.rejects(
        s1.mount({ host: 'nas', share: 'x' }),
        (e) => e.code === 'NOT_INSTALLED' && e.message.includes('install-cifs')
      );
    } finally { c1(); }

    // spawnError: ENOENT → NOT_INSTALLED
    const { smb: s2, cleanup: c2 } = setup({
      runImpl: () => ({ code: null, stdout: '', stderr: '', spawnError: 'ENOENT' })
    });
    try {
      await assert.rejects(
        s2.mount({ host: 'nas', share: 'x' }),
        (e) => e.code === 'NOT_INSTALLED' && e.message.includes('install-cifs')
      );
    } finally { c2(); }

    // Echte sudo-Meldung »Sorry, user … is not allowed to execute …« → NOT_INSTALLED
    const { smb: s3, cleanup: c3 } = setup({
      runImpl: () => ({
        code: 1, stdout: '',
        stderr: "Sorry, user patric is not allowed to execute '/usr/local/sbin/ssm-cifs mount nas x' as root on host."
      })
    });
    try {
      await assert.rejects(
        s3.mount({ host: 'nas', share: 'x' }),
        (e) => e.code === 'NOT_INSTALLED' && e.message.includes('install-cifs')
      );
    } finally { c3(); }

    // Echte sudo-Meldung »Sorry, try again.« → NOT_INSTALLED
    const { smb: s4, cleanup: c4 } = setup({
      runImpl: () => ({ code: 1, stdout: '', stderr: 'Sorry, try again.' })
    });
    try {
      await assert.rejects(
        s4.mount({ host: 'nas', share: 'x' }),
        (e) => e.code === 'NOT_INSTALLED' && e.message.includes('install-cifs')
      );
    } finally { c4(); }

    // sudo-Warnung (kein Muster) + mount error(13) → AUTH_*, nicht NOT_INSTALLED
    // (wird im test »mount ordnet mount error(13) nach Quelle zu« abgedeckt)
  });

  it('mount meldet TIMEOUT bei Exit 124 und bei timedOut', async () => {
    const { smb: s1, cleanup: c1 } = setup({
      runImpl: () => ({ code: 124, stdout: '', stderr: '' })
    });
    try {
      await rejectsWith(s1.mount({ host: 'nas', share: 'x' }), 'TIMEOUT');
    } finally { c1(); }

    const { smb: s2, cleanup: c2 } = setup({
      runImpl: () => ({ code: null, stdout: '', stderr: '', timedOut: true })
    });
    try {
      await rejectsWith(s2.mount({ host: 'nas', share: 'x' }), 'TIMEOUT');
    } finally { c2(); }
  });

  it('mount gilt nach Zeitüberschreitung als eingehängt, wenn die Freigabe in /proc/mounts steht', async () => {
    const { smb, cleanup } = setup({
      runImpl: (st) => {
        st.procText = '//nas/x /r/nas/x cifs rw 0 0\n';
        return { code: null, stdout: '', stderr: '', timedOut: true };
      }
    });
    try {
      const res = await smb.mount({ host: 'nas', share: 'x' });
      assert.equal(res.mountpoint, '/r/nas/x');
    } finally { cleanup(); }
  });

  it('mount meldet einen fremd belegten Mountpunkt, ohne den Helfer aufzurufen', async () => {
    const { smb, state, cleanup } = setup({ procMountsText: 'nas:/ /r/nas/x fuse.sshfs rw 0 0\n' });
    try {
      await assert.rejects(smb.mount({ host: 'nas', share: 'x' }), {
        code: 'MOUNT_FAILED',
        message: 'Mountpunkt /r/nas/x wird bereits von fuse.sshfs (nas:/) belegt.'
      });
      assert.equal(state.calls.length, 0);
    } finally { cleanup(); }
  });

  it('meldet Fremdbelegung vor probe und Helfer', async () => {
    let probes = 0;
    const { smb, state, cleanup } = setup({
      procMountsText: 'srv:/export /r/nas/x nfs rw 0 0\n',
      probe: async () => { probes += 1; return true; }
    });
    try {
      await assert.rejects(smb.mount({ host: 'nas', share: 'x' }), (e) => {
        assert.equal(e.code, 'MOUNT_FAILED');
        assert.equal(e.message, 'Mountpunkt /r/nas/x wird bereits von nfs (srv:/export) belegt.');
        return true;
      });
      assert.equal(probes, 0);
      assert.equal(state.calls.length, 0);
    } finally { cleanup(); }
  });

  it('mount gibt den vorhandenen Mount zurück, ohne den Helfer aufzurufen', async () => {
    const { state, smb, cleanup } = setup({
      procMountsText: '//nas/Musik /r/nas/Musik cifs rw 0 0\n'
    });
    try {
      const res = await smb.mount({ host: 'nas', share: 'Musik' });
      assert.equal(state.calls.length, 0);
      assert.equal(res.host, 'nas');
      assert.equal(res.share, 'Musik');
      assert.equal(res.mountpoint, '/r/nas/Musik');
    } finally {
      cleanup();
    }
  });

  it('INVALID ohne run-Aufruf', async () => {
    const { smb, state, cleanup } = setup();
    try {
      await rejectsWith(smb.mount({ host: 'bad host', share: 'x' }), 'INVALID');
      await rejectsWith(smb.mount({ host: 'nas', share: '../x' }), 'INVALID');
      await rejectsWith(smb.mount({ host: 'nas', share: 'x', password: 'pw', user: '' }), 'INVALID');
      assert.equal(state.calls.length, 0);
    } finally {
      cleanup();
    }
  });

  it('UNREACHABLE wenn probe fehlschlägt', async () => {
    const { smb, state, cleanup } = setup({ probe: async () => false });
    try {
      await rejectsWith(smb.mount({ host: 'nas', share: 'x' }), 'UNREACHABLE');
      assert.equal(state.calls.length, 0);
    } finally {
      cleanup();
    }
  });

  it('Meldungen enthalten das Passwort nicht', async () => {
    const { smb, cleanup } = setup({
      runImpl: () => ({ code: 1, stdout: '', stderr: 'Fehler mit geheim drin' })
    });
    try {
      await assert.rejects(
        smb.mount({ host: 'nas', share: 'x', user: 'max', password: 'geheim' }),
        (e) => e.code === 'MOUNT_FAILED' && !e.message.includes('geheim')
      );
    } finally {
      cleanup();
    }
  });

  it('schwärzt ein Passwort mit Randleerzeichen in der Helfer-Meldung (Exit 2/3)', async () => {
    for (const code of [2, 3]) {
      const { smb, cleanup } = setup({
        runImpl: () => ({ code, stdout: '', stderr: ' secret ' })
      });
      try {
        await assert.rejects(
          smb.mount({ host: 'nas', share: 'x', user: 'max', password: ' secret ' }),
          (e) => e.code === 'MOUNT_FAILED' && !e.message.includes('secret') && e.message === '***'
        );
      } finally {
        cleanup();
      }
    }
    // Ohne Ausgabe bleibt der Ersatztext
    const { smb, cleanup } = setup({ runImpl: () => ({ code: 2, stdout: '', stderr: '' }) });
    try {
      await assert.rejects(
        smb.mount({ host: 'nas', share: 'x', user: 'max', password: 'pw' }),
        (e) => e.code === 'MOUNT_FAILED' && e.message === 'Einhängen fehlgeschlagen.'
      );
    } finally {
      cleanup();
    }
  });

  it('reiht Aufrufe je Freigabe seriell ein', async () => {
    const { smb, state, cleanup } = setup({
      runImpl: async (st) => {
        await new Promise((r) => setTimeout(r, 20));
        st.procText = '//nas/Musik /r/nas/Musik cifs rw 0 0\n';
        return { code: 0, stdout: '', stderr: '' };
      }
    });
    try {
      const [a, b] = await Promise.all([
        smb.mount({ host: 'nas', share: 'Musik' }),
        smb.mount({ host: 'NAS', share: 'musik' })
      ]);
      assert.equal(a.share, b.share);
      assert.equal(state.calls.length, 1);
    } finally {
      cleanup();
    }
  });

  it('verwendet ohne injiziertes run den echten Prozess-Starter', async () => {
    // createSmb ohne run-Option muss den echten run aus ./run.js verwenden.
    // Ein nicht existierender Helfer liefert über sudo einen Fehler →
    // Ergebnis ist NOT_INSTALLED oder MOUNT_FAILED,
    // aber nie die no-op-Meldung »erscheint nicht in /proc/mounts«.
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smb-real-run-'));
    try {
      const smb = createSmb({
        base: baseDir,
        mountRoot: '/r',
        readProcMounts: () => '',
        probe: async () => true,
        helper: '/usr/local/sbin/ssm-cifs-existiert-nicht'
      });
      await assert.rejects(
        smb.mount({ host: 'nas', share: 'x' }),
        (e) => {
          // Darf NICHT »erscheint nach dem Einhängen nicht in /proc/mounts« sein
          assert.ok(
            !e.message.includes('erscheint nach dem Einhängen'),
            `Fehlermeldung deutet auf no-op-Stub hin: ${e.message}`
          );
          return true;
        }
      );
    } finally {
      fs.rmSync(baseDir, { recursive: true });
    }
  });
});

// ---------------------------------------------------------------------------
// createSmb.unmount
// ---------------------------------------------------------------------------

describe('createSmb.unmount', () => {
  it('ruft sudo -n helper umount auf, lazy mit --lazy', async () => {
    const { state, smb, cleanup } = setup({
      procMountsText: '//nas/Musik /r/nas/Musik cifs rw 0 0\n',
      runImpl: (st) => { st.procText = ''; return { code: 0, stdout: '', stderr: '' }; }
    });
    try {
      await smb.unmount({ host: 'nas', share: 'Musik' });
      const call = state.calls[0];
      assert.equal(call.cmd, 'sudo');
      assert.deepEqual(call.args, ['-n', HELPER, 'umount', 'nas', 'Musik']);
      assert.equal(call.opts.timeoutMs, 15000);
      assert.equal(call.opts.env.LC_ALL, 'C');
    } finally {
      cleanup();
    }
  });

  it('lazy übergibt --lazy', async () => {
    const { state, smb, cleanup } = setup({
      procMountsText: '//nas/Musik /r/nas/Musik cifs rw 0 0\n',
      runImpl: (st) => { st.procText = ''; return { code: 0, stdout: '', stderr: '' }; }
    });
    try {
      await smb.unmount({ host: 'nas', share: 'Musik', lazy: true });
      assert.deepEqual(state.calls[0].args, ['-n', HELPER, 'umount', 'nas', 'Musik', '--lazy']);
    } finally {
      cleanup();
    }
  });

  it('meldet NOT_MOUNTED wenn Freigabe nicht eingehängt', async () => {
    const { smb, state, cleanup } = setup();
    try {
      await rejectsWith(smb.unmount({ host: 'nas', share: 'x' }), 'NOT_MOUNTED');
      assert.equal(state.calls.length, 0);
    } finally {
      cleanup();
    }
  });

  it('meldet BUSY bei target is busy und Device or resource busy', async () => {
    for (const stderr of ['umount: target is busy.', 'Device or resource busy']) {
      const { smb, cleanup } = setup({
        procMountsText: '//nas/x /r/nas/x cifs rw 0 0\n',
        runImpl: () => ({ code: 1, stdout: '', stderr })
      });
      try {
        await rejectsWith(smb.unmount({ host: 'nas', share: 'x' }), 'BUSY');
      } finally { cleanup(); }
    }
  });

  it('entfernt den Link danach', async () => {
    const { smb, baseDir, cleanup } = setup({
      procMountsText: '//nas/Musik /r/nas/Musik cifs rw 0 0\n',
      runImpl: (st) => { st.procText = ''; return { code: 0, stdout: '', stderr: '' }; }
    });
    try {
      smb.list(); // legt den Link an
      const linkPath = path.join(baseDir, 'nas-Musik');
      assert.ok(symlinkExists(linkPath), 'Link muss vor unmount existieren');
      await smb.unmount({ host: 'nas', share: 'Musik' });
      assert.ok(!symlinkExists(linkPath), 'Link muss nach unmount weg sein');
    } finally {
      cleanup();
    }
  });

  it('meldet TIMEOUT', async () => {
    const { smb, cleanup } = setup({
      procMountsText: '//nas/x /r/nas/x cifs rw 0 0\n',
      runImpl: () => ({ code: 124, stdout: '', stderr: '', timedOut: true })
    });
    try {
      await rejectsWith(smb.unmount({ host: 'nas', share: 'x' }), 'TIMEOUT');
    } finally { cleanup(); }
  });
});

// ---------------------------------------------------------------------------
// parseSmbclientList
// ---------------------------------------------------------------------------

describe('parseSmbclientList', () => {
  it('filtert, sortiert, dedupliziert', () => {
    // IPC- und Printer-Zeilen, $-Suffixe, ungültige Namen und Duplikate werden entfernt
    const stdout = [
      'Disk|Meine Fotos|',
      'Disk|Filme|',
      'IPC|IPC$|',
      'Disk|admin$|',
      'Disk|bad/name|',
      'Disk|Filme|',
      'Printer|Drucker|',
      ''
    ].join('\n');
    assert.deepEqual(parseSmbclientList(stdout), ['Filme', 'Meine Fotos']);
  });

  it('ignoriert Prompt-Zeile (enthält kein |)', () => {
    // smbclient gibt »Password for [WORKGROUP\user]:« auf stdout aus – kein Pipe-Zeichen
    const stdout = [
      'Password for [WORKGROUP\\patric]:',
      'Disk|Musik|',
      ''
    ].join('\n');
    assert.deepEqual(parseSmbclientList(stdout), ['Musik']);
  });

  it('liefert leere Liste bei leerem stdout', () => {
    assert.deepEqual(parseSmbclientList(''), []);
  });
});

// ---------------------------------------------------------------------------
// createSmb.listShares
// ---------------------------------------------------------------------------

describe('createSmb.listShares', () => {
  it('behält den Fehlertext aus stdout, auch wenn stderr nur eine Warnung enthält', async () => {
    const { smb, cleanup } = setup({
      runImpl: () => ({
        code: 1,
        stdout: 'session setup failed: NT_STATUS_BAD_NETWORK_NAME\n',
        stderr: "Can't load /etc/samba/smb.conf - run testparm to debug it\n"
      })
    });
    try {
      const err = await smb.listShares({ host: 'nas' }).catch((e) => e);
      assert.equal(err.code, 'MOUNT_FAILED');
      assert.match(err.message, /NT_STATUS_BAD_NETWORK_NAME/);
    } finally {
      cleanup();
    }
  });

  it('nutzt stdin, entfernt PASSWD_FD aus der Umgebung und hat kein Passwort in Argumenten', async () => {
    // Mit Passwort: smbclient fragt selbst ab und liest von stdin; PASSWD_FD/PASSWD/PASSWD_FILE werden
    // aus der geerbten Umgebung entfernt, damit nichts Vorrang hat (Samba 4.19.5: PASSWD_FD über
    // Pipes unbrauchbar – »empty password«).
    const { state, smb, cleanup } = setup({
      runImpl: () => ({
        code: 0,
        stdout: 'Disk|Musik|\nDisk|Filme|\n',
        stderr: ''
      })
    });
    try {
      const result = await smb.listShares({ host: 'nas', user: 'patric', domain: 'WG', password: 'geheim' });
      assert.equal(state.calls.length, 1);
      const call = state.calls[0];
      assert.equal(call.cmd, 'smbclient');
      assert.deepEqual(call.args, ['-L', 'nas', '-g', '-U', 'patric', '-W', 'WG']);
      // Passwort geht über stdin, nie in Argumente
      assert.ok(!JSON.stringify(call.args).includes('geheim'), 'Passwort darf nicht in args stehen');
      assert.equal(call.opts.input, 'geheim\n');
      assert.equal(call.opts.timeoutMs, 15000);
      assert.equal(call.opts.env.LC_ALL, 'C');
      // PASSWD_FD darf nicht in env gesetzt werden
      assert.ok(!('PASSWD_FD' in (call.opts.env ?? {})), 'PASSWD_FD darf nicht in env stehen');
      // dropEnv muss PASSWD, PASSWD_FD und PASSWD_FILE enthalten
      assert.ok(Array.isArray(call.opts.dropEnv), 'dropEnv muss ein Array sein');
      assert.ok(call.opts.dropEnv.includes('PASSWD'), 'PASSWD muss in dropEnv sein');
      assert.ok(call.opts.dropEnv.includes('PASSWD_FD'), 'PASSWD_FD muss in dropEnv sein');
      assert.ok(call.opts.dropEnv.includes('PASSWD_FILE'), 'PASSWD_FILE muss in dropEnv sein');
      assert.deepEqual(result, ['Filme', 'Musik']);
    } finally {
      cleanup();
    }
  });

  it('forget leert den Freigaben-Cache', async () => {
    const { smb, cleanup } = setup({
      runImpl: () => ({ code: 0, stdout: 'Disk|Filme|\n', stderr: '' })
    });
    try {
      await smb.listShares({ host: 'NAS' });
      assert.equal(smb.isLoaded('NAS'), true);
      smb.forget('nas');
      assert.equal(smb.isLoaded('NAS'), false);
      assert.deepEqual(smb.cachedShares('NAS'), []);
    } finally {
      cleanup();
    }
  });

  it('ohne Passwort nutzt -U guest -N', async () => {
    const { state, smb, cleanup } = setup({
      runImpl: () => ({ code: 0, stdout: 'Disk|Filme|\n', stderr: '' })
    });
    try {
      const result = await smb.listShares({ host: 'gast.test' });
      const call = state.calls[0];
      assert.equal(call.cmd, 'smbclient');
      assert.deepEqual(call.args, ['-L', 'gast.test', '-g', '-U', 'guest', '-N']);
      assert.equal(call.opts.input, undefined, 'kein stdin ohne Passwort');
      assert.deepEqual(result, ['Filme']);
    } finally {
      cleanup();
    }
  });

  it('ohne Domain fehlt -W in den Argumenten', async () => {
    const { state, smb, cleanup } = setup({
      runImpl: () => ({ code: 0, stdout: 'Disk|Musik|\n', stderr: '' })
    });
    try {
      await smb.listShares({ host: 'nas', user: 'max', password: 'pw' });
      const call = state.calls[0];
      assert.ok(!call.args.includes('-W'), '-W darf ohne Domain nicht gesetzt sein');
    } finally {
      cleanup();
    }
  });

  it('ordnet LOGON_FAILURE auf stdout nach Quelle zu', async () => {
    const errorStdout = 'session setup failed: NT_STATUS_LOGON_FAILURE\n';
    // Ohne Passwort (Gast) → AUTH_REQUIRED
    const { smb: s1, cleanup: c1 } = setup({
      runImpl: () => ({ code: 1, stdout: errorStdout, stderr: '' })
    });
    try {
      await rejectsWith(s1.listShares({ host: 'nas' }), 'AUTH_REQUIRED');
    } finally { c1(); }

    // Mit Passwort → AUTH_FAILED
    const { smb: s2, cleanup: c2 } = setup({
      runImpl: () => ({ code: 1, stdout: errorStdout, stderr: '' })
    });
    try {
      await rejectsWith(s2.listShares({ host: 'nas', user: 'max', password: 'pw' }), 'AUTH_FAILED');
    } finally { c2(); }

    // NT_STATUS_ACCESS_DENIED und NT_STATUS_ACCOUNT_DISABLED ebenfalls
    for (const status of ['NT_STATUS_ACCESS_DENIED', 'NT_STATUS_ACCOUNT_DISABLED']) {
      const { smb, cleanup } = setup({
        runImpl: () => ({ code: 1, stdout: `tree connect failed: ${status}\n`, stderr: '' })
      });
      try {
        await rejectsWith(smb.listShares({ host: 'nas', user: 'u', password: 'p' }), 'AUTH_FAILED');
      } finally { cleanup(); }
    }
  });

  it('ordnet Netzwerkfehler UNREACHABLE zu', async () => {
    for (const stdout of [
      'NT_STATUS_HOST_UNREACHABLE\n',
      'NT_STATUS_CONNECTION_REFUSED\n',
      'NT_STATUS_IO_TIMEOUT\n',
      'Connection to nas.local failed (NT_STATUS_HOST_UNREACHABLE)\n'
    ]) {
      const { smb, cleanup } = setup({
        runImpl: () => ({ code: 1, stdout, stderr: '' })
      });
      try {
        await rejectsWith(smb.listShares({ host: 'nas.local' }), 'UNREACHABLE');
      } finally { cleanup(); }
    }
  });

  it('meldet NOT_INSTALLED bei spawnError ENOENT', async () => {
    const { smb, cleanup } = setup({
      runImpl: () => ({ code: null, stdout: '', stderr: '', spawnError: 'ENOENT' })
    });
    try {
      await assert.rejects(
        smb.listShares({ host: 'nas' }),
        (e) => e.code === 'NOT_INSTALLED' && e.message.includes('smbclient')
      );
    } finally { cleanup(); }
  });

  it('meldet TIMEOUT bei timedOut', async () => {
    const { smb, cleanup } = setup({
      runImpl: () => ({ code: null, stdout: '', stderr: '', timedOut: true })
    });
    try {
      await rejectsWith(smb.listShares({ host: 'nas' }), 'TIMEOUT');
    } finally { cleanup(); }
  });

  it('Passwort ohne Benutzer → INVALID ohne run-Aufruf', async () => {
    const { state, smb, cleanup } = setup();
    try {
      await rejectsWith(smb.listShares({ host: 'nas', password: 'pw' }), 'INVALID');
      assert.equal(state.calls.length, 0);
    } finally { cleanup(); }
  });

  it('UNREACHABLE wenn probe fehlschlägt', async () => {
    const { state, smb, cleanup } = setup({ probe: async () => false });
    try {
      await rejectsWith(smb.listShares({ host: 'nas' }), 'UNREACHABLE');
      assert.equal(state.calls.length, 0);
    } finally { cleanup(); }
  });

  it('Meldungen enthalten das Passwort nicht', async () => {
    const { smb, cleanup } = setup({
      runImpl: () => ({ code: 1, stdout: 'Fehler mit geheim drin', stderr: '' })
    });
    try {
      await assert.rejects(
        smb.listShares({ host: 'nas', user: 'max', password: 'geheim' }),
        (e) => !e.message.includes('geheim')
      );
    } finally { cleanup(); }
  });

  it('schwärzt ein Passwort mit Randleerzeichen, bevor die Meldung gekürzt wird', async () => {
    const { smb, cleanup } = setup({
      runImpl: () => ({ code: 1, stdout: '', stderr: ' secret ' })
    });
    try {
      await assert.rejects(
        smb.listShares({ host: 'nas', user: 'a', password: ' secret ' }),
        (e) => e.code === 'MOUNT_FAILED' && !e.message.includes('secret') && e.message === '***'
      );
    } finally { cleanup(); }
  });

  it('behält den Ersatztext, wenn smbclient nichts ausgibt', async () => {
    const { smb, cleanup } = setup({
      runImpl: () => ({ code: 1, stdout: '', stderr: '' })
    });
    try {
      await assert.rejects(
        smb.listShares({ host: 'nas', user: 'a', password: 'pw' }),
        (e) => e.code === 'MOUNT_FAILED' && e.message === 'Auflisten fehlgeschlagen.'
      );
    } finally { cleanup(); }
  });

  it('cachedShares und isLoaded werden nach Erfolg aktualisiert', async () => {
    const { smb, cleanup } = setup({
      runImpl: () => ({ code: 0, stdout: 'Disk|Musik|\nDisk|Fotos|\n', stderr: '' })
    });
    try {
      assert.equal(smb.isLoaded('nas'), false);
      assert.deepEqual(smb.cachedShares('nas'), []);
      await smb.listShares({ host: 'nas' });
      assert.equal(smb.isLoaded('nas'), true);
      assert.deepEqual(smb.cachedShares('nas'), ['Fotos', 'Musik']);
    } finally { cleanup(); }
  });

  it('INVALID ohne run-Aufruf bei ungültigem Host', async () => {
    const { state, smb, cleanup } = setup();
    try {
      await rejectsWith(smb.listShares({ host: 'bad host' }), 'INVALID');
      assert.equal(state.calls.length, 0);
    } finally { cleanup(); }
  });
});

// ---------------------------------------------------------------------------
// createSmb.isLoaded / cachedShares
// ---------------------------------------------------------------------------

describe('createSmb.isLoaded', () => {
  it('false ohne geladene Liste; cachedShares liefert []', () => {
    const { smb, cleanup } = setup();
    try {
      assert.equal(smb.isLoaded('h'), false);
      assert.deepEqual(smb.cachedShares('h'), []);
    } finally {
      cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// buildSmbView
// ---------------------------------------------------------------------------

describe('buildSmbView', () => {
  it('vereinigt gemerkte und eingehängte Freigaben', () => {
    const view = buildSmbView(
      [{ host: 'nashome.local', user: 'max', domain: '' }],
      [
        { host: 'NASHOME.local', share: 'filme', mountpoint: '/r/a' },
        { host: 'anderer', share: 'x', mountpoint: '/r/b' },
        { host: 'nashome.local', share: 'incoming', mountpoint: '/r/c' }
      ],
      () => ['Filme', 'Musik']
    );
    assert.equal(view.servers.length, 1);
    assert.deepEqual(view.servers[0].shares, [
      { name: 'Filme', mounted: true, mountpoint: '/r/a' },
      { name: 'incoming', mounted: true, mountpoint: '/r/c' },
      { name: 'Musik', mounted: false }
    ]);
    assert.equal(view.servers[0].user, 'max');
  });

  it('buildSmbView übergibt linkPath aus den eingehängten Freigaben', () => {
    const view = buildSmbView(
      [{ host: 'nas', user: '', domain: '' }],
      [
        { host: 'nas', share: 'Musik', mountpoint: '/r/nas/Musik', linkPath: '/home/u/mnt/nas-Musik' },
        { host: 'nas', share: 'daten', mountpoint: '/r/nas/daten' }
      ],
      () => []
    );
    const musik = view.servers[0].shares.find((s) => s.name === 'Musik');
    const daten = view.servers[0].shares.find((s) => s.name === 'daten');
    assert.equal(musik.linkPath, '/home/u/mnt/nas-Musik');
    assert.ok(!('linkPath' in daten), 'daten darf kein linkPath haben');
  });

  it('buildSmbView liefert loaded; ohne vierten Parameter gilt cached(host).length > 0', () => {
    const servers = [{ host: 'nas', user: '', domain: '' }];
    const mounted = [{ host: 'nas', share: 'incoming', mountpoint: '/r' }];
    assert.equal(buildSmbView(servers, mounted, () => [], () => false).servers[0].loaded, false);
    assert.equal(buildSmbView(servers, mounted, () => [], () => true).servers[0].loaded, true);
    assert.equal(buildSmbView(servers, mounted, () => []).servers[0].loaded, false);
    assert.equal(buildSmbView(servers, [], () => ['A']).servers[0].loaded, true);
  });
});

// ---------------------------------------------------------------------------
// buildSmbHosts
// ---------------------------------------------------------------------------

describe('buildSmbHosts', () => {
  it('liefert Server-Einträge mit Zähler und Schlüssel, ohne favorites', () => {
    const hosts = buildSmbHosts(
      [
        { host: 'nas.local', user: 'max', domain: 'WG' },
        { host: 'leer', user: '', domain: '' }
      ],
      [
        { host: 'NAS.local', share: 'a', mountpoint: '/r/a' },
        { host: 'nas.local', share: 'b', mountpoint: '/r/b' },
        { host: 'anderer', share: 'x', mountpoint: '/r/c' }
      ]
    );
    assert.deepEqual(hosts[0], {
      kind: 'smb-server', alias: 'smb:nas.local', host: 'nas.local', user: 'max', domain: 'WG',
      hostName: 'nas.local', mounted: true, mountedCount: 2
    });
    assert.equal(hosts[1].user, undefined);
    assert.equal(hosts[1].mounted, false);
    assert.equal(hosts[1].mountedCount, 0);
  });

});

// ---------------------------------------------------------------------------
// defaultProbe
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// buildSmbView favorites
// ---------------------------------------------------------------------------

describe('buildSmbView favorites', () => {
  it('liefert kein favorites mehr', () => {
    const view = buildSmbView([{ host: 'nas', user: '', domain: '', favorites: ['Filme'] }], [], () => []);
    assert.equal('favorites' in view.servers[0], false);
  });
});

// ---------------------------------------------------------------------------
// buildSmbView hasPassword
// ---------------------------------------------------------------------------

describe('buildSmbView hasPassword', () => {
  it('buildSmbView setzt hasPassword', () => {
    const servers = [
      { host: 'nas', user: 'max', domain: '' },
      { host: 'other', user: '', domain: '' }
    ];
    const hasPassword = (host) => host.toLowerCase() === 'nas';
    const view = buildSmbView(servers, [], () => [], () => false, hasPassword);
    assert.equal(view.servers[0].hasPassword, true);
    assert.equal(view.servers[1].hasPassword, false);
    // Ohne hasPassword-Funktion: false
    const view2 = buildSmbView(servers, [], () => []);
    assert.equal(view2.servers[0].hasPassword, false);
    assert.equal(view2.servers[1].hasPassword, false);
  });
});

// ---------------------------------------------------------------------------
// Eigene Ziele (#9): Link am Ziel statt unter base
// ---------------------------------------------------------------------------

describe('syncLinks mit eigenen Zielen', () => {
  function tmp() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synclinks-target-'));
    const base = path.join(root, 'mnt');
    fs.mkdirSync(base);
    return { root, base, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
  }

  it('legt den Link am Ziel an (samt Eltern) und keinen unter base', () => {
    const { root, base, cleanup } = tmp();
    try {
      const target = path.join(root, 'proj', 'sub', 'filme');
      const links = syncLinks(base, '/r', [{ host: 'nas', share: 'Filme', mountpoint: '/r/nas/Filme' }], fs, new Map([['nas/filme', target]]));
      assert.equal(fs.readlinkSync(target), '/r/nas/Filme');
      assert.ok(!symlinkExists(path.join(base, 'nas-Filme')));
      assert.equal(links.get('nas/filme'), target);
    } finally {
      cleanup();
    }
  });

  it('entfernt den alten Link unter base, sobald ein eigenes Ziel gilt', () => {
    const { root, base, cleanup } = tmp();
    try {
      fs.symlinkSync('/r/nas/Filme', path.join(base, 'nas-Filme'));
      syncLinks(base, '/r', [{ host: 'nas', share: 'Filme', mountpoint: '/r/nas/Filme' }], fs, new Map([['nas/filme', path.join(root, 'f')]]));
      assert.ok(!symlinkExists(path.join(base, 'nas-Filme')));
    } finally {
      cleanup();
    }
  });

  it('räumt eigene Links am Ziel weg, wenn die Freigabe nicht mehr eingehängt ist; Fremdes bleibt', () => {
    const { root, base, cleanup } = tmp();
    try {
      const own = path.join(root, 'own');
      const foreignLink = path.join(root, 'foreign');
      const dir = path.join(root, 'dir');
      const file = path.join(root, 'file');
      fs.symlinkSync('/r/nas/Filme', own);
      fs.symlinkSync('/tmp', foreignLink);
      fs.mkdirSync(dir);
      fs.writeFileSync(file, 'x');
      const custom = new Map([['nas/filme', own], ['nas/a', foreignLink], ['nas/b', dir], ['nas/c', file]]);
      syncLinks(base, '/r', [], fs, custom);
      assert.ok(!symlinkExists(own), 'eigener Link muss weg sein');
      assert.equal(fs.readlinkSync(foreignLink), '/tmp');
      assert.ok(fs.statSync(dir).isDirectory());
      assert.equal(fs.readFileSync(file, 'utf8'), 'x');
    } finally {
      cleanup();
    }
  });

  it('legt keinen Link über einen Ordner am Ziel', () => {
    const { root, base, cleanup } = tmp();
    try {
      const dir = path.join(root, 'dir');
      fs.mkdirSync(dir);
      const links = syncLinks(base, '/r', [{ host: 'nas', share: 'Filme', mountpoint: '/r/nas/Filme' }], fs, new Map([['nas/filme', dir]]));
      assert.ok(fs.statSync(dir).isDirectory() && !fs.lstatSync(dir).isSymbolicLink());
      assert.equal(links.has('nas/filme'), false);
    } finally {
      cleanup();
    }
  });
});

describe('createSmb mit eigenen Zielen', () => {
  function setupTargets(targets, mountRoot = MOUNT_ROOT) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smb-target-'));
    const state = { calls: [], procText: '' };
    const smb = createSmb({
      base: path.join(root, 'mnt'),
      mountRoot,
      readProcMounts: () => state.procText,
      probe: async () => true,
      helper: HELPER,
      linkTargets: () => new Map(Object.entries(targets(root))),
      run: async (cmd, args) => {
        state.calls.push({ cmd, args });
        state.procText = '//nas/Filme /r/nas/Filme cifs rw 0 0\n';
        return { code: 0, stdout: '', stderr: '' };
      }
    });
    return { root, smb, state, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
  }

  it('list() liefert den Link am Ziel als linkPath', async () => {
    const { root, smb, cleanup } = setupTargets((r) => ({ 'nas/filme': path.join(r, 'p', 'filme') }));
    try {
      const res = await smb.mount({ host: 'nas', share: 'Filme' });
      assert.equal(res.linkPath, path.join(root, 'p', 'filme'));
      assert.equal(fs.readlinkSync(path.join(root, 'p', 'filme')), '/r/nas/Filme');
    } finally {
      cleanup();
    }
  });

  it('hängt nicht ein, wenn am Ziel schon etwas liegt (auch ein leerer Ordner)', async () => {
    const { root, smb, state, cleanup } = setupTargets((r) => ({ 'nas/filme': path.join(r, 'belegt') }));
    try {
      fs.mkdirSync(path.join(root, 'belegt'));
      await assert.rejects(smb.mount({ host: 'nas', share: 'Filme' }), {
        code: 'MOUNT_FAILED',
        message: `Ziel ist belegt: ${path.join(root, 'belegt')}`
      });
      assert.equal(state.calls.length, 0);
    } finally {
      cleanup();
    }
  });

  it('R7: ein abschließendes »/« im mountRoot lässt den eigenen Link nicht als belegt gelten', async () => {
    const { root, smb, state, cleanup } = setupTargets((r) => ({ 'nas/filme': path.join(r, 'f') }), `${MOUNT_ROOT}/`);
    try {
      fs.symlinkSync('/r/nas/Filme', path.join(root, 'f'));
      await smb.mount({ host: 'nas', share: 'Filme' });
      assert.equal(state.calls.length, 1);
    } finally {
      cleanup();
    }
  });

  it('R5: »Ziel ist belegt« ist ein dauerhafter Fehler', async () => {
    const { root, smb, cleanup } = setupTargets((r) => ({ 'nas/filme': path.join(r, 'belegt') }));
    try {
      fs.mkdirSync(path.join(root, 'belegt'));
      await assert.rejects(smb.mount({ host: 'nas', share: 'Filme' }), (e) => e.permanent === true);
    } finally {
      cleanup();
    }
  });

  it('hängt ein, wenn am Ziel schon der eigene Link liegt', async () => {
    const { root, smb, state, cleanup } = setupTargets((r) => ({ 'nas/filme': path.join(r, 'f') }));
    try {
      fs.symlinkSync('/r/nas/Filme', path.join(root, 'f'));
      await smb.mount({ host: 'nas', share: 'Filme' });
      assert.equal(state.calls.length, 1);
    } finally {
      cleanup();
    }
  });
});

describe('createSmb mit Basisverzeichnis als Getter (#8)', () => {
  it('legt Links im jeweils aktuellen Basisverzeichnis an', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smb-base-'));
    try {
      let current = path.join(root, 'a');
      const smb = createSmb({
        base: () => current,
        mountRoot: MOUNT_ROOT,
        readProcMounts: () => '//nas/Filme /r/nas/Filme cifs rw 0 0\n',
        probe: async () => true,
        helper: HELPER,
        run: async () => ({ code: 0, stdout: '', stderr: '' })
      });
      assert.equal(smb.list()[0].linkPath, path.join(root, 'a', 'nas-Filme'));
      current = path.join(root, 'b');
      assert.equal(smb.list()[0].linkPath, path.join(root, 'b', 'nas-Filme'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
