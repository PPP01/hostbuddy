import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ICONS } from '../ui/src/lib/icons.js';
import { KIND_TABLE } from '../ui/src/lib/mountTarget.js';
import { ACTIONS, MARK_LEVELS } from '../ui/src/lib/viewModel.js';

const NAMEN = [
  'host', 'smb', 'folder', 'favorite', 'pinned', 'mount', 'unmount', 'login', 'code', 'files',
  'remote', 'terminal', 'password', 'search', 'recent', 'reload', 'settings', 'add', 'more',
  'overview', 'back', 'close', 'chevronDown', 'chevronRight', 'forward', 'error', 'drag', 'edit', 'logo', 'unmark',
];
const TAGS = new Set(['path', 'rect', 'circle']);

describe('Symbolsatz (#13)', () => {
  it('enthält jedes benötigte Symbol', () => {
    for (const name of NAMEN) {
      assert.ok(Array.isArray(ICONS[name]) && ICONS[name].length > 0, `Symbol fehlt: ${name}`);
    }
  });

  it('nutzt nur erlaubte SVG-Elemente mit Attributen', () => {
    for (const [name, elements] of Object.entries(ICONS)) {
      for (const el of elements) {
        assert.ok(TAGS.has(el.tag), `${name}: unerlaubtes Element ${el.tag}`);
        assert.equal(typeof el.attrs, 'object', `${name}: attrs fehlen`);
      }
    }
  });

  it('jede Aktion in ACTIONS hat ein Symbol in ICONS', () => {
    for (const [key, def] of Object.entries(ACTIONS)) {
      assert.ok(Array.isArray(ICONS[def.icon]), `Aktion ${key}: Symbol »${def.icon}« fehlt in ICONS`);
    }
  });

  it('jedes statusIcon der Arten hat ein Symbol in ICONS (#24)', () => {
    for (const [kind, entry] of Object.entries(KIND_TABLE)) {
      assert.ok(Array.isArray(ICONS[entry.statusIcon]), `Art ${kind}: Symbol »${entry.statusIcon}« fehlt in ICONS`);
    }
  });

  it('jedes Symbol einer Merk-Stufe ist in ICONS (#25)', () => {
    for (const l of MARK_LEVELS) {
      assert.ok(Array.isArray(ICONS[l.icon]), `Stufe ${l.label}: Symbol »${l.icon}« fehlt in ICONS`);
    }
  });

  it('»unmark« bleibt ungefüllt, auch wenn das Menü den gewählten Eintrag füllt (#25)', () => {
    for (const el of ICONS.unmark) assert.equal(el.attrs.fill, 'none');
  });
});
