import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { makeTempHome } from './helpers.js';
import { migrateLegacy } from '../server/legacy.js';

const OLD_MAIN = 'hostdock-automount.service';
const OLD_FAILED = 'hostdock-automount-failed.service';

const OLD_HOSTS = '# Von HostDock verwaltet.\n\nHost x\n    HostName 1.2.3.4\n';
const SSH_CONFIG = 'Include ~/.ssh/hostdock.config\n\nHost y\n    User git\n';

// Eigene SSH-Datei des Vorgängers samt Include in ~/.ssh/config, beides 0600 wie bei ssh üblich.
function setupSsh(home) {
  const sshDir = path.join(home, '.ssh');
  fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 });
  const s = {
    sshDir,
    sshConfig: path.join(sshDir, 'config'),
    oldHosts: path.join(sshDir, 'hostdock.config'),
    newHosts: path.join(sshDir, 'hostbuddy.config')
  };
  fs.writeFileSync(s.oldHosts, OLD_HOSTS, { mode: 0o600 });
  fs.writeFileSync(s.sshConfig, SSH_CONFIG, { mode: 0o600 });
  return s;
}

const now = () => new Date(2026, 11, 9, 12, 0, 0);

function setup(home, { endpointPid = null, units = false } = {}) {
  const oldConfig = path.join(home, '.config/hostdock');
  const oldCache = path.join(home, '.cache/hostdock');
  fs.mkdirSync(oldConfig, { recursive: true });
  fs.writeFileSync(path.join(oldConfig, 'state.json'), '{"favorites":[]}\n');
  fs.mkdirSync(path.join(oldCache, 'profile'), { recursive: true });
  fs.writeFileSync(path.join(oldCache, 'profile', 'Preferences'), '{}');
  fs.writeFileSync(path.join(oldCache, 'server.log'), 'alt\n');
  fs.writeFileSync(path.join(oldCache, 'lock'), '123');
  fs.writeFileSync(path.join(oldCache, 'start-0123456789abcdef.html'), '<html>');
  fs.writeFileSync(path.join(oldCache, 'hostdock.code-workspace'), '{}');
  if (endpointPid !== null) {
    const ep = { protocol: 1, pid: endpointPid, port: 4711, startedAt: 1, key: 'a'.repeat(64) };
    fs.writeFileSync(path.join(oldCache, 'endpoint.json'), JSON.stringify(ep));
  }
  const unitDir = path.join(home, '.config/systemd/user');
  if (units) {
    fs.mkdirSync(unitDir, { recursive: true });
    fs.writeFileSync(path.join(unitDir, OLD_MAIN), '[Unit]\n');
    fs.writeFileSync(path.join(unitDir, OLD_FAILED), '[Unit]\n');
  }
  return { oldConfig, oldCache, unitDir, newConfig: path.join(home, '.config/hostbuddy'), newCache: path.join(home, '.cache/hostbuddy') };
}

function fakeDeps({ enabled = true } = {}) {
  const calls = [];
  return {
    calls,
    run: async (cmd, args) => {
      calls.push([cmd, ...args].join(' '));
      if (args.includes('is-enabled')) return enabled ? { code: 0, stdout: 'enabled\n', stderr: '' } : { code: 1, stdout: 'disabled\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    },
    syncUnits: async (n) => {
      calls.push(`syncUnits ${n}`);
      return {};
    },
    isOldServer: () => false,
    profileBusy: () => false,
    stopOld: async () => {
      calls.push('stopOld');
      return true;
    }
  };
}

describe('server/legacy.js – Übernahme aus hostdock', () => {
  it('verschiebt Konfiguration und Cache und räumt Laufzeitdateien weg', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const s = setup(home, { endpointPid: 999999 });
      const res = await migrateLegacy({ home, ...fakeDeps() });
      assert.equal(fs.readFileSync(path.join(s.newConfig, 'state.json'), 'utf8'), '{"favorites":[]}\n');
      assert.equal(fs.existsSync(s.oldConfig), false);
      assert.equal(fs.existsSync(s.oldCache), false);
      assert.ok(fs.existsSync(path.join(s.newCache, 'profile', 'Preferences')));
      assert.ok(fs.existsSync(path.join(s.newCache, 'server.log')));
      for (const f of ['endpoint.json', 'lock', 'start-0123456789abcdef.html', 'hostdock.code-workspace']) {
        assert.equal(fs.existsSync(path.join(s.newCache, f)), false, f);
      }
      assert.deepEqual(res.moved, [s.newConfig, s.newCache]);
      assert.deepEqual(res.notes, []);
    } finally {
      cleanup();
    }
  });

  it('überschreibt nie einen vorhandenen neuen Ordner', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const s = setup(home);
      fs.mkdirSync(s.newConfig, { recursive: true });
      fs.writeFileSync(path.join(s.newConfig, 'state.json'), '{"neu":true}');
      const res = await migrateLegacy({ home, ...fakeDeps() });
      assert.equal(fs.readFileSync(path.join(s.newConfig, 'state.json'), 'utf8'), '{"neu":true}');
      assert.ok(fs.existsSync(path.join(s.oldConfig, 'state.json')));
      assert.ok(res.notes.some((n) => n.includes(s.newConfig) && n.includes('bleibt unverändert')), res.notes.join('\n'));
      assert.deepEqual(res.moved, [s.newCache]);
    } finally {
      cleanup();
    }
  });

  it('beendet zuerst einen laufenden alten Server', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const s = setup(home, { endpointPid: 4242 });
      const deps = fakeDeps();
      let stoppedBeforeMove = null;
      deps.isOldServer = (pid) => pid === 4242;
      deps.stopOld = async (ep) => {
        stoppedBeforeMove = fs.existsSync(s.oldConfig) && ep.pid === 4242;
        return true;
      };
      const res = await migrateLegacy({ home, ...deps });
      assert.equal(stoppedBeforeMove, true);
      assert.deepEqual(res.moved, [s.newConfig, s.newCache]);
    } finally {
      cleanup();
    }
  });

  it('verschiebt nichts, wenn der alte Server nicht endet', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const s = setup(home, { endpointPid: 4242 });
      const deps = fakeDeps();
      deps.isOldServer = () => true;
      deps.stopOld = async () => false;
      const res = await migrateLegacy({ home, ...deps });
      assert.ok(fs.existsSync(path.join(s.oldConfig, 'state.json')));
      assert.equal(fs.existsSync(s.newConfig), false);
      assert.deepEqual(res.moved, []);
      assert.ok(res.notes.some((n) => n.includes('PID 4242') && n.includes('Übernahme von Ordnern und SSH-Datei übersprungen') && n.includes('bin/install-desktop erneut ausführen')), res.notes.join('\n'));
    } finally {
      cleanup();
    }
  });

  it('wartet, bis der alte Browser sein Profil freigibt, und verschiebt dann', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const s = setup(home, { endpointPid: 4242 });
      const deps = fakeDeps();
      deps.isOldServer = () => true;
      let checks = 0;
      const seen = [];
      deps.profileBusy = (dir) => {
        seen.push(dir);
        checks += 1;
        return checks < 3;
      };
      const res = await migrateLegacy({ home, ...deps, busyPollMs: 1, busyTimeoutMs: 1000 });
      assert.equal(seen[0], path.join(s.oldCache, 'profile'));
      assert.equal(checks, 3);
      assert.deepEqual(res.moved, [s.newConfig, s.newCache]);
    } finally {
      cleanup();
    }
  });

  it('verschiebt nichts, solange ein alter Browser das Profil noch benutzt', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const s = setup(home);
      const deps = fakeDeps();
      deps.profileBusy = () => true;
      const res = await migrateLegacy({ home, ...deps, busyPollMs: 1, busyTimeoutMs: 20 });
      assert.ok(fs.existsSync(path.join(s.oldConfig, 'state.json')));
      assert.equal(fs.existsSync(s.newCache), false);
      assert.deepEqual(res.moved, []);
      assert.ok(res.notes.some((n) => n.includes('Browserfenster von hostdock') && n.includes('Übernahme von Ordnern und SSH-Datei übersprungen') && n.includes('bin/install-desktop erneut ausführen')), res.notes.join('\n'));
    } finally {
      cleanup();
    }
  });

  it('ersetzt alte Units: prüfen, deaktivieren, löschen, neu laden, neue aktivieren', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const s = setup(home, { units: true });
      const deps = fakeDeps({ enabled: true });
      const res = await migrateLegacy({ home, ...deps });
      assert.deepEqual(deps.calls, [
        `systemctl --user is-enabled ${OLD_MAIN}`,
        `systemctl --user disable ${OLD_MAIN}`,
        'systemctl --user daemon-reload',
        'syncUnits 1'
      ]);
      assert.equal(fs.existsSync(path.join(s.unitDir, OLD_MAIN)), false);
      assert.equal(fs.existsSync(path.join(s.unitDir, OLD_FAILED)), false);
      assert.ok(res.moved.includes(OLD_MAIN));
    } finally {
      cleanup();
    }
  });

  it('aktiviert keine neue Unit, wenn die alte nicht aktiviert war', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      setup(home, { units: true });
      const deps = fakeDeps({ enabled: false });
      await migrateLegacy({ home, ...deps });
      assert.equal(deps.calls.includes('syncUnits 1'), false);
      assert.ok(deps.calls.includes('systemctl --user daemon-reload'));
    } finally {
      cleanup();
    }
  });

  it('verschiebt die eigene SSH-Datei und biegt das Include um', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const s = setup(home);
      const ssh = setupSsh(home);
      const res = await migrateLegacy({ home, ...fakeDeps(), now });
      assert.equal(fs.existsSync(ssh.oldHosts), false);
      assert.equal(fs.readFileSync(ssh.newHosts, 'utf8'), OLD_HOSTS);
      assert.equal(fs.statSync(ssh.newHosts).mode & 0o777, 0o600);
      assert.equal(fs.readFileSync(ssh.sshConfig, 'utf8'), 'Include ~/.ssh/hostbuddy.config\n\nHost y\n    User git\n');
      assert.equal(fs.statSync(ssh.sshConfig).mode & 0o777, 0o600);
      assert.deepEqual(res.moved, [s.newConfig, s.newCache, ssh.newHosts, ssh.sshConfig]);
      assert.deepEqual(res.notes, []);
    } finally {
      cleanup();
    }
  });

  it('lässt die SSH-Dateien stehen, wenn beide existieren', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      setup(home);
      const ssh = setupSsh(home);
      fs.writeFileSync(ssh.newHosts, 'neu\n', { mode: 0o600 });
      const res = await migrateLegacy({ home, ...fakeDeps(), now });
      assert.equal(fs.readFileSync(ssh.oldHosts, 'utf8'), OLD_HOSTS);
      assert.equal(fs.readFileSync(ssh.newHosts, 'utf8'), 'neu\n');
      assert.equal(fs.readFileSync(ssh.sshConfig, 'utf8'), SSH_CONFIG);
      assert.equal(res.moved.includes(ssh.sshConfig), false);
      assert.ok(
        res.notes.some((n) => n === `${ssh.newHosts} existiert bereits – ${ssh.oldHosts} bleibt unverändert.`),
        res.notes.join('\n')
      );
    } finally {
      cleanup();
    }
  });

  it('lässt die SSH-Datei stehen, solange der alte Server läuft', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      setup(home, { endpointPid: 4242 });
      const ssh = setupSsh(home);
      const deps = fakeDeps();
      deps.isOldServer = () => true;
      deps.stopOld = async () => false;
      const res = await migrateLegacy({ home, ...deps, now });
      assert.equal(fs.readFileSync(ssh.oldHosts, 'utf8'), OLD_HOSTS);
      assert.equal(fs.existsSync(ssh.newHosts), false);
      assert.equal(fs.readFileSync(ssh.sshConfig, 'utf8'), SSH_CONFIG);
      assert.deepEqual(res.moved, []);
    } finally {
      cleanup();
    }
  });

  it('ersetzt die Units auch, wenn sich das Include nicht umbiegen lässt', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      setup(home, { units: true });
      const ssh = setupSsh(home);
      fs.rmSync(ssh.sshConfig);
      fs.symlinkSync(path.join(home, 'gibt-es-nicht'), ssh.sshConfig);
      const res = await migrateLegacy({ home, ...fakeDeps(), now });
      assert.equal(fs.readFileSync(ssh.newHosts, 'utf8'), OLD_HOSTS);
      assert.equal(fs.lstatSync(ssh.sshConfig).isSymbolicLink(), true);
      assert.ok(res.moved.includes(ssh.newHosts));
      assert.ok(res.moved.includes(OLD_MAIN), 'Units trotzdem ersetzt');
      assert.ok(res.notes.some((n) => n.includes(ssh.sshConfig) && n.includes('Symlink')), res.notes.join('\n'));
    } finally {
      cleanup();
    }
  });

  it('weist darauf hin, wenn die Datei verschoben, aber kein Include umgebogen wurde', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      setup(home);
      const ssh = setupSsh(home);
      fs.writeFileSync(ssh.sshConfig, 'Host y\n    User git\n', { mode: 0o600 });
      const res = await migrateLegacy({ home, ...fakeDeps(), now });
      assert.equal(fs.readFileSync(ssh.newHosts, 'utf8'), OLD_HOSTS);
      assert.equal(fs.readFileSync(ssh.sshConfig, 'utf8'), 'Host y\n    User git\n');
      assert.ok(
        res.notes.includes('In ~/.ssh/config fand sich kein Include auf ~/.ssh/hostdock.config – bitte prüfen, ob ~/.ssh/hostbuddy.config eingebunden ist.'),
        res.notes.join('\n')
      );
      const again = await migrateLegacy({ home, ...fakeDeps(), now });
      assert.deepEqual(again, { moved: [], notes: [] });
    } finally {
      cleanup();
    }
  });

  it('lässt ~/.ssh/config unberührt, wenn sie kein gültiges UTF-8 ist', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      setup(home);
      const ssh = setupSsh(home);
      const raw = Buffer.from('# Server f\xFCr Br\xFChl\nInclude ~/.ssh/hostdock.config\n', 'latin1');
      fs.writeFileSync(ssh.sshConfig, raw, { mode: 0o600 });
      const res = await migrateLegacy({ home, ...fakeDeps(), now });
      assert.equal(fs.readFileSync(ssh.newHosts, 'utf8'), OLD_HOSTS);
      assert.ok(fs.readFileSync(ssh.sshConfig).equals(raw));
      assert.equal(res.moved.includes(ssh.sshConfig), false);
      assert.ok(res.notes.some((n) => n.includes('kein gültiges UTF-8')), res.notes.join('\n'));
      assert.deepEqual(fs.readdirSync(ssh.sshDir).filter((n) => n.includes('.bak-')), []);
    } finally {
      cleanup();
    }
  });

  it('beendet einen echten alten Server (Projektordner inzwischen umbenannt), bevor Ordner verschoben werden', async () => {
    const { home, cleanup } = makeTempHome();
    let child = null;
    try {
      const s = setup(home);
      const oldRoot = path.join(home, 'old', 'ssh-mounter');
      fs.mkdirSync(path.join(oldRoot, 'server'), { recursive: true });
      const marker = path.join(home, 'quit-marker.txt');
      fs.writeFileSync(path.join(oldRoot, 'server', 'index.js'), "const http = require('node:http');\nconst fs = require('node:fs');\nconst [marker, watched] = process.argv.slice(2);\nconst srv = http.createServer((req, res) => {\n  if (req.method === 'POST' && req.url === '/api/quit') {\n    fs.writeFileSync(marker, fs.existsSync(watched) ? 'ordner-noch-da' : 'ordner-schon-weg');\n    res.end('{}', () => process.exit(0));\n  } else res.end('{}');\n});\nsrv.listen(0, '127.0.0.1', () => process.stdout.write(String(srv.address().port) + '\\n'));\n");
      child = spawn(process.execPath, [path.join(oldRoot, 'server', 'index.js'), marker, s.oldConfig], { stdio: ['ignore', 'pipe', 'inherit'] });
      const port = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', () => reject(new Error('Kindprozess vorzeitig beendet')));
        child.stdout.once('data', (d) => resolve(Number(String(d).trim())));
      });
      const ep = { protocol: 1, pid: child.pid, port, startedAt: 1, key: 'a'.repeat(64) };
      fs.writeFileSync(path.join(s.oldCache, 'endpoint.json'), JSON.stringify(ep));
      fs.renameSync(oldRoot, path.join(home, 'old', 'hostbuddy'));

      const { run, syncUnits, profileBusy } = fakeDeps();
      const res = await migrateLegacy({ home, run, syncUnits, profileBusy, now });

      assert.equal(fs.readFileSync(marker, 'utf8'), 'ordner-noch-da');
      if (child.exitCode === null) await new Promise((r) => child.once('exit', r));
      assert.equal(child.exitCode, 0, 'Server hat sich per /api/quit beendet');
      assert.deepEqual(res.moved, [s.newConfig, s.newCache]);
      assert.deepEqual(res.notes, []);
    } finally {
      child?.kill('SIGKILL');
      cleanup();
    }
  });

  it('ist beim zweiten Lauf ein No-op', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      setup(home, { endpointPid: 999999, units: true });
      const ssh = setupSsh(home);
      await migrateLegacy({ home, ...fakeDeps(), now });
      const sshFiles = fs.readdirSync(ssh.sshDir).sort();
      const configMtime = fs.statSync(ssh.sshConfig).mtimeMs;
      const deps = fakeDeps();
      const res = await migrateLegacy({ home, ...deps, now });
      assert.deepEqual(res, { moved: [], notes: [] });
      assert.deepEqual(deps.calls, []);
      assert.deepEqual(fs.readdirSync(ssh.sshDir).sort(), sshFiles, 'keine neue Sicherung in ~/.ssh');
      assert.equal(fs.statSync(ssh.sshConfig).mtimeMs, configMtime);
    } finally {
      cleanup();
    }
  });

  it('ohne Altlasten passiert nichts', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      const deps = fakeDeps();
      assert.deepEqual(await migrateLegacy({ home, ...deps }), { moved: [], notes: [] });
      assert.deepEqual(deps.calls, []);
    } finally {
      cleanup();
    }
  });
});
