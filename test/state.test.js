import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { normalizeRemotePath } from '../server/paths.js';
import {
  loadState,
  saveState,
  seedFromHints,
  pruneState,
  createGroup,
  renameGroup,
  deleteGroup,
  setHostGroup,
  setFavorite,
  normalizeFavorites,
  migrateStateFile,
  buildView,
  DEFAULT_SETTINGS,
  setSettings,
  normalizeSettings,
  setGroupCollapsed,
  normalizeOrder,
  applyLayout,
  normalizeSmbServers,
  addSmbServer,
  updateSmbServer,
  removeSmbServer,
  SMB_DEFAULT_GROUP,
  smbKey,
  normalizePinned,
  normalizeEntry,
  entryKey,
  setPinned,
  setPersistent,
  setPinnedOrder,
  recordRecent,
  removeRecent,
  clearRecent,
  migrateSmbGroups,
  passwordKey,
  setPasswordFlag,
  hasPasswordFlag,
  STATE_FIELDS,
  normalizeState,
  emptyState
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
    assert.equal(normalizeRemotePath('/a\\b'), null);
  });
});

describe('loadState & saveState', () => {
  it('führt Laden/Speichern-Rundlauf aus und legt korruptes JSON beiseite', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const statePath = path.join(home, '.config/ssh-mounter/state.json');
      const empty = loadState(statePath);
      assert.deepEqual(empty, { seeded: false, groups: [], hostGroup: {}, favorites: {}, pinned: [], persistent: [], recent: [], settings: DEFAULT_SETTINGS, collapsed: [], order: {}, smb: [], smbGrouped: false, passwords: [] });

      const sample = {
        seeded: true,
        groups: ['Home', 'Docker'],
        hostGroup: { wrt: 'Home', docker1: 'Docker' },
        favorites: { docker1: ['/docker-data'] },
        pinned: [],
        persistent: [{ kind: 'ssh', alias: 'docker1' }],
        recent: [],
        settings: { view: 'list', buttons: 'icon', theme: 'dark', codeOpen: 'new', recentLimit: 10 },
        collapsed: ['Home'],
        order: { Home: ['wrt'], '': ['x'] },
        smb: [{ host: 'nas', user: 'max', domain: '' }],
        smbGrouped: false,
        passwords: []
      };
      saveState(statePath, sample);
      assert.deepEqual(loadState(statePath), sample);

      fs.writeFileSync(statePath, '{kaputt', 'utf8');
      const recovered = loadState(statePath, () => new Date('2026-11-14T12:00:00.000Z'));
      assert.deepEqual(recovered, { seeded: false, groups: [], hostGroup: {}, favorites: {}, pinned: [], persistent: [], recent: [], settings: DEFAULT_SETTINGS, collapsed: [], order: {}, smb: [], smbGrouped: false, passwords: [] });
      const files = fs.readdirSync(path.dirname(statePath));
      assert.ok(files.some((f) => f.startsWith('state.json.corrupt-')));
    } finally {
      cleanup();
    }
  });
});

describe('seedFromHints & pruneState', () => {
  it('belegt nur beim ersten Mal vor und bereinigt verschwundene Hosts', () => {
    const s0 = { seeded: false, groups: [], hostGroup: {}, favorites: {} };
    const s1 = seedFromHints(s0, { wrt: 'Home', docker1: 'Docker', gone: 'Old' }, ['wrt', 'docker1']);
    assert.equal(s1.seeded, true);
    assert.deepEqual(s1.groups, ['Home', 'Docker']);
    assert.deepEqual(s1.hostGroup, { wrt: 'Home', docker1: 'Docker' });
    assert.equal(s0.seeded, false);

    const s2 = seedFromHints(s1, { extra: 'Neu' }, ['wrt', 'docker1', 'extra']);
    assert.deepEqual(s2.groups, ['Home', 'Docker']);

    const withFav = setFavorite(s1, 'docker1', '/docker-data', true);
    const pruned = pruneState(setFavorite(withFav, 'gone', '/x', true), ['DOCKER1']);
    assert.deepEqual(pruned.hostGroup, { docker1: 'Docker' });
    assert.deepEqual(pruned.favorites, { docker1: ['/docker-data'] });
    assert.equal('defaultPath' in pruned, false);
  });
});

describe('Gruppenoperationen', () => {
  it('erstellt, benennt um, verschiebt und löscht Gruppen mit Validierung', () => {
    let s = { seeded: true, groups: [], hostGroup: {}, favorites: {} };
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

    s = deleteGroup(s, 'Netz');
    assert.deepEqual(s.groups, ['Docker']);
    assert.equal(s.hostGroup.wrt, undefined);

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
      favorites: { HA: ['/config', '/etc'] }
    };
    const mounted = [{ alias: 'ha', mountpoint: '/mnt/ha' }];
    const view = buildView(hosts, state, mounted);

    assert.deepEqual(view.groups.map((g) => g.name), ['Leer', 'Home', '']);
    assert.deepEqual(view.groups[0].hosts, []);
    assert.equal(view.groups[1].hosts[0].alias, 'HA');
    assert.equal(view.groups[1].hosts[0].mounted, true);
    assert.equal(view.groups[1].hosts[0].mountpoint, '/mnt/ha');
    assert.deepEqual(view.groups[1].hosts[0].favorites, ['/config', '/etc']);
    assert.equal('defaultPath' in view.groups[1].hosts[0], false);
    assert.deepEqual(view.groups[2].hosts[0].favorites, []);
    assert.deepEqual(view.groups[2].hosts.map((h) => h.alias), ['alpha', 'zeta']);
  });

  it('benennt die Art: SSH-Hosts »ssh«, SMB-Server behalten »smb-server«', () => {
    const smbHosts = [{ kind: 'smb-server', alias: 'smb:nas', host: 'nas', mounted: false, mountedCount: 0 }];
    const view = buildView([{ alias: 'web', sourceFile: 'c' }], { seeded: true, groups: [], hostGroup: {}, favorites: {} }, [], smbHosts);
    const kinds = Object.fromEntries(view.groups.flatMap((g) => g.hosts).map((h) => [h.alias, h.kind]));
    assert.deepEqual(kinds, { web: 'ssh', 'smb:nas': 'smb-server' });
  });
});

describe('Einstellungen und Zuklappen', () => {
  const base = {
    seeded: true,
    groups: ['Home', 'Docker'],
    hostGroup: {},
    favorites: {},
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
      assert.deepEqual(s.settings, { view: 'list', buttons: 'both', theme: 'system', codeOpen: 'replace', recentLimit: 10 });
      assert.deepEqual(s.collapsed, ['Home']);
      assert.deepEqual(s.hostGroup, { ha: 'Home' });
    });
    withState({ seeded: true, groups: ['Home'], hostGroup: {}, defaultPath: {} }, (p01) => {
      assert.deepEqual(loadState(p01).settings, DEFAULT_SETTINGS);
      assert.deepEqual(loadState(p01).collapsed, []);
    });
  });

  it('seedFromHints und pruneState behalten settings und collapsed', () => {
    const s0 = { seeded: false, groups: [], hostGroup: {}, favorites: { a: ['/x'] },
      settings: { view: 'list', buttons: 'icon', theme: 'dark', codeOpen: 'add', recentLimit: 10 }, collapsed: [''] };
    const s1 = pruneState(seedFromHints(s0, { a: 'G' }, ['a']), ['a']);
    assert.deepEqual(s1.settings, s0.settings);
    assert.deepEqual(s1.collapsed, ['']);
    assert.deepEqual(s1.favorites, { a: ['/x'] });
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
    const raw = { seeded: true, groups: ['Home'], hostGroup: { a: 'Home' } };
    const v = buildView([{ alias: 'a' }], raw, []);
    assert.deepEqual(v.settings, DEFAULT_SETTINGS);
    assert.equal(v.groups[0].collapsed, false);
    assert.deepEqual(v.groups[0].hosts[0].favorites, []);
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

describe('Favoriten', () => {
  const base = { seeded: true, groups: ['Home'], hostGroup: {}, favorites: {}, settings: { ...DEFAULT_SETTINGS }, collapsed: [] };

  function withDir(fn) {
    const { home, cleanup } = makeTempHome();
    try {
      const p = path.join(home, '.config/ssh-mounter/state.json');
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fn(p);
    } finally {
      cleanup();
    }
  }

  it('übernimmt defaultPath als Favorit beim Laden', () => {
    withDir((p) => {
      fs.writeFileSync(p, JSON.stringify({
        seeded: true, groups: [], hostGroup: {},
        defaultPath: { Web1: '/srv/', ha: 'relativ', db: '' },
        favorites: { web1: ['/srv', '/etc'] }
      }), 'utf8');
      const s = loadState(p);
      assert.equal('defaultPath' in s, false);
      const keys = Object.keys(s.favorites);
      assert.equal(keys.length, 1);
      assert.equal(keys[0].toLowerCase(), 'web1');
      assert.deepEqual(s.favorites[keys[0]], ['/etc', '/srv']);
    });
  });

  it('geerbte Objektschlüssel als Alias: setFavorite funktioniert', () => {
    for (const alias of ['constructor', 'toString', 'hasOwnProperty']) {
      const s = setFavorite(base, alias, '/x', true);
      assert.ok(Object.hasOwn(s.favorites, alias));
      assert.deepEqual(s.favorites[alias], ['/x']);
      assert.deepEqual(setFavorite(s, alias, '/y', true).favorites[alias], ['/x', '/y']);
    }
  });

  it('Alt-defaultPath mit geerbtem Schlüssel bleibt eine gültige Datei', () => {
    withDir((p) => {
      fs.writeFileSync(p, JSON.stringify({
        seeded: true, groups: [], hostGroup: {}, defaultPath: { toString: '/x', constructor: '/y' }
      }), 'utf8');
      const s = loadState(p);
      assert.deepEqual(s.favorites.toString, ['/x']);
      assert.deepEqual(s.favorites.constructor, ['/y']);
      assert.deepEqual(fs.readdirSync(path.dirname(p)).filter((f) => f.includes('corrupt')), []);
    });
  });

  it('normalizeFavorites verwirft Ungültiges, Doppelte und leere Aliase', () => {
    assert.deepEqual(normalizeFavorites({ a: [1, '', '/a/../b', '/ok', '/ok'], b: ['rel'], c: 'x' }), { a: ['/ok'] });
    for (const bad of [null, undefined, [], 5, 'x']) {
      assert.deepEqual(normalizeFavorites(bad), {});
    }
  });

  it('setFavorite fügt idempotent hinzu und entfernt', () => {
    let s = setFavorite(base, 'Web1', '/srv/', true);
    s = setFavorite(s, 'web1', '/srv', true);
    s = setFavorite(s, 'WEB1', '/etc', true);
    assert.deepEqual(s.favorites, { Web1: ['/etc', '/srv'] });
    s = setFavorite(s, 'web1', '/etc', false);
    assert.deepEqual(s.favorites, { Web1: ['/srv'] });
    s = setFavorite(s, 'web1', '/srv', false);
    assert.deepEqual(s.favorites, {});
    assert.deepEqual(base.favorites, {});
    for (const bad of ['', 'rel', '/a/../b', 5]) {
      assert.throws(() => setFavorite(base, 'a', bad, true), { code: 'INVALID' });
    }
    assert.throws(() => setFavorite(base, 'a', '/x', 'ja'), { code: 'INVALID' });
    assert.throws(() => setFavorite(base, 5, '/x', true), { code: 'INVALID' });
  });

  it('renameGroup und setSettings verlieren Favoriten nicht; codeOpen wird geprüft', () => {
    const s = setFavorite(base, 'a', '/x', true);
    assert.deepEqual(renameGroup(s, 'Home', 'Haus').favorites, { a: ['/x'] });
    const t = setSettings(s, { codeOpen: 'add' });
    assert.equal(t.settings.codeOpen, 'add');
    assert.deepEqual(t.favorites, { a: ['/x'] });
    assert.throws(() => setSettings(s, { codeOpen: 'x' }), { code: 'INVALID' });
  });

  it('setFavorite lehnt Backslash ab und die Migration verwirft solche defaultPath', () => {
    const s = { seeded: true, groups: [], hostGroup: {}, favorites: {} };
    assert.throws(() => setFavorite(s, 'web1', '/a\\b', true), { code: 'INVALID' });
    withDir((p) => {
      fs.writeFileSync(p, JSON.stringify({ seeded: true, groups: [], hostGroup: {}, defaultPath: { web1: '/a\\b' } }), 'utf8');
      assert.equal(migrateStateFile(p), true);
      assert.deepEqual(JSON.parse(fs.readFileSync(p, 'utf8')).favorites, {});
    });
  });

  it('migrateStateFile schreibt alte Dateien einmalig um', () => {
    withDir((p) => {
      const old = { seeded: true, groups: ['Home'], hostGroup: { web1: 'Home' }, defaultPath: { web1: '/srv' } };
      fs.writeFileSync(p, JSON.stringify(old), 'utf8');
      assert.equal(migrateStateFile(p), true);
      const disk = JSON.parse(fs.readFileSync(p, 'utf8'));
      assert.deepEqual(disk.favorites, { web1: ['/srv'] });
      assert.equal(disk.settings.codeOpen, 'replace');
      assert.equal('defaultPath' in disk, false);
      assert.deepEqual(disk.groups, ['Home']);
      assert.deepEqual(disk.hostGroup, { web1: 'Home' });
      const bytes = fs.readFileSync(p);
      assert.equal(migrateStateFile(p), false);
      assert.ok(fs.readFileSync(p).equals(bytes));
    });
  });

  it('migrateStateFile ignoriert fehlende und kaputte Dateien', () => {
    withDir((p) => {
      assert.equal(migrateStateFile(p), false);
      assert.equal(fs.existsSync(p), false);
      fs.writeFileSync(p, '{kaputt', 'utf8');
      assert.equal(migrateStateFile(p), false);
      assert.equal(fs.readFileSync(p, 'utf8'), '{kaputt');
      fs.writeFileSync(p, '[1]', 'utf8');
      assert.equal(migrateStateFile(p), false);
      assert.equal(fs.readFileSync(p, 'utf8'), '[1]');
    });
  });
});

describe('Reihenfolge (order)', () => {
  const base = {
    seeded: true,
    groups: ['Home', 'Docker'],
    hostGroup: { ha: 'Home', Web1: 'Home', docker1: 'Docker' },
    favorites: {},
    settings: { ...DEFAULT_SETTINGS },
    collapsed: [],
    order: {}
  };
  const known = ['ha', 'Web1', 'docker1'];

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

  it('normalizeOrder verwirft Ungültiges, Doppelte und __proto__', () => {
    assert.deepEqual(normalizeOrder({ G: [1, '', 'a', 'A'] }), { G: ['a'] });
    assert.deepEqual(normalizeOrder({ G: 'x', H: [], I: [1] }), {});
    assert.deepEqual(normalizeOrder(JSON.parse('{"__proto__":["a"],"G":["b"]}')), { G: ['b'] });
    assert.deepEqual(normalizeOrder({ constructor: ['a'] }), { constructor: ['a'] });
    for (const bad of [null, undefined, [], 5, 'x']) {
      assert.deepEqual(normalizeOrder(bad), {});
    }
  });

  it('loadState lädt alte und kaputte order ohne .corrupt-Datei', () => {
    withState({ seeded: true, groups: ['Home'], hostGroup: {} }, (p) => {
      assert.deepEqual(loadState(p).order, {});
    });
    withState({ seeded: true, groups: ['Home'], hostGroup: {}, order: { Home: 'x' } }, (p) => {
      assert.deepEqual(loadState(p).order, {});
      assert.equal(fs.readdirSync(path.dirname(p)).some((f) => f.includes('.corrupt-')), false);
    });
    withState({ seeded: true, groups: ['Home'], hostGroup: {}, order: [1] }, (p) => {
      assert.deepEqual(loadState(p).order, {});
    });
  });

  it('buildView ordnet nach order (Schreibweise egal) und hängt Unbekannte alphabetisch an', () => {
    const hosts = [{ alias: 'ha' }, { alias: 'Web1' }, { alias: 'abc' }, { alias: 'zzz' }, { alias: 'solo' }];
    const state = {
      ...base,
      hostGroup: { ha: 'Home', web1: 'Home', abc: 'Home', zzz: 'Home' },
      order: { Home: ['ZZZ', 'web1', 'weg'], '': ['solo'] }
    };
    const view = buildView(hosts, state, []);
    assert.deepEqual(view.groups.find((g) => g.name === 'Home').hosts.map((h) => h.alias), ['zzz', 'Web1', 'abc', 'ha']);
    assert.deepEqual(view.groups.find((g) => g.name === '').hosts.map((h) => h.alias), ['solo']);
  });

  it('buildView sortiert SMB-Server ohne order nach Hostnamen, gespeicherte order gilt weiter', () => {
    const hosts = [{ alias: 'router' }, { alias: 'docker1' }, { alias: 'web' }];
    const smbHosts = [{ kind: 'smb-server', alias: 'smb:nas', host: 'nas' }];
    const state = { ...base, groups: [], hostGroup: {}, order: {} };
    const names = (st) => buildView(hosts, st, [], smbHosts).groups.find((g) => g.name === '').hosts.map((h) => h.alias);
    assert.deepEqual(names(state), ['docker1', 'smb:nas', 'router', 'web']);
    assert.deepEqual(names({ ...state, order: { '': ['web', 'smb:nas', 'docker1'] } }), ['web', 'smb:nas', 'docker1', 'router']);
  });

  it('buildView vertraegt Gruppennamen constructor und toString', () => {
    const state = { ...base, groups: ['constructor', 'toString'], hostGroup: { b: 'constructor', a: 'constructor' }, order: { constructor: ['b'] } };
    const view = buildView([{ alias: 'a' }, { alias: 'b' }], state, []);
    assert.deepEqual(view.groups[0].hosts.map((h) => h.alias), ['b', 'a']);
    assert.deepEqual(view.groups[1].hosts, []);
  });

  it('pruneState bereinigt order', () => {
    const s = pruneState({ ...base, order: { Home: ['HA', 'gone', 'web1'], Weg: ['ha'], '': ['docker1', 'x'] } }, ['ha', 'Web1', 'docker1']);
    assert.deepEqual(s.order, { Home: ['HA', 'web1'], '': ['docker1'] });
  });

  it('renameGroup und deleteGroup pflegen order', () => {
    const s = { ...base, order: { Home: ['ha'], Docker: ['docker1'], '': ['x'] } };
    assert.deepEqual(renameGroup(s, 'Home', 'Haus').order, { Haus: ['ha'], Docker: ['docker1'], '': ['x'] });
    assert.deepEqual(renameGroup(s, 'Home', 'Home').order, s.order);
    assert.deepEqual(deleteGroup(s, 'Home').order, { Docker: ['docker1'], '': ['x'] });
    const c = { ...base, groups: ['constructor'], order: { constructor: ['a'] } };
    assert.deepEqual(renameGroup(c, 'constructor', 'toString').order, { toString: ['a'] });
  });

  it('setSettings und setGroupCollapsed bewahren die Reihenfolge über Speichern und Laden', () => {
    const laid = applyLayout(base, [{ name: 'Docker', hosts: ['docker1'] }, { name: 'Home', hosts: ['Web1', 'ha'] }], known);
    const s = setGroupCollapsed(setSettings(laid, { theme: 'dark' }), 'Home', true);
    assert.deepEqual(s.order, { Docker: ['docker1'], Home: ['Web1', 'ha'] });
    withState(s, (p) => {
      const loaded = loadState(p);
      assert.deepEqual(loaded.order, { Docker: ['docker1'], Home: ['Web1', 'ha'] });
      assert.deepEqual(loaded.groups, ['Docker', 'Home']);
    });
    assert.deepEqual(setFavorite(laid, 'ha', '/x', true).order, laid.order);
    assert.deepEqual(setHostGroup(laid, 'ha', 'Docker').order, laid.order);
    assert.deepEqual(createGroup(laid, 'Neu').order, laid.order);
  });

  it('lehnt den Gruppennamen __proto__ ab und verwirft ihn beim Laden', () => {
    const s = { ...base, order: { Home: ['ha'] } };
    assert.throws(() => createGroup(s, '__proto__'), { code: 'INVALID' });
    assert.throws(() => renameGroup(s, 'Home', '__proto__'), { code: 'INVALID' });
    assert.deepEqual(s.order, { Home: ['ha'] });
    assert.deepEqual(s.groups, ['Home', 'Docker']);
    withState(JSON.parse('{"seeded":true,"groups":["Home","__proto__","Docker"],"hostGroup":{}}'), (p) => {
      assert.deepEqual(loadState(p).groups, ['Home', 'Docker']);
    });
  });

  it('behält lange Gruppennamen aus Altdaten, neue bleiben streng', () => {
    const long = 'Kunden-Server Produktion Rechenzentrum Frankfurt';
    assert.equal(long.length, 48);
    const seeded = seedFromHints({ seeded: false, groups: [], hostGroup: {}, favorites: {} }, { ha: long }, ['ha']);
    withState(seeded, (p) => {
      const loaded = loadState(p);
      assert.deepEqual(loaded.groups, [long]);
      assert.deepEqual(loaded.hostGroup, { ha: long });
      const r = applyLayout(loaded, [{ name: long, hosts: ['ha'] }], ['ha']);
      assert.deepEqual(r.groups, [long]);
      assert.deepEqual(r.hostGroup, { ha: long });
      assert.deepEqual(r.order, { [long]: ['ha'] });
      assert.throws(() => applyLayout(loaded, [{ name: long, hosts: [] }, { name: 'x'.repeat(41), hosts: [] }], ['ha']), { code: 'INVALID' });
    });
  });

  describe('applyLayout', () => {
    it('ordnet Gruppen um und verschiebt Server zwischen Gruppen und nach Ohne Gruppe', () => {
      const r = applyLayout(base, [
        { name: 'Docker', hosts: ['docker1', 'ha'] },
        { name: 'Home', hosts: ['Web1'] },
        { name: '', hosts: [] }
      ], known);
      assert.deepEqual(r.groups, ['Docker', 'Home']);
      assert.deepEqual(r.hostGroup, { Web1: 'Home', docker1: 'Docker', ha: 'Docker' });
      assert.deepEqual(r.order, { Docker: ['docker1', 'ha'], Home: ['Web1'] });
      assert.deepEqual(base.groups, ['Home', 'Docker']);

      const r2 = applyLayout(base, [
        { name: 'Home', hosts: ['ha'] },
        { name: 'Docker', hosts: ['docker1'] },
        { name: '', hosts: ['Web1'] }
      ], known);
      assert.deepEqual(r2.hostGroup, { ha: 'Home', docker1: 'Docker' });
      assert.deepEqual(r2.order, { Home: ['ha'], Docker: ['docker1'], '': ['Web1'] });
    });

    it('lässt fehlende Aliase in ihrer Gruppe hinter den übergebenen stehen', () => {
      const r = applyLayout(base, [{ name: 'Home', hosts: ['ha'] }, { name: 'Docker', hosts: [] }], known);
      assert.deepEqual(r.hostGroup, { ha: 'Home', Web1: 'Home', docker1: 'Docker' });
      assert.deepEqual(r.order, { Home: ['ha', 'Web1'], Docker: ['docker1'] });
    });

    it('behält die bisherige relative Position fehlender Aliase, Unpositionierte alphabetisch dahinter', () => {
      const s = {
        ...base,
        groups: ['Home'],
        hostGroup: { a: 'Home', b: 'Home', c: 'Home', d: 'Home', e: 'Home' },
        order: { Home: ['D', 'b', 'a'] }
      };
      const r = applyLayout(s, [{ name: 'Home', hosts: ['c'] }], ['a', 'b', 'c', 'd', 'e']);
      assert.deepEqual(r.order, { Home: ['c', 'd', 'b', 'a', 'e'] });
    });

    it('sortiert fehlende SMB-Aliase nach Namen ohne Präfix smb:', () => {
      const s = { ...base, groups: [], hostGroup: {}, order: {} };
      const r = applyLayout(s, [{ name: '', hosts: [] }], ['web', 'smb:nas', 'docker1', 'router']);
      assert.deepEqual(r.order, { '': ['docker1', 'smb:nas', 'router', 'web'] });
    });

    it('ignoriert unbekannte Aliase und nutzt die Schreibweise aus knownAliases', () => {
      const r = applyLayout(base, [
        { name: 'Home', hosts: ['web1', 'fremd', 'ha'] },
        { name: 'Docker', hosts: ['docker1'] }
      ], known);
      assert.deepEqual(r.order, { Home: ['Web1', 'ha'], Docker: ['docker1'] });
      assert.equal(Object.hasOwn(r.hostGroup, 'fremd'), false);
      assert.equal(r.hostGroup.Web1, 'Home');
      assert.equal(Object.hasOwn(r.hostGroup, 'web1'), false);
    });

    it('wirft INVALID bei formal ungültigen Anfragen', () => {
      const ok = [{ name: 'Home', hosts: [] }, { name: 'Docker', hosts: [] }];
      const bad = [
        'x', null, {}, 5,
        [...ok, { name: 'Home', hosts: [] }],
        [null, ...ok],
        [5, ...ok],
        [[], ...ok],
        [{ name: 'Home' }, ok[1]],
        [{ name: 5, hosts: [] }, ok[1]],
        [{ name: 'Home', hosts: 'ha' }, ok[1]],
        [{ name: 'Home', hosts: [5] }, ok[1]],
        [{ name: 'Home', hosts: [''] }, ok[1]],
        [{ name: 'Home', hosts: ['__proto__'] }, ok[1]],
        [{ name: 'Home', hosts: ['ha', 'HA'] }, ok[1]],
        [{ name: 'Home', hosts: ['ha'] }, { name: 'Docker', hosts: ['Ha'] }],
        [{ name: 'x'.repeat(41), hosts: [] }, ok[1]],
        [{ name: 'a\nb', hosts: [] }, ok[1]],
        [...ok, { name: '__proto__', hosts: [] }],
        [...ok, { name: '', hosts: [] }, { name: '', hosts: [] }]
      ];
      for (const layout of bad) {
        assert.throws(() => applyLayout(base, layout, known), { code: 'INVALID' }, JSON.stringify(layout));
      }
    });

    it('wirft LAYOUT_STALE bei fehlenden oder unbekannten Gruppen, INVALID hat Vorrang', () => {
      assert.throws(() => applyLayout(base, [{ name: 'Home', hosts: [] }], known), { code: 'LAYOUT_STALE' });
      assert.throws(() => applyLayout(base, [{ name: 'Home', hosts: [] }, { name: 'Docker', hosts: [] }, { name: 'Neu', hosts: [] }], known), { code: 'LAYOUT_STALE' });
      assert.throws(() => applyLayout(base, [{ name: 'Home', hosts: [] }, { name: 'Weg', hosts: [] }], known), { code: 'LAYOUT_STALE' });
      assert.throws(() => applyLayout(base, [{ name: 'Home', hosts: [] }, { name: 'Home', hosts: [] }], known), { code: 'INVALID' });
    });

    it('verträgt Gruppennamen constructor und toString', () => {
      const s = { ...base, groups: ['constructor', 'toString'], hostGroup: { a: 'constructor' }, order: {} };
      const r = applyLayout(s, [{ name: 'toString', hosts: ['b'] }, { name: 'constructor', hosts: ['a'] }], ['a', 'b']);
      assert.deepEqual(r.groups, ['toString', 'constructor']);
      assert.deepEqual(r.hostGroup, { b: 'toString', a: 'constructor' });
      assert.deepEqual(r.order, { toString: ['b'], constructor: ['a'] });
      const view = buildView([{ alias: 'a' }, { alias: 'b' }], r, []);
      assert.deepEqual(view.groups.map((g) => g.hosts.map((h) => h.alias)), [['b'], ['a']]);
    });
  });
});

describe('smb', () => {
  const NAS = { host: 'nas', user: '', domain: '' };
  const base = (extra = {}) => ({ seeded: false, groups: [], hostGroup: {}, favorites: {}, settings: { ...DEFAULT_SETTINGS }, collapsed: [], order: {}, smb: [], smbGrouped: false, ...extra });
  const codeOf = (fn) => {
    try {
      fn();
    } catch (err) {
      return err.code;
    }
    return undefined;
  };

  it('loadState liefert [] ohne smb-Schlüssel und filtert ungültige Einträge', () => {
    const { home } = makeTempHome();
    const p = path.join(home, 'state.json');
    fs.writeFileSync(p, JSON.stringify({ groups: [] }));
    assert.deepEqual(loadState(p).smb, []);
    fs.writeFileSync(p, JSON.stringify({ smb: [{ host: 'nashome.local', user: 'max' }, { host: 'NASHOME.local' }, { host: 'bad host' }, 5] }));
    assert.deepEqual(loadState(p).smb, [{ host: 'nashome.local', user: 'max', domain: '' }]);
  });

  it('normalizeSmbServers ist robust gegen Nicht-Arrays und ungültige Felder', () => {
    assert.deepEqual(normalizeSmbServers(undefined), []);
    assert.deepEqual(normalizeSmbServers({ host: 'a' }), []);
    assert.deepEqual(normalizeSmbServers([{ host: 'a', user: 'x;y', domain: 5 }]), [{ host: 'a', user: '', domain: '' }]);
  });

  it('Rundreise erhält smb und speichert kein Passwort', () => {
    const { home } = makeTempHome();
    const p = path.join(home, 'state.json');
    const state = addSmbServer(base(), { host: 'nas', user: 'max', domain: 'WG' });
    saveState(p, state);
    assert.deepEqual(loadState(p).smb, [{ host: 'nas', user: 'max', domain: 'WG' }]);
    assert.ok(!/"password"\s*:/.test(fs.readFileSync(p, 'utf8')));
  });

  it('addSmbServer fügt hinzu, erkennt Duplikate und ungültige Werte', () => {
    const s = addSmbServer(base(), { host: 'nas', user: 'max', domain: '' });
    assert.deepEqual(s.smb, [{ host: 'nas', user: 'max', domain: '' }]);
    assert.equal(codeOf(() => addSmbServer(s, { host: 'NAS', user: '', domain: '' })), 'DUPLICATE');
    assert.equal(codeOf(() => addSmbServer(s, { host: 'a b', user: '', domain: '' })), 'INVALID');
    assert.equal(codeOf(() => addSmbServer(s, { host: 'x', user: 'a;b', domain: '' })), 'INVALID');
  });

  it('updateSmbServer ändert nur die genannte Zeile', () => {
    const s = base({ smb: [NAS, { host: 'zwei', user: 'u', domain: 'd' }] });
    const r = updateSmbServer(s, 'NAS', { user: 'neu', domain: 'WG' });
    assert.deepEqual(r.smb, [{ host: 'nas', user: 'neu', domain: 'WG' }, { host: 'zwei', user: 'u', domain: 'd' }]);
    assert.equal(codeOf(() => updateSmbServer(s, 'unbekannt', { user: '', domain: '' })), 'UNKNOWN_SERVER');
    assert.equal(codeOf(() => updateSmbServer(s, 'nas', { user: 'a/b', domain: '' })), 'INVALID');
  });

  it('removeSmbServer entfernt und meldet unbekannte Server', () => {
    const s = base({ smb: [NAS, { host: 'zwei', user: '', domain: '' }] });
    assert.deepEqual(removeSmbServer(s, 'NAS').smb, [{ host: 'zwei', user: '', domain: '' }]);
    assert.equal(codeOf(() => removeSmbServer(s, 'x')), 'UNKNOWN_SERVER');
  });

  it('alle bestehenden Mutationen erhalten smb', () => {
    const s = base({ groups: ['A'], hostGroup: { h: 'A' }, smb: [NAS] });
    const results = {
      createGroup: createGroup(s, 'B'),
      renameGroup: renameGroup(s, 'A', 'C'),
      deleteGroup: deleteGroup(s, 'A'),
      applyLayout: applyLayout(s, [{ name: 'A', hosts: ['h'] }, { name: '', hosts: [] }], ['h']),
      setHostGroup: setHostGroup(s, 'h', ''),
      setFavorite: setFavorite(s, 'h', '/x', true),
      setSettings: setSettings(s, { theme: 'dark' }),
      setGroupCollapsed: setGroupCollapsed(s, 'A', true),
      pruneState: pruneState(s, ['h']),
      seedFromHints: seedFromHints(s, { h: 'G' }, ['h'])
    };
    for (const [name, result] of Object.entries(results)) {
      assert.deepEqual(result.smb, [NAS], name);
    }
  });
});

describe('smb als Server', () => {
  const NAS = { host: 'nas.local', user: '', domain: '' };
  const base = (extra = {}) => ({ seeded: false, groups: [], hostGroup: {}, favorites: {}, settings: { ...DEFAULT_SETTINGS }, collapsed: [], order: {}, smb: [], smbGrouped: false, ...extra });
  const codeOf = (fn) => {
    try {
      fn();
    } catch (err) {
      return err.code;
    }
    return undefined;
  };
  const smbHost = (host) => ({ kind: 'smb-server', alias: smbKey(host), host, hostName: host, mounted: false, mountedCount: 0 });

  it('smbKey und SMB_DEFAULT_GROUP', () => {
    assert.equal(smbKey('NAS.local'), 'smb:nas.local');
    assert.equal(SMB_DEFAULT_GROUP, 'Samba');
  });

  it('normalizeSmbServers entfernt das Feld favorites', () => {
    const out = normalizeSmbServers([{ host: 'nas', favorites: ['Filme'] }]);
    assert.deepEqual(out, [{ host: 'nas', user: '', domain: '' }]);
  });

  it('loadState übernimmt smbGrouped nur bei true', () => {
    const { home } = makeTempHome();
    const p = path.join(home, 'state.json');
    fs.writeFileSync(p, JSON.stringify({ smbGrouped: 'ja' }));
    assert.equal(loadState(p).smbGrouped, false);
    fs.writeFileSync(p, JSON.stringify({ smbGrouped: true }));
    assert.equal(loadState(p).smbGrouped, true);
  });

  it('addSmbServer ordnet der Gruppe Samba zu', () => {
    const s = addSmbServer(base(), { host: 'nas.local' });
    assert.deepEqual(s.groups, ['Samba']);
    assert.equal(s.hostGroup['smb:nas.local'], 'Samba');
    const t = addSmbServer(s, { host: 'zwei.local' });
    assert.deepEqual(t.groups, ['Samba']);
    const u = addSmbServer(base({ groups: ['Samba', 'X'] }), { host: 'a' });
    assert.deepEqual(u.groups, ['Samba', 'X']);
    const v = addSmbServer(base({ groups: ['X'], hostGroup: { 'smb:a': 'X' } }), { host: 'a' });
    assert.equal(v.hostGroup['smb:a'], 'X');
    assert.deepEqual(v.groups, ['X']);
  });

  it('removeSmbServer entfernt hostGroup- und order-Schlüssel; entfernt Einträge des Servers aus pinned und recent', () => {
    const s = base({
      groups: ['Samba'],
      hostGroup: { 'smb:nas.local': 'Samba', 'smb:zwei': 'Samba' },
      order: { Samba: ['smb:nas.local', 'smb:zwei'], '': ['SMB:NAS.local'] },
      smb: [NAS, { host: 'zwei', user: '', domain: '' }],
      pinned: [{ kind: 'smb', host: 'NAS.local', share: 'Filme' }, { kind: 'smb', host: 'zwei', share: 'a' }, { kind: 'ssh', alias: 'h' }],
      recent: [{ kind: 'smb', host: 'nas.local', share: 'x', at: '2026-01-01T00:00:00Z' }, { kind: 'ssh', alias: 'h', at: '2026-01-01T00:00:00Z' }]
    });
    const r = removeSmbServer(s, 'NAS.local');
    assert.deepEqual(r.hostGroup, { 'smb:zwei': 'Samba' });
    assert.deepEqual(r.order, { Samba: ['smb:zwei'] });
    assert.deepEqual(r.pinned, [{ kind: 'smb', host: 'zwei', share: 'a' }, { kind: 'ssh', alias: 'h' }]);
    assert.deepEqual(r.recent.map((e) => e.kind), ['ssh']);
  });

  it('Einstellung mountedView gibt es nicht mehr: gespeicherter Wert fällt weg, Setzen wird abgelehnt', () => {
    const s = base({});
    assert.equal(codeOf(() => setSettings(s, { mountedView: 'single' })), 'INVALID');
    assert.equal(Object.hasOwn(normalizeSettings({ mountedView: 'single', view: 'list' }), 'mountedView'), false);
    assert.equal(normalizeSettings({ mountedView: 'single', view: 'list' }).view, 'list');
  });

  it('migrateSmbGroups', () => {
    const two = base({ smb: [NAS, { host: 'zwei', user: '', domain: '' }] });
    const m = migrateSmbGroups(two);
    assert.equal(m.smbGrouped, true);
    assert.deepEqual(m.groups, ['Samba']);
    assert.deepEqual(m.hostGroup, { 'smb:nas.local': 'Samba', 'smb:zwei': 'Samba' });
    assert.equal(migrateSmbGroups(m), m);
    const keep = migrateSmbGroups(base({ groups: ['Docker'], hostGroup: { 'smb:nas.local': 'Docker' }, smb: [NAS] }));
    assert.equal(keep.hostGroup['smb:nas.local'], 'Docker');
    const loose = base({ smb: [NAS], smbGrouped: true });
    assert.equal(migrateSmbGroups(loose), loose);
    assert.deepEqual(loose.hostGroup, {});
  });

  it('pruneState behält smb-Schlüssel existierender Server', () => {
    const s = base({
      groups: ['Samba'],
      hostGroup: { 'smb:nas.local': 'Samba', 'smb:weg.local': 'Samba' },
      order: { Samba: ['smb:nas.local', 'smb:weg.local'] },
      smb: [NAS]
    });
    const r = pruneState(s, ['docker1']);
    assert.deepEqual(r.hostGroup, { 'smb:nas.local': 'Samba' });
    assert.deepEqual(r.order, { Samba: ['smb:nas.local'] });
  });

  it('buildView sortiert SMB-Hosts ein und blendet leere Samba aus', () => {
    const s = base({
      groups: ['Samba', 'Docker'],
      hostGroup: { 'smb:b': 'Samba', 'smb:a': 'Samba' },
      order: { Samba: ['smb:b', 'smb:a'] }
    });
    const view = buildView([], s, [], [smbHost('a'), smbHost('b'), smbHost('c')]);
    assert.deepEqual(view.groups.map((g) => g.name), ['Samba', 'Docker', '']);
    assert.deepEqual(view.groups[0].hosts.map((h) => h.alias), ['smb:b', 'smb:a']);
    assert.deepEqual(view.groups[2].hosts.map((h) => h.alias), ['smb:c']);
    assert.equal(view.groups[2].hosts[0].group, '');
    const empty = buildView([], base({ groups: ['Samba'] }), [], []);
    assert.deepEqual(empty.groups, []);
  });

  it('applyLayout: leere Samba darf fehlen und bleibt an ihrer Stelle', () => {
    const s = base({ groups: ['A', 'Samba', 'B'], hostGroup: { h: 'A' } });
    const r = applyLayout(s, [{ name: 'B', hosts: [] }, { name: 'A', hosts: ['h'] }, { name: '', hosts: [] }], ['h']);
    assert.deepEqual(r.groups, ['B', 'Samba', 'A']);
    const only = applyLayout(base({ groups: ['Samba'] }), [{ name: '', hosts: ['h'] }], ['h']);
    assert.deepEqual(only.groups, ['Samba']);
  });

  it('applyLayout: gefüllte Samba darf nicht fehlen', () => {
    const s = base({ groups: ['Samba'], hostGroup: { 'smb:nas.local': 'Samba' }, smb: [NAS] });
    assert.equal(codeOf(() => applyLayout(s, [{ name: '', hosts: ['smb:nas.local'] }], ['smb:nas.local'])), 'LAYOUT_STALE');
    const ci = base({ groups: ['Samba'], hostGroup: { 'smb:nas.local': 'Samba' } });
    assert.equal(codeOf(() => applyLayout(ci, [{ name: '', hosts: [] }], ['SMB:NAS.local'])), 'LAYOUT_STALE');
  });

  it('applyLayout: smb-Schlüssel lässt sich in andere Gruppe ziehen', () => {
    const s = base({ groups: ['Samba', 'Docker'], hostGroup: { 'smb:nas.local': 'Samba' }, smb: [NAS] });
    const r = applyLayout(s, [{ name: 'Samba', hosts: [] }, { name: 'Docker', hosts: ['smb:nas.local'] }, { name: '', hosts: [] }], ['smb:nas.local']);
    assert.equal(r.hostGroup['smb:nas.local'], 'Docker');
    assert.deepEqual(r.order.Docker, ['smb:nas.local']);
  });

  it('Mutationen erhalten pinned, recent und smbGrouped', () => {
    const pinned = [{ kind: 'smb', host: 'nas.local', share: 'Filme' }, { kind: 'ssh', alias: 'h' }];
    const recent = [{ kind: 'ssh', alias: 'h', at: '2026-01-01T00:00:00Z' }];
    const s = base({ groups: ['A'], hostGroup: { h: 'A' }, smb: [NAS], pinned, recent, smbGrouped: true });
    const results = {
      createGroup: createGroup(s, 'B'),
      renameGroup: renameGroup(s, 'A', 'C'),
      deleteGroup: deleteGroup(s, 'A'),
      applyLayout: applyLayout(s, [{ name: 'A', hosts: ['h'] }, { name: '', hosts: [] }], ['h']),
      setHostGroup: setHostGroup(s, 'h', ''),
      setFavorite: setFavorite(s, 'h', '/x', true),
      setSettings: setSettings(s, { theme: 'dark' }),
      setGroupCollapsed: setGroupCollapsed(s, 'A', true),
      pruneState: pruneState(s, ['h']),
      seedFromHints: seedFromHints(s, { h: 'G' }, ['h']),
      updateSmbServer: updateSmbServer(s, 'nas.local', { user: 'u' })
    };
    for (const [name, result] of Object.entries(results)) {
      assert.deepEqual(result.pinned, pinned, name);
      assert.deepEqual(result.recent, recent, name);
      assert.equal(result.smbGrouped, true, name);
    }
  });
});

describe('Merkzeichen (passwords)', () => {
  const baseState = (extra = {}) => ({
    seeded: false, groups: [], hostGroup: {}, favorites: {}, settings: { ...DEFAULT_SETTINGS },
    collapsed: [], order: {}, smb: [], smbGrouped: false, passwords: [], ...extra
  });

  it('normalisiert passwords', () => {
    // passwordKey für SMB und SSH
    assert.equal(passwordKey('smb', 'NAS.local'), 'smb:nas.local');
    assert.equal(passwordKey('ssh', 'DocKer1'), 'docker1');

    // setPasswordFlag setzt das Merkzeichen
    const s0 = baseState();
    const s1 = setPasswordFlag(s0, 'smb:nas.local', true);
    assert.deepEqual(s1.passwords, ['smb:nas.local']);
    assert.equal(s0.passwords.length, 0); // unveränderlich

    // hasPasswordFlag liest das Merkzeichen
    assert.equal(hasPasswordFlag(s1, 'smb:nas.local'), true);
    assert.equal(hasPasswordFlag(s1, 'smb:NAS.local'), true); // Groß/Kleinschreibung egal
    assert.equal(hasPasswordFlag(s1, 'smb:other'), false);

    // Doppeltes Setzen ergibt keine Duplikate
    const s2 = setPasswordFlag(s1, 'SMB:NAS.local', true);
    assert.deepEqual(s2.passwords, ['smb:nas.local']);

    // Merkzeichen entfernen
    const s3 = setPasswordFlag(s1, 'smb:nas.local', false);
    assert.deepEqual(s3.passwords, []);

    // Laden ohne passwords-Schlüssel ergibt []
    const s4 = baseState();
    delete s4.passwords;
    assert.equal(hasPasswordFlag(s4, 'smb:nas.local'), false);
  });

  it('pruneState behält nur bekannte Schlüssel', () => {
    const NAS = { host: 'nas', user: '', domain: '' };
    const s = baseState({
      smb: [NAS],
      passwords: ['smb:nas', 'smb:weg', 'docker1', 'gone']
    });
    // 'weg' ist kein gespeicherter SMB-Server; 'gone' kein bekannter Alias
    const r = pruneState(s, ['docker1']);
    assert.deepEqual(r.passwords.sort(), ['docker1', 'smb:nas']);
  });

  it('removeSmbServer entfernt das Merkzeichen', () => {
    const NAS = { host: 'nas', user: '', domain: '' };
    const s = baseState({
      smb: [NAS],
      passwords: ['smb:nas', 'docker1']
    });
    const r = removeSmbServer(s, 'nas');
    assert.deepEqual(r.passwords, ['docker1']);
    assert.deepEqual(r.smb, []);
  });

  it('buildView setzt hasPassword', () => {
    const hosts = [{ alias: 'docker1', sourceFile: 'c' }, { alias: 'web', sourceFile: 'c' }];
    const smbHosts = [{ kind: 'smb-server', alias: 'smb:nas', host: 'nas', mounted: false, mountedCount: 0 }];
    const s = baseState({
      groups: ['Samba'],
      hostGroup: { 'smb:nas': 'Samba' },
      passwords: ['docker1', 'smb:nas']
    });
    const view = buildView(hosts, s, [], smbHosts);
    // SSH-Host docker1 hat Passwort, web nicht
    const ungrouped = view.groups.find((g) => g.name === '');
    const docker1 = ungrouped.hosts.find((h) => h.alias === 'docker1');
    const web = ungrouped.hosts.find((h) => h.alias === 'web');
    assert.equal(docker1.hasPassword, true);
    assert.equal(web.hasPassword, false);
    // SMB-Server nas hat Passwort
    const sambaGroup = view.groups.find((g) => g.name === 'Samba');
    assert.equal(sambaGroup.hosts[0].hasPassword, true);
  });
});

describe('Favoritenliste und Verlauf', () => {
  const base = (extra = {}) => ({ seeded: false, groups: [], hostGroup: {}, favorites: {}, pinned: [], recent: [], settings: { ...DEFAULT_SETTINGS }, collapsed: [], order: {}, smb: [], smbGrouped: false, ...extra });
  const codeOf = (fn) => {
    try {
      fn();
    } catch (err) {
      return err.code;
    }
    return undefined;
  };
  const ssh = (alias) => ({ kind: 'ssh', alias });
  const smb = (host, share) => ({ kind: 'smb', host, share });
  const at = (n) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
  const writeState = (obj) => {
    const { home } = makeTempHome();
    const p = path.join(home, 'state.json');
    fs.writeFileSync(p, JSON.stringify(obj));
    return p;
  };

  it('entryKey und normalizeEntry', () => {
    assert.equal(entryKey(ssh('Web')), 'ssh:web');
    assert.equal(entryKey(smb('NAS', 'Filme')), 'smb:nas/filme');
    assert.equal(normalizeEntry(ssh('a/b')), null);
    assert.equal(normalizeEntry(ssh('__proto__')), null);
    assert.equal(normalizeEntry(ssh('a\nb')), null);
    assert.equal(normalizeEntry(ssh('')), null);
    assert.equal(normalizeEntry(ssh('x'.repeat(256))), null);
    assert.deepEqual(normalizeEntry({ kind: 'ssh', alias: 'a', extra: 1 }), ssh('a'));
  });

  it('normalizePinned verwirft Ungültiges und Doppelte ohne Schreibweise', () => {
    assert.deepEqual(normalizePinned([ssh('a'), ssh('A'), smb('nas', 'a/b'), { kind: 'x' }]), [ssh('a')]);
  });

  it('setPinned setzt ans Ende und entfernt', () => {
    let s = setPinned(base(), ssh('web'), true);
    s = setPinned(s, smb('nas', 'Filme'), true);
    assert.deepEqual(s.pinned, [ssh('web'), smb('nas', 'Filme')]);
    assert.equal(setPinned(s, smb('NAS', 'filme'), true).pinned.length, 2);
    assert.deepEqual(setPinned(s, smb('NAS', 'FILME'), false).pinned, [ssh('web')]);
    assert.equal(codeOf(() => setPinned(s, smb('nas', 'a/b'), true)), 'INVALID');
    assert.equal(codeOf(() => setPinned(s, ssh('web'), 'ja')), 'INVALID');
  });

  it('setPinnedOrder verlangt dieselbe Menge', () => {
    const s = base({ pinned: [ssh('a'), smb('nas', 'Filme'), ssh('b')] });
    const r = setPinnedOrder(s, [ssh('B'), smb('NAS', 'filme'), ssh('a')]);
    assert.deepEqual(r.pinned, [ssh('b'), smb('nas', 'Filme'), ssh('a')]);
    assert.equal(codeOf(() => setPinnedOrder(s, [ssh('a'), ssh('b')])), 'PINNED_STALE');
    assert.equal(codeOf(() => setPinnedOrder(s, [ssh('a'), ssh('b'), ssh('c'), smb('nas', 'Filme')])), 'PINNED_STALE');
    assert.equal(codeOf(() => setPinnedOrder(s, [ssh('a'), ssh('a'), ssh('b')])), 'PINNED_STALE');
  });

  it('recordRecent stellt nach vorn, entfernt Doppelte und kürzt', () => {
    let s = base({ settings: { ...DEFAULT_SETTINGS, recentLimit: 5 } });
    for (let i = 1; i <= 6; i++) s = recordRecent(s, ssh(`h${i}`), at(i));
    assert.equal(s.recent.length, 5);
    assert.equal(s.recent[0].alias, 'h6');
    assert.equal(s.recent[4].alias, 'h2');
    s = recordRecent(s, ssh('H2'), at(10));
    assert.equal(s.recent.length, 5);
    assert.deepEqual(s.recent[0], { ...ssh('H2'), at: at(10) });
  });

  it('removeRecent und clearRecent', () => {
    let s = recordRecent(recordRecent(base(), ssh('a'), at(1)), smb('nas', 'x'), at(2));
    s = removeRecent(s, smb('NAS', 'X'));
    assert.deepEqual(s.recent.map((e) => e.alias), ['a']);
    assert.deepEqual(clearRecent(s).recent, []);
  });

  it('setSettings recentLimit kürzt recent sofort', () => {
    let s = base();
    for (let i = 1; i <= 10; i++) s = recordRecent(s, ssh(`h${i}`), at(i));
    assert.equal(s.recent.length, 10);
    assert.equal(setSettings(s, { recentLimit: 5 }).recent.length, 5);
    assert.equal(codeOf(() => setSettings(s, { recentLimit: 7 })), 'INVALID');
    assert.equal(normalizeSettings({}).recentLimit, 10);
  });

  it('normalizeRecent verlangt gültiges at', async () => {
    const { normalizeRecent } = await import('../server/state.js');
    const out = normalizeRecent([{ ...ssh('a'), at: 'kaputt' }, { ...ssh('b'), at: at(1) }, ssh('c')], 10);
    assert.deepEqual(out, [{ ...ssh('b'), at: at(1) }]);
  });

  it('loadState migriert smb[].favorites nach pinned', () => {
    const p = writeState({ smb: [{ host: 'b', favorites: ['Z', 'A'] }, { host: 'a', favorites: ['M'] }] });
    const s = loadState(p);
    assert.deepEqual(s.pinned, [smb('b', 'A'), smb('b', 'Z'), smb('a', 'M')]);
    assert.equal('favorites' in s.smb[0], false);
  });

  it('loadState mit pinned ignoriert Reste in smb[].favorites', () => {
    const p = writeState({ pinned: [ssh('x')], smb: [{ host: 'b', favorites: ['Z'] }] });
    assert.deepEqual(loadState(p).pinned, [ssh('x')]);
  });

  it('migrateStateFile schreibt eine Datei ohne pinned einmalig neu', () => {
    const p = writeState({ favorites: {}, settings: { codeOpen: 'replace' }, smb: [{ host: 'b', favorites: ['Z'] }] });
    assert.equal(migrateStateFile(p), true);
    const written = JSON.parse(fs.readFileSync(p, 'utf8'));
    assert.deepEqual(written.pinned, [smb('b', 'Z')]);
    assert.equal(migrateStateFile(p), false);
  });

  it('pruneState entfernt Einträge unbekannter Aliase und Server aus pinned und recent', () => {
    const s = base({
      smb: [{ host: 'nas', user: '', domain: '' }],
      pinned: [ssh('h'), ssh('weg'), smb('NAS', 'a'), smb('fremd', 'a')],
      recent: [{ ...ssh('H'), at: at(1) }, { ...ssh('weg'), at: at(2) }, { ...smb('nas', 'a'), at: at(3) }, { ...smb('fremd', 'a'), at: at(4) }]
    });
    const r = pruneState(s, ['h']);
    assert.deepEqual(r.pinned, [ssh('h'), smb('NAS', 'a')]);
    assert.deepEqual(r.recent.map(entryKey), ['ssh:h', 'smb:nas/a']);
  });

  it('carry erhält pinned und recent', () => {
    const s = base({ pinned: [ssh('h')], recent: [{ ...ssh('h'), at: at(1) }] });
    const r = createGroup(s, 'G');
    assert.deepEqual(r.pinned, [ssh('h')]);
    assert.deepEqual(r.recent, [{ ...ssh('h'), at: at(1) }]);
  });

  it('buildView setzt pinned an SSH-Hosts', () => {
    const s = base({ pinned: [ssh('WEB'), smb('nas', 'a')] });
    const view = buildView([{ alias: 'web', hostName: 'w' }, { alias: 'db', hostName: 'd' }], s, []);
    const hosts = view.groups.flatMap((g) => g.hosts);
    assert.equal(hosts.find((h) => h.alias === 'web').pinned, true);
    assert.equal(hosts.find((h) => h.alias === 'db').pinned, false);
  });
});

describe('dauerhafte Einträge', () => {
  const NASSRV = { host: 'nas.local', user: '', domain: '' };
  const base = (extra = {}) => ({ seeded: false, groups: [], hostGroup: {}, favorites: {}, pinned: [], persistent: [], recent: [], settings: { ...DEFAULT_SETTINGS }, collapsed: [], order: {}, smb: [], smbGrouped: false, ...extra });
  const codeOf = (fn) => {
    try {
      fn();
    } catch (err) {
      return err.code;
    }
    return undefined;
  };
  const writeState = (obj) => {
    const { home } = makeTempHome();
    const p = path.join(home, 'state.json');
    fs.writeFileSync(p, JSON.stringify(obj));
    return p;
  };

  it('loadState normalisiert persistent wie pinned', () => {
    const p = writeState({ persistent: [{ kind: 'ssh', alias: 'a' }, { kind: 'ssh', alias: 'A' }, { kind: 'foo' }] });
    assert.deepEqual(loadState(p).persistent, [{ kind: 'ssh', alias: 'a' }]);
  });

  it('fehlende Datei und fehlendes Feld liefern persistent: []', () => {
    const { home } = makeTempHome();
    assert.deepEqual(loadState(path.join(home, 'gibtsnicht.json')).persistent, []);
    assert.deepEqual(loadState(writeState({ groups: [] })).persistent, []);
  });

  it('saveState und loadState erhalten persistent', () => {
    const { home } = makeTempHome();
    const p = path.join(home, 'state.json');
    const s = setPersistent(base(), { kind: 'ssh', alias: 'docker1' }, true);
    saveState(p, s);
    assert.deepEqual(loadState(p).persistent, [{ kind: 'ssh', alias: 'docker1' }]);
  });

  it('setPersistent setzt und entfernt; andere Mutationen erhalten persistent', () => {
    let s = setPersistent(base(), { kind: 'smb', host: 'nas.local', share: 'Filme' }, true);
    s = setPersistent(s, { kind: 'ssh', alias: 'web' }, true);
    s = setPersistent(s, { kind: 'ssh', alias: 'WEB' }, true);
    assert.deepEqual(s.persistent, [{ kind: 'smb', host: 'nas.local', share: 'Filme' }, { kind: 'ssh', alias: 'WEB' }]);
    s = setPinned(s, { kind: 'ssh', alias: 'docker1' }, true);
    assert.equal(s.persistent.length, 2);
    s = setPersistent(s, { kind: 'smb', host: 'NAS.local', share: 'filme' }, false);
    assert.deepEqual(s.persistent, [{ kind: 'ssh', alias: 'WEB' }]);
    assert.equal(codeOf(() => setPersistent(s, { kind: 'ssh', alias: 'x' }, 'ja')), 'INVALID');
    assert.equal(codeOf(() => setPersistent(s, { kind: 'smb', host: 'nas', share: 'a/b' }, true)), 'INVALID');
  });

  it('pruneState entfernt persistent-Einträge unbekannter Hosts und Server', () => {
    const s = base({
      smb: [NASSRV],
      persistent: [
        { kind: 'ssh', alias: 'DOCKER1' },
        { kind: 'ssh', alias: 'weg' },
        { kind: 'smb', host: 'nas.local', share: 'Filme' },
        { kind: 'smb', host: 'fremd', share: 'x' }
      ]
    });
    const r = pruneState(s, ['docker1']);
    assert.deepEqual(r.persistent, [{ kind: 'ssh', alias: 'DOCKER1' }, { kind: 'smb', host: 'nas.local', share: 'Filme' }]);
  });

  it('removeSmbServer entfernt persistent-Einträge des Servers', () => {
    const s = base({
      smb: [NASSRV, { host: 'zwei', user: '', domain: '' }],
      persistent: [{ kind: 'smb', host: 'NAS.local', share: 'Filme' }, { kind: 'smb', host: 'zwei', share: 'a' }, { kind: 'ssh', alias: 'h' }]
    });
    const r = removeSmbServer(s, 'nas.local');
    assert.deepEqual(r.persistent, [{ kind: 'smb', host: 'zwei', share: 'a' }, { kind: 'ssh', alias: 'h' }]);
  });

  it('buildView markiert dauerhafte SSH-Hosts', () => {
    const hosts = [{ alias: 'docker1', sourceFile: 'c' }, { alias: 'web', sourceFile: 'c' }];
    const view = buildView(hosts, base({ seeded: true, persistent: [{ kind: 'ssh', alias: 'DOCKER1' }] }), []);
    const all = view.groups.flatMap((g) => g.hosts);
    assert.equal(all.find((h) => h.alias === 'docker1').persistent, true);
    assert.equal(all.find((h) => h.alias === 'web').persistent, false);
  });
});

describe('Teilmounts im Zustand', () => {
  const state = {
    seeded: true,
    groups: [],
    hostGroup: {},
    favorites: {},
    pinned: [],
    persistent: [],
    recent: [],
    settings: { ...DEFAULT_SETTINGS },
    collapsed: [],
    order: {},
    smb: []
  };

  it('normalizeEntry nimmt einen Ordner-Pfad an und normalisiert ihn', () => {
    assert.deepEqual(
      normalizeEntry({ kind: 'ssh', alias: 'fhem', path: '/opt/fhem/' }),
      { kind: 'ssh', alias: 'fhem', path: '/opt/fhem' }
    );
    assert.deepEqual(normalizeEntry({ kind: 'ssh', alias: 'fhem' }), { kind: 'ssh', alias: 'fhem' });
  });

  it('normalizeEntry lehnt ungültige Ordner-Pfade ab', () => {
    for (const bad of ['/', '', '/a/../b', 'rel', 5, null]) {
      assert.equal(normalizeEntry({ kind: 'ssh', alias: 'fhem', path: bad }), null, String(bad));
    }
  });

  it('entryKey trennt Host und Ordner', () => {
    assert.equal(entryKey({ kind: 'ssh', alias: 'Fhem' }), 'ssh:fhem');
    assert.equal(entryKey({ kind: 'ssh', alias: 'Fhem', path: '/opt/Fhem' }), 'ssh:fhem:/opt/Fhem');
  });

  it('setPersistent führt Host- und Ordner-Eintrag getrennt', () => {
    let s = setPersistent(state, { kind: 'ssh', alias: 'fhem' }, true);
    s = setPersistent(s, { kind: 'ssh', alias: 'fhem', path: '/opt/fhem' }, true);
    assert.equal(s.persistent.length, 2);
    s = setPersistent(s, { kind: 'ssh', alias: 'fhem', path: '/opt/fhem' }, false);
    assert.deepEqual(s.persistent, [{ kind: 'ssh', alias: 'fhem' }]);
  });

  it('setPinned lehnt Ordner-Einträge ab', () => {
    assert.throws(
      () => setPinned(state, { kind: 'ssh', alias: 'fhem', path: '/opt/fhem' }, true),
      { code: 'INVALID' }
    );
  });

  it('pruneState behält Ordner-Einträge bekannter Aliase und entfernt unbekannte', () => {
    const s = {
      ...state,
      persistent: [
        { kind: 'ssh', alias: 'fhem', path: '/opt/fhem' },
        { kind: 'ssh', alias: 'weg', path: '/opt/x' }
      ]
    };
    assert.deepEqual(pruneState(s, ['fhem']).persistent, [{ kind: 'ssh', alias: 'fhem', path: '/opt/fhem' }]);
  });

  it('buildView trennt Ganz-Host-Mount, Teilmounts und Anker je Ordner', () => {
    const hosts = [{ alias: 'fhem', sourceFile: 'c' }];
    const mounted = [
      { alias: 'fhem', remotePath: '/', mountpoint: '/m/fhem', partial: false },
      { alias: 'fhem', remotePath: '/opt/b', mountpoint: '/m/fhem.opt-b', partial: true },
      { alias: 'fhem', remotePath: '/opt/a', mountpoint: '/m/fhem.opt-a', partial: true }
    ];
    const s = { ...state, persistent: [{ kind: 'ssh', alias: 'fhem', path: '/opt/a' }] };
    const host = buildView(hosts, s, mounted).groups[0].hosts[0];
    assert.equal(host.mounted, true);
    assert.equal(host.mountpoint, '/m/fhem');
    assert.deepEqual(host.mounts, [
      { path: '/opt/a', mountpoint: '/m/fhem.opt-a' },
      { path: '/opt/b', mountpoint: '/m/fhem.opt-b' }
    ]);
    assert.equal(host.persistent, false);
    assert.deepEqual(host.persistentPaths, ['/opt/a']);
  });

  it('buildView: nur Teilmount heißt nicht eingehängt; Host-Anker bleibt vom Ordner-Anker getrennt', () => {
    const hosts = [{ alias: 'fhem', sourceFile: 'c' }];
    const mounted = [{ alias: 'FHEM', remotePath: '/opt/a', mountpoint: '/m/FHEM.opt-a', partial: true }];
    const s = { ...state, persistent: [{ kind: 'ssh', alias: 'fhem' }] };
    const host = buildView(hosts, s, mounted).groups[0].hosts[0];
    assert.equal(host.mounted, false);
    assert.equal('mountpoint' in host, false);
    assert.equal(host.mounts.length, 1);
    assert.equal(host.persistent, true);
    assert.deepEqual(host.persistentPaths, []);
  });
});

describe('Feldtabelle (STATE_FIELDS)', () => {
  const NASSRV = { host: 'nas.local', user: '', domain: '' };
  const codeOf = (fn) => {
    try {
      fn();
    } catch (err) {
      return err.code;
    }
    return undefined;
  };

  // Trägt ein Testfeld nur in der Tabelle ein und entfernt es danach wieder (die Tabelle ist absichtlich ein veränderbares, exportiertes Objekt).
  const withExtraField = (fn) => {
    STATE_FIELDS.extraField = (raw) => (typeof raw === 'string' ? raw : 'voreinstellung');
    try {
      fn();
    } finally {
      delete STATE_FIELDS.extraField;
    }
  };

  it('ein neues Feld erscheint in emptyState, loadState und nach Mutationen', () => {
    withExtraField(() => {
      assert.equal(emptyState().extraField, 'voreinstellung');
      assert.equal(normalizeState({}).extraField, 'voreinstellung');
      const { home } = makeTempHome();
      const missing = path.join(home, 'fehlt.json');
      assert.equal(loadState(missing).extraField, 'voreinstellung');
      const p = path.join(home, 'state.json');
      fs.writeFileSync(p, JSON.stringify({ extraField: 'gespeichert' }));
      const loaded = loadState(p);
      assert.equal(loaded.extraField, 'gespeichert');
      assert.equal(createGroup(loaded, 'A').extraField, 'gespeichert');
      assert.equal(setPinned(loaded, { kind: 'ssh', alias: 'a' }, true).extraField, 'gespeichert');
      assert.equal(addSmbServer(loaded, NASSRV).extraField, 'gespeichert');
      assert.equal(clearRecent(loaded).extraField, 'gespeichert');
    });
  });

  it('emptyState ist normalizeState({})', () => {
    assert.deepEqual(emptyState(), normalizeState({}));
  });

  it('setPinned lehnt Ordner mit INVALID ab, setPersistent speichert sie', () => {
    const state = emptyState();
    const folder = { kind: 'ssh', alias: 'a', path: '/srv' };
    assert.equal(codeOf(() => setPinned(state, folder, true)), 'INVALID');
    assert.deepEqual(setPersistent(state, folder, true).persistent, [folder]);
  });
});

describe('Schlüsselreihenfolge bleibt bei unverändertem Inhalt gleich', () => {
  // api.js speichert nur, wenn JSON.stringify(neu) !== JSON.stringify(geladen); die Reihenfolge der Schlüssel zählt.
  it('Mutationen ohne inhaltliche Änderung liefern denselben JSON-Text', () => {
    const { home } = makeTempHome();
    const p = path.join(home, 'state.json');
    fs.writeFileSync(p, JSON.stringify({ seeded: true, groups: ['A'], hostGroup: { a: 'A' }, favorites: {}, pinned: [], persistent: [], recent: [], settings: {}, collapsed: [], order: {}, smb: [], smbGrouped: true, passwords: [] }));
    const loaded = loadState(p);
    const json = JSON.stringify(loaded);
    const same = {
      pruneState: pruneState(loaded, ['a']),
      seedFromHints: seedFromHints(loaded, {}, ['a']),
      migrateSmbGroups: migrateSmbGroups(loaded),
      setHostGroup: setHostGroup(loaded, 'a', 'A'),
      setSettings: setSettings(loaded, {}),
      setGroupCollapsed: setGroupCollapsed(loaded, 'A', false),
      setPinned: setPinned(loaded, { kind: 'ssh', alias: 'x' }, false),
      setPersistent: setPersistent(loaded, { kind: 'ssh', alias: 'x' }, false),
      clearRecent: clearRecent(loaded),
      setPasswordFlag: setPasswordFlag(loaded, 'x', false)
    };
    for (const [name, state] of Object.entries(same)) {
      assert.equal(JSON.stringify(state), json, name);
    }
  });
});
