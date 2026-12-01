import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { run } from '../server/run.js';

describe('scripts/shell-test.sh', () => {
  it('beendet beim Scheitern des Fixture-Aufbaus keinen Server des echten HOME', async () => {
    const { home, cleanup } = makeTempHome();
    try {
      // Nachgebautes Projekt: Prüfskript ohne fixture-home.js, client.js protokolliert sein HOME.
      const proj = path.join(home, 'proj');
      fs.mkdirSync(path.join(proj, 'scripts'), { recursive: true });
      fs.mkdirSync(path.join(proj, 'server'), { recursive: true });
      fs.copyFileSync(path.resolve('scripts/shell-test.sh'), path.join(proj, 'scripts/shell-test.sh'));
      fs.chmodSync(path.join(proj, 'scripts/shell-test.sh'), 0o755);
      const log = path.join(home, 'client.log');
      fs.writeFileSync(path.join(proj, 'server/client.js'), `require('fs').appendFileSync(${JSON.stringify(log)}, process.env.HOME + '\\n');\n`);
      fs.writeFileSync(path.join(proj, 'package.json'), '{"type":"commonjs"}\n');

      const realHome = path.join(home, 'echt');
      fs.mkdirSync(realHome);
      const res = await run(path.join(proj, 'scripts/shell-test.sh'), [home], { timeoutMs: 20000, env: { HOME: realHome } });
      assert.notEqual(res.code, 0);
      const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
      assert.deepEqual(calls.filter((h) => h === realHome), []);
    } finally {
      cleanup();
    }
  });
});
