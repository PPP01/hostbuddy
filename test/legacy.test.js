import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { migrateLegacy } from '../server/legacy.js';

const OLD_MAIN = 'ssh-mounter-automount.service';
const OLD_FAILED = 'ssh-mounter-automount-failed.service';

function setup(home, { endpointPid = null, units = false } = {}) {
  const oldConfig = path.join(home, '.config/ssh-mounter');
  const oldCache = path.join(home, '.cache/ssh-mounter');
  fs.mkdirSync(oldConfig, { recursive: true });
  fs.writeFileSync(path.join(oldConfig, 'state.json'), '{"favorites":[]}\n');
  fs.mkdirSync(path.join(oldCache, 'profile'), { recursive: true });
  fs.writeFileSync(path.join(oldCache, 'profile', 'Preferences'), '{}');
  fs.writeFileSync(path.join(oldCache, 'server.log'), 'alt\n');
  fs.writeFileSync(path.join(oldCache, 'lock'), '123');
  fs.writeFileSync(path.join(oldCache, 'start-0123456789abcdef.html'), '<html>');
  fs.writeFileSync(path.join(oldCache, 'ssh-mounter.code-workspace'), '{}');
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
  return { oldConfig, oldCache, unitDir, newConfig: path.join(home, '.config/hostdock'), newCache: path.join(home, '.cache/hostdock') };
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

describe('server/legacy.js – Übernahme aus ssh-mounter', () => {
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
      for (const f of ['endpoint.json', 'lock', 'start-0123456789abcdef.html', 'ssh-mounter.code-workspace']) {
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
      assert.ok(res.notes.some((n) => n.includes('PID 4242') && n.includes('übersprungen')), res.notes.join('\n'));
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
      assert.ok(res.notes.some((n) => n.includes('Browser') && n.includes('übersprungen')), res.notes.join('\n'));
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

  it('ist beim zweiten Lauf ein No-op', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      setup(home, { endpointPid: 999999, units: true });
      await migrateLegacy({ home, ...fakeDeps() });
      const deps = fakeDeps();
      const res = await migrateLegacy({ home, ...deps });
      assert.deepEqual(res, { moved: [], notes: [] });
      assert.deepEqual(deps.calls, []);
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
