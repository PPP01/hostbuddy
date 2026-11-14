import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeTempHome } from './helpers.js';

describe('makeTempHome', () => {
  it('erstellt ein temporäres Verzeichnis und entfernt es bei cleanup', () => {
    const { home, cleanup } = makeTempHome();
    assert.equal(fs.existsSync(home), true);
    assert.equal(fs.statSync(home).isDirectory(), true);
    cleanup();
    assert.equal(fs.existsSync(home), false);
  });
});
