import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { run } from '../server/run.js';

// Startet server/windowClass.js mit einer ausführbaren Browser-Attrappe des gegebenen Namens.
async function windowClassFor(browserName) {
  const { home, cleanup } = makeTempHome();
  try {
    const browser = path.join(home, browserName);
    fs.writeFileSync(browser, '#!/bin/sh\n', { mode: 0o755 });
    return await run('node', [path.resolve('server/windowClass.js')], {
      env: { HOME: '/h', HOSTBUDDY_BROWSER: browser }
    });
  } finally {
    cleanup();
  }
}

describe('server/windowClass.js', () => {
  it('gibt die Fensterkennung des gewählten Browsers aus', async () => {
    const res = await windowClassFor('microsoft-edge');
    assert.equal(res.code, 0, res.stderr);
    assert.equal(res.stdout, 'msedge-__h_.cache_hostbuddy_start.html-Default\n');
  });

  it('gibt bei unbekanntem Browser nichts aus', async () => {
    const res = await windowClassFor('firefox');
    assert.equal(res.code, 0, res.stderr);
    assert.equal(res.stdout, '');
  });
});
