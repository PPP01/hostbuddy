import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAutomountService, unitTexts } from '../server/automountService.js';

const MAIN = 'ssh-mounter-automount.service';
const FAILED = 'ssh-mounter-automount-failed.service';

function setup(runImpl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssm-svc-'));
  const unitDir = path.join(dir, 'sub', 'systemd', 'user');
  const calls = [];
  const run = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return runImpl ? runImpl(cmd, args, opts) : { code: 0, stdout: '', stderr: '' };
  };
  const make = (rootDir = '/opt/ssm') => createAutomountService({ unitDir, rootDir, run });
  return { dir, unitDir, calls, make, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const sub = (calls) => calls.map((c) => c.args.join(' '));

describe('unitTexts', () => {
  it('enthält die Werte der Spec', () => {
    const { main, failed } = unitTexts('/opt/ssm');
    for (const line of ['Type=oneshot', 'Restart=on-failure', 'RestartSec=20', 'StartLimitIntervalSec=600',
      'StartLimitBurst=20', 'TimeoutStartSec=180', 'After=graphical-session.target',
      'WantedBy=graphical-session.target', 'OnFailure=ssh-mounter-automount-failed.service',
      'ExecStart="/opt/ssm/bin/ssh-mounter" --automount']) assert.ok(main.includes(line), line);
    assert.equal(/^(Before|Requires)=/m.test(main), false);
    assert.ok(failed.includes('ExecStart=/usr/bin/notify-send ssh-mounter'));
  });

  it('behält die Prozesse des Dienstes nach dem Lauf (sshfs läuft als Hintergrundprozess)', () => {
    // Ohne RemainAfterExit=yes beendet systemd beim Dienstende die ganze Steuergruppe
    // und damit auch die sshfs-Prozesse – die SSH-Mounts wären sofort wieder weg.
    const { main } = unitTexts('/opt/ssm');
    assert.ok(/^RemainAfterExit=yes$/m.test(main));
    assert.equal(/^KillMode=/m.test(main), false);
  });

  it('quotet Leerzeichen, Anführungszeichen und Prozent im Projektpfad', () => {
    assert.ok(unitTexts('/home/a b/100%"x').main.includes('ExecStart="/home/a b/100%%\\"x/bin/ssh-mounter" --automount'));
  });

  it('verdoppelt Backslashes im Projektpfad', () => {
    assert.ok(unitTexts('/a\\b').main.includes('ExecStart="/a\\\\b/bin/ssh-mounter" --automount'));
  });
});

describe('quoteExec Sonderzeichen', () => {
  it('verdoppelt Dollarzeichen im Projektpfad', () => {
    assert.ok(unitTexts('/a/$HOME/${USER}').main.includes('ExecStart="/a/$$HOME/$${USER}/bin/ssh-mounter" --automount'));
  });

  it('weist Steuerzeichen im Projektpfad ab', () => {
    assert.throws(() => unitTexts('/a\nExecStart=/bin/evil'), /Steuerzeichen/);
  });
});

describe('createAutomountService.sync', () => {
  it('sync mit Steuerzeichen im Pfad liefert einen Hinweis und schreibt nichts', async () => {
    const s = setup();
    try {
      const res = await s.make('/opt/a\nb').sync(1);
      assert.match(res.note, /Steuerzeichen/);
      assert.equal(fs.existsSync(s.unitDir), false);
      assert.equal(s.calls.length, 0);
    } finally { s.cleanup(); }
  });

  it('sync(1) schreibt Units (0644), lädt neu und aktiviert', async () => {
    const s = setup();
    try {
      const res = await s.make().sync(1);
      assert.deepEqual(res, {});
      const t = unitTexts('/opt/ssm');
      assert.equal(fs.readFileSync(path.join(s.unitDir, MAIN), 'utf8'), t.main);
      assert.equal(fs.readFileSync(path.join(s.unitDir, FAILED), 'utf8'), t.failed);
      assert.equal(fs.statSync(path.join(s.unitDir, MAIN)).mode & 0o777, 0o644);
      assert.deepEqual(sub(s.calls), ['--user daemon-reload', `--user enable ${MAIN}`]);
      assert.ok(s.calls.every((c) => c.cmd === 'systemctl' && c.opts.timeoutMs === 10000));
    } finally { s.cleanup(); }
  });

  it('sync(1) ohne Änderung lädt nicht neu, aktiviert aber', async () => {
    const s = setup();
    try {
      await s.make().sync(1);
      s.calls.length = 0;
      await s.make().sync(1);
      assert.deepEqual(sub(s.calls), [`--user enable ${MAIN}`]);
    } finally { s.cleanup(); }
  });

  it('sync(1) nach geändertem rootDir schreibt neu und lädt neu', async () => {
    const s = setup();
    try {
      await s.make('/opt/ssm').sync(1);
      s.calls.length = 0;
      await s.make('/opt/neu').sync(1);
      assert.ok(fs.readFileSync(path.join(s.unitDir, MAIN), 'utf8').includes('"/opt/neu/bin/ssh-mounter"'));
      assert.deepEqual(sub(s.calls), ['--user daemon-reload', `--user enable ${MAIN}`]);
    } finally { s.cleanup(); }
  });

  it('sync(0) deaktiviert nur, wenn die Unit existiert, und lässt Dateien liegen', async () => {
    const s = setup();
    try {
      assert.deepEqual(await s.make().sync(0), {});
      assert.deepEqual(s.calls, []);
      await s.make().sync(1);
      s.calls.length = 0;
      assert.deepEqual(await s.make().sync(0), {});
      assert.deepEqual(sub(s.calls), [`--user disable ${MAIN}`]);
      assert.ok(fs.existsSync(path.join(s.unitDir, MAIN)));
      assert.ok(fs.existsSync(path.join(s.unitDir, FAILED)));
    } finally { s.cleanup(); }
  });

  it('liefert Hinweis mit stderr bei Exit ungleich 0', async () => {
    const s = setup(() => ({ code: 1, stdout: '', stderr: 'Failed to connect to bus\n' }));
    try {
      const res = await s.make().sync(1);
      assert.equal(res.note, 'Dienst für dauerhafte Mounts konnte nicht eingerichtet werden: Failed to connect to bus');
    } finally { s.cleanup(); }
  });

  it('liefert Hinweis bei fehlendem systemctl', async () => {
    const s = setup(() => ({ code: null, stdout: '', stderr: '', spawnError: 'ENOENT' }));
    try {
      const res = await s.make().sync(1);
      assert.equal(res.note, 'Dienst für dauerhafte Mounts konnte nicht eingerichtet werden: systemctl nicht gefunden');
    } finally { s.cleanup(); }
  });

  it('liefert Hinweis bei Zeitüberschreitung', async () => {
    const s = setup(() => ({ code: null, stdout: '', stderr: '', timedOut: true, spawnError: 'ABORT_ERR' }));
    try {
      const res = await s.make().sync(1);
      assert.match(res.note, /Zeitüberschreitung bei systemctl$/);
    } finally { s.cleanup(); }
  });

  it('wirft nie, auch wenn run oder das Dateisystem scheitern', async () => {
    const s = setup(() => { throw new Error('kaputt'); });
    try {
      assert.match((await s.make().sync(1)).note, /kaputt/);
    } finally { s.cleanup(); }
    const s2 = setup();
    try {
      fs.writeFileSync(path.join(s2.dir, 'sub'), 'x'); // Ordner nicht anlegbar
      const res = await s2.make().sync(1);
      assert.match(res.note, /^Dienst für dauerhafte Mounts konnte nicht eingerichtet werden: /);
    } finally { s2.cleanup(); }
  });
});
