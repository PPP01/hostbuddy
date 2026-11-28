import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const INSTALLER = path.resolve('bin/install-cifs');
const HELPER_SRC = path.resolve('system/ssm-cifs');

/** Erzeugt ein temporaeres Verzeichnis mit Testnähten. */
function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'install-cifs-test-'));
  const bin = path.join(tmp, 'bin');
  const sbin = path.join(tmp, 'sbin');
  const sudoersD = path.join(tmp, 'sudoers.d');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(sbin, { recursive: true });
  fs.mkdirSync(sudoersD, { recursive: true });

  function cleanup() {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  /**
   * Fuehrt den Installer aus.
   * Im Testmodus (SSM_CIFS_TEST_DIR gesetzt, EUID != 0) entfallen
   * Root-Pflicht und Probelauf.
   */
  function runInstaller(args = [], envExtra = {}) {
    const result = spawnSync('bash', [INSTALLER, ...args], {
      env: {
        SSM_CIFS_TEST_DIR: tmp,
        SUDO_USER: 'tester',
        PATH: `${bin}:${process.env.PATH}`,
        HOME: os.homedir(),
        LANG: 'de_DE.UTF-8',
        ...envExtra
      },
      encoding: 'utf8',
      timeout: 10000,
      cwd: path.resolve('.')
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  /** Legt ein ausfuehrbares Fake-Programm in bin/ an. */
  function fakeBin(name, script = '#!/bin/bash\nexit 0\n') {
    const p = path.join(bin, name);
    fs.writeFileSync(p, script, { mode: 0o755 });
  }

  /** Legt alle drei benoetigten Paket-Fakes an. */
  function fakeAllPackages() {
    fakeBin('mount.cifs');
    fakeBin('smbclient');
    fakeBin('secret-tool');
  }

  /** Legt ein gefaelschtes visudo an, das mit dem gegebenen Code endet. */
  function fakeVisudo(exitCode = 0) {
    const script = exitCode === 0
      ? '#!/bin/bash\nexit 0\n'
      : '#!/bin/bash\necho "visudo: Fehler" >&2\nexit 1\n';
    fakeBin('visudo', script);
  }

  return { tmp, bin, sbin, sudoersD, cleanup, runInstaller, fakeBin, fakeAllPackages, fakeVisudo };
}

describe('install-cifs', () => {
  let t;
  beforeEach(() => { t = setup(); });
  afterEach(() => { t.cleanup(); });

  it('--check meldet fehlende Pakete und endet mit 1', () => {
    // Leeres Fake-bin – alle drei Pakete fehlen
    let r = t.runInstaller(['--check']);
    assert.equal(r.status, 1, `stderr: ${r.stderr}`);
    assert.match(r.stdout, /cifs-utils/);
    assert.match(r.stdout, /smbclient/);
    assert.match(r.stdout, /libsecret-tools/);

    // Mit allen drei Fakes – Status 0
    t.fakeAllPackages();
    r = t.runInstaller(['--check']);
    assert.equal(r.status, 0, `stderr: ${r.stderr}\nstdout: ${r.stdout}`);
  });

  it('installiert Helfer und sudoers-Datei je Nutzer', () => {
    t.fakeAllPackages();
    t.fakeVisudo(0);

    const r = t.runInstaller([], { SUDO_USER: 'tester' });
    assert.equal(r.status, 0, `stderr: ${r.stderr}\nstdout: ${r.stdout}`);

    // Helfer: Byte-gleich mit system/ssm-cifs, Modus 0755
    const installed = path.join(t.sbin, 'ssm-cifs');
    assert.ok(fs.existsSync(installed), 'Helfer muss installiert sein');
    const original = fs.readFileSync(HELPER_SRC);
    const copy = fs.readFileSync(installed);
    assert.deepEqual(copy, original, 'Helfer muss Byte-gleich sein');
    const mode = fs.statSync(installed).mode & 0o777;
    assert.equal(mode, 0o755, `Modus ist ${mode.toString(8)}, erwartet 755`);

    // sudoers-Datei: beide Zeilen mit »tester«, Modus 0440
    const sudoersFile = path.join(t.sudoersD, 'ssm-cifs-tester');
    assert.ok(fs.existsSync(sudoersFile), 'sudoers-Datei muss existieren');
    const content = fs.readFileSync(sudoersFile, 'utf8');
    assert.match(content, /Defaults!\/usr\/local\/sbin\/ssm-cifs\s+env_reset,\s*!use_pty/);
    assert.match(content, /^tester\s+ALL=\(root\)\s+NOPASSWD:\s+\/usr\/local\/sbin\/ssm-cifs$/m);
    // __USER__ darf nicht mehr vorkommen
    assert.doesNotMatch(content, /__USER__/);
    const sudoersMode = fs.statSync(sudoersFile).mode & 0o777;
    assert.equal(sudoersMode, 0o440, `sudoers-Modus ist ${sudoersMode.toString(8)}, erwartet 440`);
  });

  it('bricht ab, wenn visudo ablehnt', () => {
    t.fakeAllPackages();
    t.fakeVisudo(1);

    const r = t.runInstaller([], { SUDO_USER: 'tester' });
    assert.equal(r.status, 1, `stderr: ${r.stderr}`);

    // Kein Eintrag in sudoers.d
    const sudoersFile = path.join(t.sudoersD, 'ssm-cifs-tester');
    assert.equal(fs.existsSync(sudoersFile), false, 'sudoers-Datei darf nicht existieren');
  });

  it('lehnt ungültige Nutzernamen ab', () => {
    t.fakeAllPackages();
    t.fakeVisudo(0);

    // SUDO_USER=root
    let r = t.runInstaller([], { SUDO_USER: 'root' });
    assert.equal(r.status, 1, 'root muss abgelehnt werden');

    // SUDO_USER='a b' (Leerzeichen)
    r = t.runInstaller([], { SUDO_USER: 'a b' });
    assert.equal(r.status, 1, 'Leerzeichen muss abgelehnt werden');
  });

  it('warnt bei log_input', () => {
    t.fakeAllPackages();
    t.fakeVisudo(0);

    // tmp/sudoers mit Defaults log_input
    fs.writeFileSync(path.join(t.tmp, 'sudoers'), 'Defaults log_input\n');

    const r = t.runInstaller([], { SUDO_USER: 'tester' });
    assert.match(r.stdout, /log_input/);
    // Trotzdem erfolgreich – nur Warnung
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  });
});
