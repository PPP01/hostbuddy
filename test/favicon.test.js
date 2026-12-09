import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

describe('Favicon (#13)', () => {
  it('verweist index.html auf das SVG-Favicon', () => {
    const html = fs.readFileSync('ui/index.html', 'utf8');
    assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />'), html);
    assert.equal(html.includes('href="data:,"'), false);
  });

  it('nutzt das App-Icon als Favicon', () => {
    assert.deepEqual(fs.readFileSync('ui/public/favicon.svg'), fs.readFileSync('desktop/hostbuddy.svg'));
  });
});
