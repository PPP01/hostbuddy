import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { run } from '../server/run.js';

const SCRIPT_PATH = path.resolve('bin/ssh-mounter');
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

describe('bin/ssh-mounter & bin/install-desktop', () => {
  it('startet Server und Browser ohne Token in Prozessargumenten und räumt auf (Test 1)', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const argsFile = path.join(home, 'browser-args.txt');
      const psFile = path.join(home, 'ps.txt');
      const fake = makeFakeBrowser(home, 'fake-browser', `
        printf '%s\\n' "$@" > "${argsFile}"
        ps -eo args > "${psFile}"
        sleep 1
      `);

      const res = await run(SCRIPT_PATH, [], {
        timeoutMs: 10000,
        env: { HOME: home, SSH_MOUNTER_BROWSER: fake }
      });
      assert.equal(res.code, 0, res.stderr);
      assert.equal(res.timedOut, false);

      const argsText = fs.readFileSync(argsFile, 'utf8');
      const cacheDir = path.join(home, '.cache/ssh-mounter');
      assert.ok(argsText.includes(`--app=file://${cacheDir}/start.html`));
      assert.ok(argsText.includes(`--user-data-dir=${cacheDir}/profile`));
      assert.ok(argsText.includes('--no-first-run'));
      assert.ok(argsText.includes('--no-default-browser-check'));
      assert.ok(argsText.includes('--disable-background-mode'));
      assert.equal(/[0-9a-f]{32}/.test(argsText), false);

      const psText = fs.readFileSync(psFile, 'utf8');
      assert.equal(psText.includes(`${cacheDir}/start.html`), true);
      assert.equal(/[0-9a-f]{32}/.test(psText.split('\n').filter((l) => l.includes(cacheDir)).join('\n')), false);
    } finally {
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
      const fake = makeFakeBrowser(home, 'fake-browser', `touch "${marker}"\nsleep 1`);

      const res = await run(SCRIPT_PATH, [], {
        timeoutMs: 10000,
        env: { HOME: home, PATH: '/usr/bin:/bin', SSH_MOUNTER_BROWSER: fake }
      });
      assert.equal(res.code, 0, res.stderr);
      assert.equal(fs.existsSync(marker), true);
    } finally {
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
      assert.equal(fs.existsSync(path.join(home, '.cache/ssh-mounter/start.html')), false);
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

  it('beendet Browser und Server bei SIGINT innerhalb von 3 Sekunden (Test 2)', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const marker = path.join(home, 'browser-started');
      const fake = makeFakeBrowser(home, 'fake-browser', `
        touch "${marker}"
        exec sleep 30
      `);

      const child = spawn(SCRIPT_PATH, [], {
        env: { ...process.env, HOME: home, SSH_MOUNTER_BROWSER: fake }
      });

      const deadline = Date.now() + 5000;
      while (!fs.existsSync(marker) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(fs.existsSync(marker), true);

      const t0 = Date.now();
      child.kill('SIGINT');
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('SIGINT timeout')), 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
      assert.ok(Date.now() - t0 < 3000);
    } finally {
      cleanup();
    }
  });

  it('beendet Browser sofort, wenn Server vorzeitig stirbt (Test 2b)', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const marker = path.join(home, 'browser-started');
      const fake = makeFakeBrowser(home, 'fake-browser', `
        touch "${marker}"
        exec sleep 30
      `);

      const child = spawn(SCRIPT_PATH, [], {
        env: { ...process.env, HOME: home, SSH_MOUNTER_BROWSER: fake }
      });

      const lockPath = path.join(home, '.cache/ssh-mounter/lock');
      const deadline = Date.now() + 5000;
      while ((!fs.existsSync(marker) || !fs.existsSync(lockPath)) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(fs.existsSync(lockPath), true);
      const serverPid = Number(fs.readFileSync(lockPath, 'utf8').trim());

      process.kill(serverPid, 'SIGTERM');
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Early server exit timeout')), 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    } finally {
      cleanup();
    }
  });

  it('meldet Zweitstart sofort mit Exit-Code 1 (Test 3 & 3b)', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const marker = path.join(home, 'browser-started');
      const fake = makeFakeBrowser(home, 'fake-browser', `
        touch "${marker}"
        exec sleep 10
      `);

      const first = spawn(SCRIPT_PATH, [], {
        env: { ...process.env, HOME: home, SSH_MOUNTER_BROWSER: fake }
      });

      const deadline = Date.now() + 5000;
      while (!fs.existsSync(marker) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(fs.existsSync(marker), true);

      const t0 = Date.now();
      const second = await run(SCRIPT_PATH, [], {
        timeoutMs: 3000,
        env: { HOME: home, SSH_MOUNTER_BROWSER: fake }
      });
      const elapsed = Date.now() - t0;
      assert.equal(second.code, 1);
      assert.ok(second.stderr.includes('ssh-mounter läuft bereits.'));
      assert.ok(elapsed < 2000, `Zweitstart dauerte ${elapsed} ms`);

      first.kill('SIGTERM');
      await new Promise((r) => first.once('exit', r));
    } finally {
      cleanup();
    }
  });

  it('bricht bei fehlendem gesetzten Browser ohne Fallback ab (Test 4)', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const res = await run(SCRIPT_PATH, [], {
        timeoutMs: 5000,
        env: { HOME: home, SSH_MOUNTER_BROWSER: 'browser-gibt-es-nicht-xyz' }
      });
      assert.equal(res.code, 1);
    } finally {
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
      fs.writeFileSync(path.join(projDir, 'bin/ssh-mounter'), '#!/bin/sh\n', { mode: 0o755 });
      fs.writeFileSync(path.join(projDir, 'desktop/ssh-mounter.svg'), '<svg/>', 'utf8');

      const res = await run(path.join(projDir, 'bin/install-desktop'), [], {
        env: { HOME: home }
      });
      assert.equal(res.code, 0, res.stderr);

      const desktopFile = path.join(home, '.local/share/applications/ssh-mounter.desktop');
      assert.ok(fs.lstatSync(desktopFile).isSymbolicLink());
      assert.equal(fs.realpathSync(desktopFile), fs.realpathSync(path.join(projDir, 'desktop/ssh-mounter.desktop')));
      const content = fs.readFileSync(desktopFile, 'utf8');
      assert.ok(content.includes(`Exec="${path.join(projDir, 'bin/ssh-mounter')}"`));
      assert.ok(content.includes(`Icon=${path.join(projDir, 'desktop/ssh-mounter.svg')}`));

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
});

// Nachgebautes Projekt: echtes Startskript, Server-Attrappe (beendet sich sofort) und npm-Attrappe.
// `npmExit`: Exit-Code der npm-Attrappe; bei 0 schreibt sie wie vite ein frisches ui/dist/index.html.
function makeFakeProject(home, { npmExit = 0 } = {}) {
  const proj = path.join(home, 'proj');
  for (const d of ['bin', 'server', 'ui/src', 'ui/dist', 'tools']) fs.mkdirSync(path.join(proj, d), { recursive: true });
  fs.copyFileSync(SCRIPT_PATH, path.join(proj, 'bin/ssh-mounter'));
  fs.chmodSync(path.join(proj, 'bin/ssh-mounter'), 0o755);
  const log = path.join(home, 'log.txt');
  fs.writeFileSync(path.join(proj, 'server/index.js'), `require('fs').appendFileSync(${JSON.stringify(log)}, 'server\\n');\n`);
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
  const start = () => run(path.join(proj, 'bin/ssh-mounter'), [], {
    timeoutMs: 10000,
    env: { HOME: home, PATH: `${tools}:/usr/bin:/bin`, SSH_MOUNTER_BROWSER: browser }
  });
  const readLog = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  return { proj, start, readLog };
}

// Setzt die Änderungszeit: `age` Sekunden in der Vergangenheit.
function setAge(file, age) {
  const t = new Date(Date.now() - age * 1000);
  fs.utimesSync(file, t, t);
}

describe('bin/ssh-mounter baut eine veraltete Oberfläche neu (#12)', () => {
  it('baut, wenn ui/dist fehlt, und startet danach den Server', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const { proj, start, readLog } = makeFakeProject(home);
      fs.rmSync(path.join(proj, 'ui/dist'), { recursive: true });
      const res = await start();
      assert.equal(res.code, 0, res.stderr);
      assert.deepEqual(readLog(), [`npm run build in ${proj}`, 'server']);
    } finally {
      cleanup();
    }
  });

  it('baut, wenn eine Quelldatei neuer ist als der Build', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const { proj, start, readLog } = makeFakeProject(home);
      fs.writeFileSync(path.join(proj, 'ui/dist/index.html'), 'alt\n');
      for (const f of ['package.json', 'ui/index.html', 'ui/src', 'bin/ssh-mounter']) setAge(path.join(proj, f), 600);
      setAge(path.join(proj, 'ui/dist/index.html'), 300);
      const res = await start();
      assert.equal(res.code, 0, res.stderr);
      assert.deepEqual(readLog(), [`npm run build in ${proj}`, 'server']);
    } finally {
      cleanup();
    }
  });

  it('baut nicht, wenn der Build aktuell ist', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const { proj, start, readLog } = makeFakeProject(home);
      fs.writeFileSync(path.join(proj, 'ui/dist/index.html'), 'aktuell\n');
      for (const f of ['package.json', 'ui/index.html', 'ui/src/App.svelte', 'ui/src']) setAge(path.join(proj, f), 600);
      const res = await start();
      assert.equal(res.code, 0, res.stderr);
      assert.deepEqual(readLog(), ['server']);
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
      assert.deepEqual(readLog(), [`npm run build in ${proj}`, 'server']);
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
