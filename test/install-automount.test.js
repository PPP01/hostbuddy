import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const INSTALLER = path.resolve('bin/install-automount');
const HELPER_SRC = path.resolve('system/ssm-automount');

/** Erzeugt ein temporaeres Verzeichnis mit Testnähten. */
function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'install-automount-test-'));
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
   * Im Testmodus (SSM_AUTOMOUNT_TEST_DIR gesetzt, EUID != 0) entfallen
   * Root-Pflicht und Probelauf.
   */
  function runInstaller(args = [], envExtra = {}) {
    const result = spawnSync('bash', [INSTALLER, ...args], {
      env: {
        SSM_AUTOMOUNT_TEST_DIR: tmp,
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

  /** Legt alle drei benötigten Paket-Fakes an. */
  function fakeAllPackages() {
    fakeBin('sshfs');
    fakeBin('systemd-mount');
    fakeBin('setpriv');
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

describe('install-automount', () => {
  let t;
  beforeEach(() => { t = setup(); });
  afterEach(() => { t.cleanup(); });

  it('--check meldet fehlende Pakete und endet mit 1', () => {
    // Leeres Fake-bin – alle drei Pakete fehlen
    let r = t.runInstaller(['--check']);
    assert.equal(r.status, 1, `stderr: ${r.stderr}`);
    assert.match(r.stdout, /sshfs/);
    assert.match(r.stdout, /systemd/);
    assert.match(r.stdout, /util-linux/);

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

    // Helfer: Byte-gleich mit system/ssm-automount, Modus 0755
    const installed = path.join(t.sbin, 'ssm-automount');
    assert.ok(fs.existsSync(installed), 'Helfer muss installiert sein');
    const original = fs.readFileSync(HELPER_SRC);
    const copy = fs.readFileSync(installed);
    assert.deepEqual(copy, original, 'Helfer muss Byte-gleich sein');
    const mode = fs.statSync(installed).mode & 0o777;
    assert.equal(mode, 0o755, `Modus ist ${mode.toString(8)}, erwartet 755`);

    // sudoers-Datei: beide Zeilen mit »tester«, Modus 0440
    const sudoersFile = path.join(t.sudoersD, 'ssm-automount-tester');
    assert.ok(fs.existsSync(sudoersFile), 'sudoers-Datei muss existieren');
    const content = fs.readFileSync(sudoersFile, 'utf8');
    assert.match(content, /Defaults!\/usr\/local\/sbin\/ssm-automount\s+env_reset,\s*!use_pty,\s*!log_input/);
    assert.match(content, /^tester\s+ALL=\(root\)\s+NOPASSWD:\s+\/usr\/local\/sbin\/ssm-automount$/m);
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
    const sudoersFile = path.join(t.sudoersD, 'ssm-automount-tester');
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

  it('warnt nicht bei ausgeschaltetem log_input oder in Kommentaren', () => {
    t.fakeAllPackages();
    t.fakeVisudo(0);

    // So sehen die eigenen Regeln aus: !log_input schaltet das Protokoll gerade aus
    fs.writeFileSync(path.join(t.sudoersD, 'ssm-automount-tester'), 'Defaults!/usr/local/sbin/ssm-automount env_reset, !use_pty, !log_input\n');
    fs.writeFileSync(path.join(t.tmp, 'sudoers'), '# Defaults log_input\nDefaults !log_stdin\n');

    const r = t.runInstaller([], { SUDO_USER: 'tester' });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.doesNotMatch(r.stdout, /Warnung/);
  });

  it('warnt bei log_input hinter weiteren Optionen', () => {
    t.fakeAllPackages();
    t.fakeVisudo(0);

    fs.writeFileSync(path.join(t.sudoersD, 'andere'), 'Defaults:tester !use_pty,log_input\n');

    const r = t.runInstaller([], { SUDO_USER: 'tester' });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.match(r.stdout, /Warnung: .*andere enthält log_input/);
  });

  it('räumt temporäre Dateien auf, wenn visudo oder cp scheitert', () => {
    t.fakeAllPackages();

    // (a) visudo scheitert – keine Reste in sudoers.d
    t.fakeVisudo(1);
    let r = t.runInstaller([], { SUDO_USER: 'tester' });
    assert.equal(r.status, 1);
    const leftovers = fs.readdirSync(t.sudoersD);
    assert.deepEqual(leftovers, [], 'Keine Reste in sudoers.d nach visudo-Fehler');

    // (b) cp scheitert (sbin nicht beschreibbar) – keine temporären Reste in sbin
    // Zuerst den in (a) installierten Helfer entfernen
    const helperFromA = path.join(t.sbin, 'ssm-automount');
    if (fs.existsSync(helperFromA)) fs.unlinkSync(helperFromA);

    t.fakeVisudo(0);
    fs.chmodSync(t.sbin, 0o444);
    r = t.runInstaller([], { SUDO_USER: 'tester' });
    assert.notEqual(r.status, 0);
    fs.chmodSync(t.sbin, 0o755);  // Aufräumen ermöglichen
    const sbinLeftovers = fs.readdirSync(t.sbin);
    assert.deepEqual(sbinLeftovers, [], 'Keine Reste in sbin nach cp-Fehler');
  });

  it('weist unbekannte Argumente ab', () => {
    t.fakeAllPackages();
    t.fakeVisudo(0);

    // --chek (Tippfehler) – Exit 2, nichts geschrieben
    const r = t.runInstaller(['--chek'], { SUDO_USER: 'tester' });
    assert.equal(r.status, 2, `stderr: ${r.stderr}`);
    assert.equal(fs.existsSync(path.join(t.sbin, 'ssm-automount')), false);
    assert.equal(fs.readdirSync(t.sudoersD).length, 0);
  });

  it('reicht stderr von visudo bei Ablehnung durch', () => {
    t.fakeAllPackages();
    // visudo gibt eine Fehlermeldung auf stderr aus
    t.fakeBin('visudo', '#!/bin/bash\necho ">>> /tmp/x: Syntaxfehler in Zeile 3 <<<" >&2\nexit 1\n');

    const r = t.runInstaller([], { SUDO_USER: 'tester' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Syntaxfehler/);
  });

  it('--check ohne SUDO_USER meldet die sudoers-Datei für den aktuellen Nutzer', () => {
    t.fakeAllPackages();

    // Ohne SUDO_USER – Fallback auf id -un
    const r = t.runInstaller(['--check'], { SUDO_USER: undefined });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    // Die Ausgabe muss den Nutzernamen des aktuellen Prozesses enthalten
    const currentUser = os.userInfo().username;
    assert.match(r.stdout, new RegExp(`ssm-automount-${currentUser}`));
  });
});
