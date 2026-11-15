import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { shellQuote } from '../server/shell.js';

describe('shellQuote', () => {
  const names = ['a b', "it's", '$HOME', '`x`', 'a;b', '-n', '"q"', 'a\\b', 'ä'];

  for (const name of names) {
    it(`gibt ${JSON.stringify(name)} über eine echte sh unverändert zurück`, () => {
      const out = execFileSync('sh', ['-c', 'printf %s ' + shellQuote(name)], { encoding: 'utf8' });
      assert.equal(out, name);
    });
  }

  it('maskiert einfache Anführungszeichen als \'\\\'\'', () => {
    assert.equal(shellQuote("it's"), "'it'\\''s'");
  });
});
