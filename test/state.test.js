import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import {
  normalizeRemotePath,
  loadState,
  saveState,
  seedFromHints,
  pruneState,
  createGroup,
  renameGroup,
  deleteGroup,
  moveGroup,
  setHostGroup,
  setDefaultPath,
  buildView,
  DEFAULT_SETTINGS,
  setSettings,
  setGroupCollapsed
} from '../server/state.js';

describe('normalizeRemotePath', () => {
  it('normalisiert absolute Pfade und lehnt ungültige ab', () => {
    assert.equal(normalizeRemotePath(''), '');
    assert.equal(normalizeRemotePath('/'), '/');
    assert.equal(normalizeRemotePath('/a//b/'), '/a/b');
    assert.equal(normalizeRemotePath('/docker-data/mqtt/'), '/docker-data/mqtt');
    assert.equal(normalizeRemotePath('/a/../b'), null);
    assert.equal(normalizeRemotePath('a/b'), null);
    assert.equal(normalizeRemotePath('/a\nb'), null);
    assert.equal(normalizeRemotePath('/a\x00b'), null);
  });
});

describe('loadState & saveState', () => {
  it('führt Laden/Speichern-Rundlauf aus und legt korruptes JSON beiseite', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const statePath = path.join(home, '.config/ssh-mounter/state.json');
      const empty = loadState(statePath);
      assert.deepEqual(empty, { seeded: false, groups: [], hostGroup: {}, defaultPath: {}, settings: DEFAULT_SETTINGS, collapsed: [] });

      const sample = {
        seeded: true,
        groups: ['Home', 'Docker'],
        hostGroup: { wrt: 'Home', docker1: 'Docker' },
        defaultPath: { docker1: '/docker-data' },
        settings: { view: 'list', buttons: 'icon', theme: 'dark' },
        collapsed: ['Home']
      };
      saveState(statePath, sample);
      assert.deepEqual(loadState(statePath), sample);

      fs.writeFileSync(statePath, '{kaputt', 'utf8');
      const recovered = loadState(statePath, () => new Date('2026-11-14T12:00:00.000Z'));
      assert.deepEqual(recovered, { seeded: false, groups: [], hostGroup: {}, defaultPath: {}, settings: DEFAULT_SETTINGS, collapsed: [] });
      const files = fs.readdirSync(path.dirname(statePath));
      assert.ok(files.some((f) => f.startsWith('state.json.corrupt-')));
    } finally {
      cleanup();
    }
  });
});

describe('seedFromHints & pruneState', () => {
  it('belegt nur beim ersten Mal vor und bereinigt verschwundene Hosts', () => {
    const s0 = { seeded: false, groups: [], hostGroup: {}, defaultPath: {} };
    const s1 = seedFromHints(s0, { wrt: 'Home', docker1: 'Docker', gone: 'Old' }, ['wrt', 'docker1']);
    assert.equal(s1.seeded, true);
    assert.deepEqual(s1.groups, ['Home', 'Docker']);
    assert.deepEqual(s1.hostGroup, { wrt: 'Home', docker1: 'Docker' });
    assert.equal(s0.seeded, false);

    const s2 = seedFromHints(s1, { extra: 'Neu' }, ['wrt', 'docker1', 'extra']);
    assert.deepEqual(s2.groups, ['Home', 'Docker']);

    const withPath = setDefaultPath(s1, 'docker1', '/docker-data');
    const pruned = pruneState(withPath, ['DOCKER1']);
    assert.deepEqual(pruned.hostGroup, { docker1: 'Docker' });
    assert.deepEqual(pruned.defaultPath, { docker1: '/docker-data' });
  });
});

describe('Gruppenoperationen', () => {
  it('erstellt, benennt um, verschiebt und löscht Gruppen mit Validierung', () => {
    let s = { seeded: true, groups: [], hostGroup: {}, defaultPath: {} };
    s = createGroup(s, 'Home');
    s = createGroup(s, 'Docker');
    assert.deepEqual(s.groups, ['Home', 'Docker']);

    assert.throws(() => createGroup(s, 'Home'), (e) => e.code === 'DUPLICATE');
    assert.throws(() => createGroup(s, ''), (e) => e.code === 'INVALID');
    assert.throws(() => createGroup(s, 'x'.repeat(41)), (e) => e.code === 'INVALID');
    assert.throws(() => createGroup(s, 'a\nb'), (e) => e.code === 'INVALID');

    s = setHostGroup(s, 'wrt', 'Home');
    assert.throws(() => setHostGroup(s, 'wrt', 'Unbekannt'), (e) => e.code === 'UNKNOWN_GROUP');

    assert.throws(() => renameGroup(s, 'Home', 'Docker'), (e) => e.code === 'DUPLICATE');
    s = renameGroup(s, 'Home', 'Netz');
    assert.deepEqual(s.groups, ['Netz', 'Docker']);
    assert.equal(s.hostGroup.wrt, 'Netz');

    assert.deepEqual(moveGroup(s, 'Netz', -1).groups, ['Netz', 'Docker']);
    assert.deepEqual(moveGroup(s, 'Docker', 1).groups, ['Netz', 'Docker']);
    s = moveGroup(s, 'Netz', 1);
    assert.deepEqual(s.groups, ['Docker', 'Netz']);

    s = deleteGroup(s, 'Netz');
    assert.deepEqual(s.groups, ['Docker']);
    assert.equal(s.hostGroup.wrt, undefined);

    assert.throws(() => setDefaultPath(s, 'wrt', '/a/../b'), (e) => e.code === 'INVALID');
  });
});

describe('buildView', () => {
  it('baut Gruppenreihenfolge, Fallbacks und case-insensitive Mount-Zuordnung', () => {
    const hosts = [
      { alias: 'zeta', sourceFile: 'c' },
      { alias: 'HA', sourceFile: 'c' },
      { alias: 'alpha', sourceFile: 'c' }
    ];
    const state = {
      seeded: true,
      groups: ['Leer', 'Home'],
      hostGroup: { ha: 'Home', alpha: 'Verwaist' },
      defaultPath: { ha: '/config' }
    };
    const mounted = [{ alias: 'ha', mountpoint: '/mnt/ha' }];
    const view = buildView(hosts, state, mounted);

    assert.deepEqual(view.groups.map((g) => g.name), ['Leer', 'Home', '']);
    assert.deepEqual(view.groups[0].hosts, []);
    assert.equal(view.groups[1].hosts[0].alias, 'HA');
    assert.equal(view.groups[1].hosts[0].mounted, true);
    assert.equal(view.groups[1].hosts[0].mountpoint, '/mnt/ha');
    assert.equal(view.groups[1].hosts[0].defaultPath, '/config');
    assert.deepEqual(view.groups[2].hosts.map((h) => h.alias), ['alpha', 'zeta']);
  });
});

describe('Einstellungen und Zuklappen', () => {
  const base = {
    seeded: true,
    groups: ['Home', 'Docker'],
    hostGroup: {},
    defaultPath: {},
    settings: { ...DEFAULT_SETTINGS },
    collapsed: []
  };

  function withState(content, fn) {
    const { home, cleanup } = makeTempHome();
    try {
      const p = path.join(home, '.config/ssh-mounter/state.json');
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, JSON.stringify(content), 'utf8');
      fn(p);
    } finally {
      cleanup();
    }
  }

  it('lädt 0.1-Zustand mit Voreinstellungen und verwirft nur ungültige Teile', () => {
    withState({
      seeded: true, groups: ['Home'], hostGroup: { ha: 'Home' }, defaultPath: {},
      settings: { view: 'list', theme: 'blau', extra: 1 }, collapsed: [1, 'Home', 'Home']
    }, (p) => {
      const s = loadState(p);
      assert.deepEqual(s.settings, { view: 'list', buttons: 'both', theme: 'system' });
      assert.deepEqual(s.collapsed, ['Home']);
      assert.deepEqual(s.hostGroup, { ha: 'Home' });
    });
    withState({ seeded: true, groups: ['Home'], hostGroup: {}, defaultPath: {} }, (p01) => {
      assert.deepEqual(loadState(p01).settings, DEFAULT_SETTINGS);
      assert.deepEqual(loadState(p01).collapsed, []);
    });
  });

  it('seedFromHints und pruneState behalten settings und collapsed', () => {
    const s0 = { seeded: false, groups: [], hostGroup: {}, defaultPath: {},
      settings: { view: 'list', buttons: 'icon', theme: 'dark' }, collapsed: [''] };
    const s1 = pruneState(seedFromHints(s0, { a: 'G' }, ['a']), ['a']);
    assert.deepEqual(s1.settings, s0.settings);
    assert.deepEqual(s1.collapsed, ['']);
  });

  it('setSettings prüft Schlüssel und Werte', () => {
    const s = setSettings(base, { theme: 'dark' });
    assert.equal(s.settings.theme, 'dark');
    assert.equal(s.settings.view, base.settings.view);
    assert.throws(() => setSettings(base, { theme: 'blau' }), { code: 'INVALID' });
    assert.throws(() => setSettings(base, { farbe: 'dark' }), { code: 'INVALID' });
    for (const bad of [null, [], 5, 'dark']) {
      assert.throws(() => setSettings(base, bad), { code: 'INVALID' });
    }
  });

  it('lädt ungültige Typen einzeln und behält den Rest', () => {
    withState({
      seeded: true, groups: ['Home'], hostGroup: { ha: 'Home' }, defaultPath: {},
      settings: null, collapsed: 'Home'
    }, (pBadTypes) => {
      const s = loadState(pBadTypes);
      assert.deepEqual(s.settings, DEFAULT_SETTINGS);
      assert.deepEqual(s.collapsed, []);
      assert.deepEqual(s.hostGroup, { ha: 'Home' });
      assert.equal(fs.readdirSync(path.dirname(pBadTypes)).some((f) => f.includes('.corrupt-')), false);
    });
  });

  it('buildView und die Schreibfunktionen vertragen Zustände ohne settings/collapsed', () => {
    const raw = { seeded: true, groups: ['Home'], hostGroup: { a: 'Home' }, defaultPath: {} };
    const v = buildView([{ alias: 'a' }], raw, []);
    assert.deepEqual(v.settings, DEFAULT_SETTINGS);
    assert.equal(v.groups[0].collapsed, false);
    assert.equal(setSettings(raw, { view: 'list' }).settings.view, 'list');
    assert.deepEqual(setGroupCollapsed(raw, 'Home', true).collapsed, ['Home']);
  });

  it('pruneState entfernt verwaiste Gruppennamen aus collapsed', () => {
    const s = pruneState({ ...base, collapsed: ['Home', '', 'Weg'] }, []);
    assert.deepEqual(s.collapsed.sort(), ['', 'Home']);
  });

  it('setGroupCollapsed, Umbenennen und Löschen halten collapsed stimmig', () => {
    let s = setGroupCollapsed(base, 'Home', true);
    s = setGroupCollapsed(s, 'Home', true);
    assert.deepEqual(s.collapsed, ['Home']);
    s = setGroupCollapsed(s, '', true);
    assert.deepEqual(renameGroup(s, 'Home', 'Haus').collapsed.sort(), ['', 'Haus']);
    assert.deepEqual(deleteGroup(s, 'Home').collapsed, ['']);
    assert.deepEqual(setGroupCollapsed(s, 'Home', false).collapsed, ['']);
    assert.throws(() => setGroupCollapsed(s, 'Gibtsnicht', true), { code: 'UNKNOWN_GROUP' });
    assert.throws(() => setGroupCollapsed(s, 5, true), { code: 'INVALID' });
    assert.throws(() => setGroupCollapsed(s, 'Home', 'ja'), { code: 'INVALID' });
  });

  it('buildView liefert settings, collapsed je Gruppe und group je Host', () => {
    const v = buildView([{ alias: 'a' }, { alias: 'b' }], { ...base, hostGroup: { a: 'Home' }, collapsed: ['Home'] }, []);
    assert.deepEqual(v.settings, base.settings);
    assert.equal(v.groups.find((g) => g.name === 'Home').collapsed, true);
    assert.equal(v.groups.find((g) => g.name === '').collapsed, false);
    assert.equal(v.groups.find((g) => g.name === 'Home').hosts[0].group, 'Home');
    assert.equal(v.groups.find((g) => g.name === '').hosts[0].group, '');
  });
});
