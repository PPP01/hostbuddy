import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

describe('scripts/dev-fixture.js', () => {
  it('gibt eine Start-URL aus, mit der man sich in der Oberfläche anmelden kann', async () => {
    const child = spawn(process.execPath, [path.resolve('scripts/dev-fixture.js')], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { out += d.toString(); });
    try {
      let match = null;
      const deadline = Date.now() + 15000;
      while (!match && Date.now() < deadline) {
        match = /Start-URL[^\n]*?(file:\/\/\S+\/start-[0-9a-f]{16}\.html)/.exec(out);
        if (!match) await new Promise((r) => setTimeout(r, 50));
      }
      assert.ok(match, `Keine Start-URL:\n${out}`);
      const file = new URL(match[1]).pathname;
      const html = fs.readFileSync(file, 'utf8');
      const action = /action="([^"]+)"/.exec(html)[1];
      const token = /name="t"\s+value="([0-9a-f]{64})"/.exec(html)[1];
      const res = await fetch(action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `t=${token}`
      });
      assert.equal(res.status, 200);
    } finally {
      child.kill('SIGINT');
      await new Promise((r) => child.once('exit', r));
    }
  });
});
