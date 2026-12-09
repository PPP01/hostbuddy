import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { run } from '../server/run.js';

const SCRIPT_PATH = path.resolve('bin/hostbuddy');
const INSTALL_DESKTOP_PATH = path.resolve('bin/install-desktop');

function makeFakeBrowser(dir, name, body) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  return p;
}

// Minimaler PATH ohne Browser: nur Symlinks auf die vom Skript benötigten Werkzeuge.
function makeToolDir(dir, { withNode }) {
  const toolDir = path.join(dir, 'tools');
  fs.mkdirSync(toolDir, { recursive: true });
  const tools = ['bash', 'env', 'readlink', 'dirname', 'ls', 'sort', 'tail'];
  for (const t of tools) {
    const found = ['/usr/bin', '/bin'].map((d) => path.join(d, t)).find((f) => fs.existsSync(f));
    fs.symlinkSync(found, path.join(toolDir, t));
  }
  if (withNode) fs.symlinkSync(process.execPath, path.join(toolDir, 'node'));
  return toolDir;
}

describe('bin/hostbuddy & bin/install-desktop', () => {
  // Gemeinsame Umgebung: kein D-Bus (sonst spräche der Test mit der echten Sitzung), kurze Leerlaufzeiten.
  const baseEnv = (home, extra = {}) => ({ HOME: home, SSM_NO_DBUS: '1', SSM_IDLE_GRACE_MS: '300', SSM_STARTUP_MS: '1500', ...extra });
  const endpointFile = (home) => path.join(home, '.cache/hostbuddy/endpoint.json');
  const quitServer = (home) => run(process.execPath, [path.resolve('server/client.js'), 'quit'], { timeoutMs: 8000, env: { HOME: home } });

  async function waitForFile(file, ms = 5000) {
    const deadline = Date.now() + ms;
    while (!fs.existsSync(file) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    return fs.existsSync(file);
  }

  it('startet den Server abgekoppelt und öffnet das Fenster ohne Token in Prozessargumenten (Test 1)', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const argsFile = path.join(home, 'browser-args.txt');
      const fake = makeFakeBrowser(home, 'fake-browser', `printf '%s\\n' "$@" > "${argsFile}"`);

      const res = await run(SCRIPT_PATH, [], { timeoutMs: 15000, env: baseEnv(home, { HOSTBUDDY_BROWSER: fake }) });
      assert.equal(res.code, 0, res.stderr);
      assert.equal(res.timedOut, false);
      assert.equal(await waitForFile(argsFile), true);

      const argsText = fs.readFileSync(argsFile, 'utf8');
      const cacheDir = path.join(home, '.cache/hostbuddy');
      assert.ok(argsText.includes(`--app=file://${cacheDir}/start.html`), argsText);
      assert.ok(argsText.includes(`--user-data-dir=${cacheDir}/profile`));
      assert.ok(argsText.includes('--no-first-run'));
      assert.ok(argsText.includes('--no-default-browser-check'));
      assert.ok(argsText.includes('--disable-background-mode'));
      assert.equal(/[0-9a-f]{32}/.test(argsText), false);

      // Der Server läuft nach dem Ende des Skripts weiter.
      const ep = JSON.parse(fs.readFileSync(endpointFile(home), 'utf8'));
      assert.doesNotThrow(() => process.kill(ep.pid, 0));
    } finally {
      await quitServer(home);
      cleanup();
    }
  });

  it('--background startet nur den Server, ohne Fenster, und ein zweiter Aufruf nutzt ihn weiter', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const marker = path.join(home, 'browser-started');
      const fake = makeFakeBrowser(home, 'fake-browser', `touch "${marker}"`);
      const env = baseEnv(home, { HOSTBUDDY_BROWSER: fake, SSM_STARTUP_MS: '30000' });
      const r1 = await run(SCRIPT_PATH, ['--background'], { timeoutMs: 15000, env });
      assert.equal(r1.code, 0, r1.stderr);
      const pid1 = JSON.parse(fs.readFileSync(endpointFile(home), 'utf8')).pid;
      const r2 = await run(SCRIPT_PATH, ['--background'], { timeoutMs: 15000, env });
      assert.equal(r2.code, 0, r2.stderr);
      assert.equal(JSON.parse(fs.readFileSync(endpointFile(home), 'utf8')).pid, pid1);
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(fs.existsSync(marker), false);
    } finally {
      await quitServer(home);
      cleanup();
    }
  });

  it('findet node über ~/.nvm, wenn der PATH es nicht enthält (Start aus dem Menü)', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const binDir = path.join(home, '.nvm/versions/node/v1.0.0/bin');
      fs.mkdirSync(binDir, { recursive: true });
      fs.symlinkSync(process.execPath, path.join(binDir, 'node'));
      const marker = path.join(home, 'browser-started');
      const fake = makeFakeBrowser(home, 'fake-browser', `touch "${marker}"`);

      const res = await run(SCRIPT_PATH, [], {
        timeoutMs: 15000,
        env: baseEnv(home, { PATH: '/usr/bin:/bin', HOSTBUDDY_BROWSER: fake })
      });
      assert.equal(res.code, 0, res.stderr);
      assert.equal(await waitForFile(marker), true);
    } finally {
      await quitServer(home);
      cleanup();
    }
  });

  it('--automount startet weder Browser noch Server und braucht keinen Browser', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const toolDir = makeToolDir(home, { withNode: true });
      const res = await run(SCRIPT_PATH, ['--automount'], {
        timeoutMs: 10000,
        env: { HOME: home, PATH: toolDir }
      });
      assert.equal(res.code, 0, res.stderr);
      assert.equal(fs.existsSync(endpointFile(home)), false);
    } finally {
      cleanup();
    }
  });

  it('--automount findet node über ~/.nvm', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const binDir = path.join(home, '.nvm/versions/node/v1.0.0/bin');
      fs.mkdirSync(binDir, { recursive: true });
      fs.symlinkSync(process.execPath, path.join(binDir, 'node'));
      const toolDir = makeToolDir(home, { withNode: false });
      const res = await run(SCRIPT_PATH, ['--automount'], {
        timeoutMs: 10000,
        env: { HOME: home, PATH: toolDir }
      });
      assert.equal(res.code, 0, res.stderr);
    } finally {
      cleanup();
    }
  });

  it('der Server beendet sich ohne verbundenes Fenster nach der Startfrist von selbst (Test 2)', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const fake = makeFakeBrowser(home, 'fake-browser', 'exit 0');
      const res = await run(SCRIPT_PATH, [], { timeoutMs: 15000, env: baseEnv(home, { HOSTBUDDY_BROWSER: fake }) });
      assert.equal(res.code, 0, res.stderr);
      const deadline = Date.now() + 5000;
      while (fs.existsSync(endpointFile(home)) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
      assert.equal(fs.existsSync(endpointFile(home)), false);
    } finally {
      await quitServer(home);
      cleanup();
    }
  });

  it('ein zweiter Start nutzt den laufenden Server und startet keinen zweiten (Test 3)', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const fake = makeFakeBrowser(home, 'fake-browser', 'exit 0');
      const env = baseEnv(home, { HOSTBUDDY_BROWSER: fake, SSM_STARTUP_MS: '30000' });
      assert.equal((await run(SCRIPT_PATH, [], { timeoutMs: 15000, env })).code, 0);
      const pid1 = JSON.parse(fs.readFileSync(endpointFile(home), 'utf8')).pid;
      const t0 = Date.now();
      const second = await run(SCRIPT_PATH, [], { timeoutMs: 15000, env });
      assert.equal(second.code, 0, second.stderr);
      assert.ok(Date.now() - t0 < 3000, 'Zweitstart dauerte zu lange');
      assert.equal(JSON.parse(fs.readFileSync(endpointFile(home), 'utf8')).pid, pid1);
    } finally {
      await quitServer(home);
      cleanup();
    }
  });

  it('meldet einen fehlenden Browser mit Exit-Code 1 (Test 4)', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const res = await run(SCRIPT_PATH, [], {
        timeoutMs: 15000,
        env: baseEnv(home, { HOSTBUDDY_BROWSER: 'browser-gibt-es-nicht-xyz' })
      });
      assert.equal(res.code, 1);
      assert.match(res.stderr, /Kein unterstützter Browser gefunden/);
    } finally {
      await quitServer(home);
      cleanup();
    }
  });

  it('schreibt .desktop-Datei mit Leerzeichen im Pfad korrekt (Test 5)', async (t) => {
    const { home, cleanup } = makeTempHome();
    try {
      const projDir = path.join(home, 'mein ordner');
      fs.mkdirSync(path.join(projDir, 'bin'), { recursive: true });
      fs.mkdirSync(path.join(projDir, 'desktop'), { recursive: true });
      fs.copyFileSync(INSTALL_DESKTOP_PATH, path.join(projDir, 'bin/install-desktop'));
      fs.chmodSync(path.join(projDir, 'bin/install-desktop'), 0o755);
      fs.writeFileSync(path.join(projDir, 'bin/hostbuddy'), '#!/bin/sh\n', { mode: 0o755 });
      fs.writeFileSync(path.join(projDir, 'desktop/hostbuddy.svg'), '<svg/>', 'utf8');

      const res = await run(path.join(projDir, 'bin/install-desktop'), [], {
        env: { HOME: home, SSM_NO_DBUS: '1' },
        dropEnv: ['DBUS_SESSION_BUS_ADDRESS', 'XDG_DATA_HOME']
      });
      assert.equal(res.code, 0, res.stderr);
      // Ohne gnome-extension/ im Projekt wird keine Erweiterung verlinkt.
      assert.equal(fs.existsSync(path.join(home, '.local/share/gnome-shell/extensions/hostbuddy@patric')), false);

      const desktopFile = path.join(home, '.local/share/applications/hostbuddy.desktop');
      assert.ok(fs.lstatSync(desktopFile).isSymbolicLink());
      assert.equal(fs.realpathSync(desktopFile), fs.realpathSync(path.join(projDir, 'desktop/hostbuddy.desktop')));
      const content = fs.readFileSync(desktopFile, 'utf8');
      assert.ok(content.includes(`Exec="${path.join(projDir, 'bin/hostbuddy')}"`));
      assert.ok(content.includes(`Icon=${path.join(projDir, 'desktop/hostbuddy.svg')}`));
      // Die Attrappe kennt keine Fensterkennung: keine StartupWMClass-Zeile, aber ein Hinweis.
      assert.equal(content.includes('StartupWMClass'), false);
      assert.match(res.stderr, /Fensterkennung unbekannt/);

      try {
        execFileSync('desktop-file-validate', [desktopFile]);
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          t.skip('desktop-file-validate nicht installiert');
        } else {
          throw err;
        }
      }
    } finally {
      cleanup();
    }
  });

  it('verlinkt die GNOME-Erweiterung und trägt sie ein, ohne die echte Sitzung anzusprechen', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const projDir = path.join(home, 'proj');
      const extSrc = path.join(projDir, 'gnome-extension/hostbuddy@patric');
      fs.mkdirSync(path.join(projDir, 'bin'), { recursive: true });
      fs.mkdirSync(path.join(projDir, 'desktop'), { recursive: true });
      fs.mkdirSync(extSrc, { recursive: true });
      fs.copyFileSync(INSTALL_DESKTOP_PATH, path.join(projDir, 'bin/install-desktop'));
      fs.chmodSync(path.join(projDir, 'bin/install-desktop'), 0o755);
      fs.writeFileSync(path.join(projDir, 'bin/hostbuddy'), '#!/bin/sh\n', { mode: 0o755 });
      fs.writeFileSync(path.join(projDir, 'desktop/hostbuddy.svg'), '<svg/>', 'utf8');

      const res = await run(path.join(projDir, 'bin/install-desktop'), [], {
        env: { HOME: home, SSM_NO_DBUS: '1' },
        dropEnv: ['DBUS_SESSION_BUS_ADDRESS', 'XDG_DATA_HOME']
      });
      assert.equal(res.code, 0, res.stderr);
      const link = path.join(home, '.local/share/gnome-shell/extensions/hostbuddy@patric');
      assert.ok(fs.lstatSync(link).isSymbolicLink());
      assert.equal(fs.realpathSync(link), fs.realpathSync(extSrc));
      assert.match(res.stdout + res.stderr, /nach Ab- und Anmelden/);
    } finally {
      cleanup();
    }
  });
});

// Nachgebautes Projekt für install-desktop: Stub bin/hostbuddy protokolliert seine Argumente, gsettings ist eine
// Attrappe (SSM_GSETTINGS), die »get« aus einer Datei beantwortet und »set« protokolliert. Kein Session-Bus.
function makeInstallProject(home, { enabled = "@as []" } = {}) {
  const projDir = path.join(home, 'proj');
  const log = path.join(home, 'install.log');
  for (const d of ['bin', 'desktop', 'gnome-extension/hostbuddy@patric']) fs.mkdirSync(path.join(projDir, d), { recursive: true });
  fs.copyFileSync(INSTALL_DESKTOP_PATH, path.join(projDir, 'bin/install-desktop'));
  fs.chmodSync(path.join(projDir, 'bin/install-desktop'), 0o755);
  fs.writeFileSync(
    path.join(projDir, 'bin/hostbuddy'),
    `#!/bin/sh\necho "hostbuddy $*" >> '${log}'\nif [ "$1" = --window-class ]; then echo msedge-test-Default; fi\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(path.join(projDir, 'desktop/hostbuddy.svg'), '<svg/>', 'utf8');
  const current = path.join(home, 'enabled.txt');
  fs.writeFileSync(current, `${enabled}\n`);
  const gsettings = path.join(home, 'fake-gsettings');
  fs.writeFileSync(gsettings, [
    '#!/bin/sh',
    `if [ "$1" = get ]; then cat '${current}'; exit 0; fi`,
    `if [ "$1" = set ]; then echo "gsettings set $2 $3 $4" >> '${log}'; exit 0; fi`,
    'exit 1'
  ].join('\n') + '\n', { mode: 0o755 });
  const install = () => run(path.join(projDir, 'bin/install-desktop'), [], {
    env: { HOME: home, SSM_GSETTINGS: gsettings },
    dropEnv: ['DBUS_SESSION_BUS_ADDRESS', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'SSM_NO_DBUS']
  });
  const readLog = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  return { projDir, install, readLog };
}

describe('bin/install-desktop: Fensterkennung (#13)', () => {
  it('trägt die Fensterkennung als StartupWMClass ein', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const p = makeInstallProject(home);
      const res = await p.install();
      assert.equal(res.code, 0, res.stderr);
      const content = fs.readFileSync(path.join(p.projDir, 'desktop/hostbuddy.desktop'), 'utf8');
      assert.ok(content.split('\n').includes('StartupWMClass=msedge-test-Default'), content);
    } finally {
      cleanup();
    }
  });
});

describe('bin/install-desktop: Umstieg von hostdock', () => {
  it('ersetzt die alte Erweiterungs-UUID', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const p = makeInstallProject(home, { enabled: "['a@x', 'hostdock@patric']" });
      const res = await p.install();
      assert.equal(res.code, 0, res.stderr);
      assert.deepEqual(p.readLog().filter((l) => l.startsWith('gsettings')), [
        "gsettings set org.gnome.shell enabled-extensions ['a@x', 'hostbuddy@patric']"
      ]);
    } finally {
      cleanup();
    }
  });

  it('entfernt die alte UUID, wenn die neue schon eingetragen ist', async () => {
    for (const [enabled, expected] of [
      ["['a@x', 'hostdock@patric', 'hostbuddy@patric']", "['a@x', 'hostbuddy@patric']"],
      ["['hostdock@patric', 'hostbuddy@patric']", "['hostbuddy@patric']"],
      ["['hostbuddy@patric', 'hostdock@patric']", "['hostbuddy@patric']"]
    ]) {
      const { home, cleanup } = makeTempHome();
      try {
        const p = makeInstallProject(home, { enabled });
        const res = await p.install();
        assert.equal(res.code, 0, res.stderr);
        assert.deepEqual(p.readLog().filter((l) => l.startsWith('gsettings')), [`gsettings set org.gnome.shell enabled-extensions ${expected}`], enabled);
      } finally {
        cleanup();
      }
    }
  });

  it('hängt die neue UUID an und doppelt nie', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const p = makeInstallProject(home, { enabled: "['a@x']" });
      await p.install();
      assert.deepEqual(p.readLog().filter((l) => l.startsWith('gsettings')), ["gsettings set org.gnome.shell enabled-extensions ['a@x', 'hostbuddy@patric']"]);

    } finally {
      cleanup();
    }
    const { home: h2, cleanup: c2 } = makeTempHome();
    try {
      const q = makeInstallProject(h2, { enabled: "['hostbuddy@patric']" });
      const res = await q.install();
      assert.equal(res.code, 0, res.stderr);
      assert.deepEqual(q.readLog().filter((l) => l.startsWith('gsettings')), []);
    } finally {
      c2();
    }
  });

  it('entfernt alte Links, aber keine echten Dateien', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const p = makeInstallProject(home);
      const apps = path.join(home, '.local/share/applications');
      const exts = path.join(home, '.local/share/gnome-shell/extensions');
      fs.mkdirSync(apps, { recursive: true });
      fs.mkdirSync(exts, { recursive: true });
      fs.writeFileSync(path.join(p.projDir, 'desktop/hostdock.desktop'), '[Desktop Entry]\n');
      fs.symlinkSync(path.join(p.projDir, 'desktop/hostdock.desktop'), path.join(apps, 'hostdock.desktop'));
      fs.symlinkSync(path.join(home, 'irgendwo'), path.join(exts, 'hostdock@patric'));
      const res = await p.install();
      assert.equal(res.code, 0, res.stderr);
      assert.equal(fs.existsSync(path.join(apps, 'hostdock.desktop')), false);
      assert.equal(fs.existsSync(path.join(p.projDir, 'desktop/hostdock.desktop')), false);
      assert.throws(() => fs.lstatSync(path.join(exts, 'hostdock@patric')));

      // Eine echte Datei gleichen Namens (nicht von uns) bleibt stehen.
      const { home: h2, cleanup: c2 } = makeTempHome();
      try {
        const q = makeInstallProject(h2);
        const apps2 = path.join(h2, '.local/share/applications');
        fs.mkdirSync(apps2, { recursive: true });
        fs.writeFileSync(path.join(apps2, 'hostdock.desktop'), 'eigene Datei\n');
        await q.install();
        assert.equal(fs.readFileSync(path.join(apps2, 'hostdock.desktop'), 'utf8'), 'eigene Datei\n');
      } finally {
        c2();
      }
    } finally {
      cleanup();
    }
  });

  it('entfernt einen ins Leere zeigenden alten Erweiterungs-Link', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const p = makeInstallProject(home);
      const exts = path.join(home, '.local/share/gnome-shell/extensions');
      fs.mkdirSync(exts, { recursive: true });
      // Der Ordner gnome-extension/hostdock@patric existiert nicht mehr (umbenannt): der Link zeigt ins Leere.
      fs.symlinkSync(path.join(p.projDir, 'gnome-extension/hostdock@patric'), path.join(exts, 'hostdock@patric'));
      const res = await p.install();
      assert.equal(res.code, 0, res.stderr);
      assert.throws(() => fs.lstatSync(path.join(exts, 'hostdock@patric')));
      assert.equal(fs.realpathSync(path.join(exts, 'hostbuddy@patric')), fs.realpathSync(path.join(p.projDir, 'gnome-extension/hostbuddy@patric')));
    } finally {
      cleanup();
    }
  });

  it('ruft die Übernahme auf', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const p = makeInstallProject(home);
      const res = await p.install();
      assert.equal(res.code, 0, res.stderr);
      assert.ok(p.readLog().includes('hostbuddy --migrate'), p.readLog().join('\n'));
    } finally {
      cleanup();
    }
  });
});

// Nachgebautes Projekt: echtes Startskript, Attrappe von server/client.js (protokolliert nur) und npm-Attrappe.
// `npmExit`: Exit-Code der npm-Attrappe; bei 0 schreibt sie wie vite ein frisches ui/dist/index.html.
function makeFakeProject(home, { npmExit = 0 } = {}) {
  const proj = path.join(home, 'proj');
  for (const d of ['bin', 'server', 'ui/src', 'ui/dist', 'tools']) fs.mkdirSync(path.join(proj, d), { recursive: true });
  fs.copyFileSync(SCRIPT_PATH, path.join(proj, 'bin/hostbuddy'));
  fs.chmodSync(path.join(proj, 'bin/hostbuddy'), 0o755);
  const log = path.join(home, 'log.txt');
  fs.writeFileSync(
    path.join(proj, 'server/client.js'),
    `require('fs').appendFileSync(${JSON.stringify(log)}, 'client ' + process.argv.slice(2).join(' ') + '\\n');\n`
  );
  fs.writeFileSync(path.join(proj, 'package.json'), '{"type":"commonjs"}\n');
  fs.writeFileSync(path.join(proj, 'ui/index.html'), '<!doctype html>\n');
  fs.writeFileSync(path.join(proj, 'ui/src/App.svelte'), '<p>x</p>\n');
  const tools = path.join(proj, 'tools');
  fs.writeFileSync(path.join(tools, 'npm'), [
    '#!/usr/bin/env bash',
    `echo "npm $* in $PWD" >> ${JSON.stringify(log)}`,
    `if [[ ${npmExit} -eq 0 ]]; then mkdir -p ui/dist && echo built > ui/dist/index.html; fi`,
    `exit ${npmExit}`
  ].join('\n'), { mode: 0o755 });
  fs.symlinkSync(process.execPath, path.join(tools, 'node'));
  const browser = makeFakeBrowser(home, 'fake-browser', 'exit 0');
  const start = () => run(path.join(proj, 'bin/hostbuddy'), [], {
    timeoutMs: 10000,
    env: { HOME: home, PATH: `${tools}:/usr/bin:/bin`, HOSTBUDDY_BROWSER: browser, SSM_NO_DBUS: '1' }
  });
  const readLog = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  return { proj, start, readLog };
}

// Setzt die Änderungszeit: `age` Sekunden in der Vergangenheit.
function setAge(file, age) {
  const t = new Date(Date.now() - age * 1000);
  fs.utimesSync(file, t, t);
}

describe('bin/hostbuddy --migrate', () => {
  it('startet die Übernahme server/legacy.js und sonst nichts', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const { proj, readLog } = makeFakeProject(home);
      const log = path.join(home, 'log.txt');
      fs.writeFileSync(path.join(proj, 'server/legacy.js'), `require('fs').appendFileSync(${JSON.stringify(log)}, 'legacy\\n');\n`);
      const res = await run(path.join(proj, 'bin/hostbuddy'), ['--migrate'], {
        timeoutMs: 10000,
        env: { HOME: home, PATH: `${path.join(proj, 'tools')}:/usr/bin:/bin`, SSM_NO_DBUS: '1' }
      });
      assert.equal(res.code, 0, res.stderr);
      assert.deepEqual(readLog(), ['legacy']);
    } finally {
      cleanup();
    }
  });
});

describe('bin/hostbuddy baut eine veraltete Oberfläche neu (#12)', () => {
  it('baut, wenn ui/dist fehlt, und startet danach den Server', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const { proj, start, readLog } = makeFakeProject(home);
      fs.rmSync(path.join(proj, 'ui/dist'), { recursive: true });
      const res = await start();
      assert.equal(res.code, 0, res.stderr);
      assert.deepEqual(readLog(), [`npm run build in ${proj}`, 'client ensure', 'client window']);
    } finally {
      cleanup();
    }
  });

  it('baut, wenn eine Quelldatei neuer ist als der Build', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const { proj, start, readLog } = makeFakeProject(home);
      fs.writeFileSync(path.join(proj, 'ui/dist/index.html'), 'alt\n');
      for (const f of ['package.json', 'ui/index.html', 'ui/src', 'bin/hostbuddy']) setAge(path.join(proj, f), 600);
      setAge(path.join(proj, 'ui/dist/index.html'), 300);
      const res = await start();
      assert.equal(res.code, 0, res.stderr);
      assert.deepEqual(readLog(), [`npm run build in ${proj}`, 'client ensure', 'client window']);
    } finally {
      cleanup();
    }
  });

  // Das Favicon (#13) liegt in ui/public und verweist auf desktop/hostbuddy.svg; find folgt dem Symlink nicht.
  for (const rel of ['ui/public/favicon.svg', 'desktop/hostbuddy.svg']) {
    it(`baut, wenn ${rel} neuer ist als der Build`, async () => {
      const { home, cleanup } = makeTempHome();
      try {
        const { proj, start, readLog } = makeFakeProject(home);
        fs.mkdirSync(path.dirname(path.join(proj, rel)), { recursive: true });
        fs.writeFileSync(path.join(proj, rel), '<svg/>\n');
        fs.writeFileSync(path.join(proj, 'ui/dist/index.html'), 'alt\n');
        for (const f of ['package.json', 'ui/index.html', 'ui/src/App.svelte', 'ui/src']) setAge(path.join(proj, f), 600);
        setAge(path.join(proj, 'ui/dist/index.html'), 300);
        const res = await start();
        assert.equal(res.code, 0, res.stderr);
        assert.deepEqual(readLog(), [`npm run build in ${proj}`, 'client ensure', 'client window']);
      } finally {
        cleanup();
      }
    });
  }

  it('baut nicht, wenn der Build aktuell ist', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const { proj, start, readLog } = makeFakeProject(home);
      fs.writeFileSync(path.join(proj, 'ui/dist/index.html'), 'aktuell\n');
      for (const f of ['package.json', 'ui/index.html', 'ui/src/App.svelte', 'ui/src']) setAge(path.join(proj, f), 600);
      const res = await start();
      assert.equal(res.code, 0, res.stderr);
      assert.deepEqual(readLog(), ['client ensure', 'client window']);
    } finally {
      cleanup();
    }
  });

  it('startet mit Warnung auf dem alten Build, wenn der Neubau fehlschlägt', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const { proj, start, readLog } = makeFakeProject(home, { npmExit: 1 });
      fs.writeFileSync(path.join(proj, 'ui/dist/index.html'), 'alt\n');
      setAge(path.join(proj, 'ui/dist/index.html'), 600);
      const res = await start();
      assert.equal(res.code, 0, res.stderr);
      assert.deepEqual(readLog(), [`npm run build in ${proj}`, 'client ensure', 'client window']);
      assert.match(res.stderr, /Neubau der Oberfläche fehlgeschlagen/);
    } finally {
      cleanup();
    }
  });

  it('bricht ab, wenn der Neubau fehlschlägt und es keinen Build gibt', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const { proj, start, readLog } = makeFakeProject(home, { npmExit: 1 });
      fs.rmSync(path.join(proj, 'ui/dist'), { recursive: true });
      const res = await start();
      assert.equal(res.code, 1);
      assert.deepEqual(readLog(), [`npm run build in ${proj}`]);
      assert.match(res.stderr, /Oberfläche fehlt/);
    } finally {
      cleanup();
    }
  });
});
