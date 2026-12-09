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
  ensureGroup,
  renameGroup,
  deleteGroup,
  setHostGroup,
  setFavoriteLevel,
  setFavoritesOrder,
  normalizeFavorites,
  normalizeFavoriteEntry,
  migrateStateFile,
  buildView,
  DEFAULT_SETTINGS,
  setSettings,
  normalizeSettings,
  normalizeTray,
  DEFAULT_TRAY,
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
  setPersistent,
  recordRecent,
  removeRecent,
  clearRecent,
  migrateSmbGroups,
  passwordKey,
  setPasswordFlag,
  hasPasswordFlag,
  STATE_FIELDS,
  normalizeState,
  emptyState,
  normalizeTargets,
  setTarget,
  findTarget,
  resolveMountTarget,
  smbLinkTargets,
  mountBasePath,
  setMountBase,
  setMountBaseMigration,
  targetsView,
  DEFAULT_MOUNT_BASE,
  renameSshAlias,
  isConfigOnly,
  activePersistentCount,
  findOnAccess,
  onAccessTargets,
  loginRunCount,
  setConfigOnly,
  isConfigOnlyCandidate,
  presetConfigOnly,
  setRemoteEnabled,
  editSmbServer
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
      const statePath = path.join(home, '.config/hostbuddy/state.json');
      const empty = loadState(statePath);
      assert.deepEqual(empty, { seeded: false, groups: [], hostGroup: {}, favorites: [], persistent: [], targets: [], recent: [], settings: DEFAULT_SETTINGS, collapsed: [], order: {}, smb: [], smbGrouped: false, passwords: [], noRemote: [], configOnly: [], presetChecked: [] });

      const sample = {
        seeded: true,
        groups: ['Home', 'Docker'],
        hostGroup: { wrt: 'Home', docker1: 'Docker' },
        favorites: [{ kind: 'ssh', alias: 'docker1', path: '/docker-data', level: 2 }],
        persistent: [{ kind: 'ssh', alias: 'docker1' }],
        targets: [{ kind: 'ssh', alias: 'docker1', path: '/docker-data', target: '~/projekte/d1', shared: true }],
        recent: [],
        settings: { view: 'list', buttons: 'icon', theme: 'dark', codeOpen: 'new', recentLimit: 10, tray: DEFAULT_TRAY },
        collapsed: ['Home'],
        order: { Home: ['wrt'], '': ['x'] },
        smb: [{ host: 'nas', user: 'max', domain: '' }],
        smbGrouped: false,
        passwords: [],
        noRemote: [],
        configOnly: [],
        presetChecked: []
      };
      saveState(statePath, sample);
      assert.deepEqual(loadState(statePath), sample);

      fs.writeFileSync(statePath, '{kaputt', 'utf8');
      const recovered = loadState(statePath, () => new Date('2026-11-14T12:00:00.000Z'));
      assert.deepEqual(recovered, { seeded: false, groups: [], hostGroup: {}, favorites: [], persistent: [], targets: [], recent: [], settings: DEFAULT_SETTINGS, collapsed: [], order: {}, smb: [], smbGrouped: false, passwords: [], noRemote: [], configOnly: [], presetChecked: [] });
      const files = fs.readdirSync(path.dirname(statePath));
      assert.ok(files.some((f) => f.startsWith('state.json.corrupt-')));
    } finally {
      cleanup();
    }
  });
});

describe('seedFromHints & pruneState', () => {
  it('belegt nur beim ersten Mal vor und bereinigt verschwundene Hosts', () => {
    const s0 = { seeded: false, groups: [], hostGroup: {}, favorites: [] };
    const s1 = seedFromHints(s0, { wrt: 'Home', docker1: 'Docker', gone: 'Old' }, ['wrt', 'docker1']);
    assert.equal(s1.seeded, true);
    assert.deepEqual(s1.groups, ['Home', 'Docker']);
    assert.deepEqual(s1.hostGroup, { wrt: 'Home', docker1: 'Docker' });
    assert.equal(s0.seeded, false);

    const s2 = seedFromHints(s1, { extra: 'Neu' }, ['wrt', 'docker1', 'extra']);
    assert.deepEqual(s2.groups, ['Home', 'Docker']);

    const withFav = setFavoriteLevel(s1, { kind: 'ssh', alias: 'docker1', path: '/docker-data' }, 2);
    const pruned = pruneState(setFavoriteLevel(withFav, { kind: 'ssh', alias: 'gone', path: '/x' }, 2), ['DOCKER1']);
    assert.deepEqual(pruned.hostGroup, { docker1: 'Docker' });
    assert.deepEqual(pruned.favorites, [{ kind: 'ssh', alias: 'docker1', path: '/docker-data', level: 2 }]);
    assert.equal('defaultPath' in pruned, false);
  });
});

describe('Gruppenoperationen', () => {
  it('erstellt, benennt um, verschiebt und löscht Gruppen mit Validierung', () => {
    let s = { seeded: true, groups: [], hostGroup: {}, favorites: [] };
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
  it('R4: bei doppeltem Ganz-Host-Mount gilt der erste wie in findMount', () => {
    const hosts = [{ alias: 'web', sourceFile: 'c' }];
    const state = { seeded: true, groups: [], hostGroup: {}, favorites: [] };
    const mounted = [
      { alias: 'web', remotePath: '/', mountpoint: '/home/u/mnt/web', partial: false },
      { alias: 'web', remotePath: '/', mountpoint: '/home/u/p/web', partial: false }
    ];
    assert.equal(buildView(hosts, state, mounted).groups[0].hosts[0].mountpoint, '/home/u/mnt/web');
  });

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
      favorites: [
        { kind: 'ssh', alias: 'ha', path: '/etc', level: 2 },
        { kind: 'ssh', alias: 'HA', path: '/config', level: 2 }
      ]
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
    const view = buildView([{ alias: 'web', sourceFile: 'c' }], { seeded: true, groups: [], hostGroup: {}, favorites: [] }, [], smbHosts);
    const kinds = Object.fromEntries(view.groups.flatMap((g) => g.hosts).map((h) => [h.alias, h.kind]));
    assert.deepEqual(kinds, { web: 'ssh', 'smb:nas': 'smb-server' });
  });
});

describe('Einstellungen und Zuklappen', () => {
  const base = {
    seeded: true,
    groups: ['Home', 'Docker'],
    hostGroup: {},
    favorites: [],
    settings: { ...DEFAULT_SETTINGS },
    collapsed: []
  };

  function withState(content, fn) {
    const { home, cleanup } = makeTempHome();
    try {
      const p = path.join(home, '.config/hostbuddy/state.json');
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
      assert.deepEqual(s.settings, { view: 'list', buttons: 'both', theme: 'system', codeOpen: 'replace', recentLimit: 10, tray: DEFAULT_TRAY });
      assert.deepEqual(s.collapsed, ['Home']);
      assert.deepEqual(s.hostGroup, { ha: 'Home' });
    });
    withState({ seeded: true, groups: ['Home'], hostGroup: {}, defaultPath: {} }, (p01) => {
      assert.deepEqual(loadState(p01).settings, DEFAULT_SETTINGS);
      assert.deepEqual(loadState(p01).collapsed, []);
    });
  });

  it('seedFromHints und pruneState behalten settings und collapsed', () => {
    const s0 = { seeded: false, groups: [], hostGroup: {}, favorites: [{ kind: 'ssh', alias: 'a', path: '/x', level: 2 }],
      settings: { view: 'list', buttons: 'icon', theme: 'dark', codeOpen: 'add', recentLimit: 10, tray: DEFAULT_TRAY }, collapsed: [''] };
    const s1 = pruneState(seedFromHints(s0, { a: 'G' }, ['a']), ['a']);
    assert.deepEqual(s1.settings, s0.settings);
    assert.deepEqual(s1.collapsed, ['']);
    assert.deepEqual(s1.favorites, [{ kind: 'ssh', alias: 'a', path: '/x', level: 2 }]);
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

  it('normalizeTray: Standard, Duplikate, Unbekanntes, fehlende Abschnitte, ungültiges visible', () => {
    assert.deepEqual(normalizeTray(undefined), DEFAULT_TRAY);
    assert.deepEqual(normalizeTray('x'), DEFAULT_TRAY);
    const dup = normalizeTray([
      { kind: 'section', id: 'mounted', visible: false },
      { kind: 'section', id: 'mounted', visible: true },
      { kind: 'separator' },
      { kind: 'section', id: 'all', visible: 'nein' },
      5,
      null
    ]);
    assert.deepEqual(dup, [
      { kind: 'section', id: 'mounted', visible: false },
      { kind: 'separator' },
      { kind: 'section', id: 'all', visible: true },
      { kind: 'section', id: 'pinned', visible: true }
    ]);
    const unknown = normalizeTray([{ kind: 'section', id: 'neu', x: 1 }, { kind: 'zukunft', foo: [1] }]);
    assert.deepEqual(unknown.slice(0, 2), [{ kind: 'section', id: 'neu', x: 1 }, { kind: 'zukunft', foo: [1] }]);
    assert.equal(unknown.length, 5);
  });

  it('setSettings: tray bleibt bei anderen Schlüsseln erhalten und wird normalisiert gespeichert', () => {
    const tray = [{ kind: 'separator', note: 'a' }, { kind: 'section', id: 'mounted', visible: true }];
    const s0 = { ...base, settings: { ...base.settings, tray } };
    const s1 = setSettings(s0, { theme: 'dark' });
    assert.equal(s1.settings.tray[0].kind, 'separator');
    assert.equal(s1.settings.tray[0].note, 'a');
    const s2 = setSettings(s0, { tray: [{ kind: 'section', id: 'pinned', visible: false }] });
    assert.deepEqual(s2.settings.tray, [
      { kind: 'section', id: 'pinned', visible: false },
      { kind: 'section', id: 'mounted', visible: true },
      { kind: 'section', id: 'all', visible: true }
    ]);
    assert.throws(() => setSettings(s0, { tray: 'x' }), { code: 'INVALID' });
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
  const base = { seeded: true, groups: ['Home'], hostGroup: {}, favorites: [], settings: { ...DEFAULT_SETTINGS }, collapsed: [] };

  function withDir(fn) {
    const { home, cleanup } = makeTempHome();
    try {
      const p = path.join(home, '.config/hostbuddy/state.json');
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fn(p);
    } finally {
      cleanup();
    }
  }

  it('renameGroup und setSettings verlieren Favoriten nicht; codeOpen wird geprüft', () => {
    const fav = { kind: 'ssh', alias: 'a', path: '/x', level: 2 };
    const s = setFavoriteLevel(base, { kind: 'ssh', alias: 'a', path: '/x' }, 2);
    assert.deepEqual(renameGroup(s, 'Home', 'Haus').favorites, [fav]);
    const t = setSettings(s, { codeOpen: 'add' });
    assert.equal(t.settings.codeOpen, 'add');
    assert.deepEqual(t.favorites, [fav]);
    assert.throws(() => setSettings(s, { codeOpen: 'x' }), { code: 'INVALID' });
  });

  it('alte Zustandsdatei: pinned, favorites-Objekt, smb[].favorites und defaultPath werden verworfen', () => {
    withDir((p) => {
      fs.writeFileSync(p, JSON.stringify({
        seeded: true, groups: ['Home'], hostGroup: { web1: 'Home' },
        pinned: [{ kind: 'ssh', alias: 'web1' }],
        favorites: { docker1: ['/srv'] },
        defaultPath: { web1: '/srv' },
        smb: [{ host: 'nas', favorites: ['X'] }]
      }), 'utf8');
      const s = loadState(p);
      assert.deepEqual(s.favorites, []);
      assert.equal(Object.hasOwn(s, 'pinned'), false);
      assert.equal(Object.hasOwn(s, 'defaultPath'), false);
      assert.deepEqual(s.smb, [{ host: 'nas', user: '', domain: '' }]);
      assert.deepEqual(s.hostGroup, { web1: 'Home' });
      assert.deepEqual(fs.readdirSync(path.dirname(p)).filter((f) => f.includes('corrupt')), []);
      assert.equal(migrateStateFile(p), true);
      const disk = JSON.parse(fs.readFileSync(p, 'utf8'));
      assert.deepEqual(disk.favorites, []);
      assert.equal(Object.hasOwn(disk, 'pinned'), false);
      assert.equal(Object.hasOwn(disk, 'defaultPath'), false);
      assert.equal(disk.settings.codeOpen, 'replace');
      assert.deepEqual(disk.groups, ['Home']);
      assert.deepEqual(disk.hostGroup, { web1: 'Home' });
      const bytes = fs.readFileSync(p);
      assert.equal(migrateStateFile(p), false);
      assert.ok(fs.readFileSync(p).equals(bytes));
    });
  });

  it('migrateStateFile schreibt auch bei favorites-Objekt oder pinned allein neu, nicht bei neuem Format', () => {
    const modern = { seeded: true, groups: [], hostGroup: {}, favorites: [{ kind: 'ssh', alias: 'a', level: 1 }], settings: { codeOpen: 'replace' } };
    for (const [extra, expected] of [[{}, false], [{ pinned: [] }, true], [{ favorites: {} }, true], [{ defaultPath: {} }, true]]) {
      withDir((p) => {
        fs.writeFileSync(p, JSON.stringify({ ...modern, ...extra }), 'utf8');
        assert.equal(migrateStateFile(p), expected, JSON.stringify(extra));
      });
    }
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

describe('Favoriten mit Stufe', () => {
  const codeOf = (fn) => {
    try {
      fn();
    } catch (err) {
      return err.code;
    }
    return undefined;
  };
  const keys = (list) => list.map((e) => [entryKey(e), e.level]);

  it('normalisiert Stufen je Art', () => {
    const raw = [
      { kind: 'ssh', alias: 'fhem', level: 1 },
      { kind: 'ssh', alias: 'fhem', level: 2 },
      { kind: 'ssh', alias: 'web', level: 2 },
      { kind: 'ssh', alias: 'fhem', path: '/opt/fhem', level: 2 },
      { kind: 'ssh', alias: 'fhem', path: '/', level: 2 },
      { kind: 'smb', host: 'nas', level: 1 },
      { kind: 'smb', host: 'nas', level: 2 },
      { kind: 'smb', host: 'nas', share: 'Filme', level: 2 },
      { kind: 'smb', host: 'nas', share: 'Musik', level: 3 }
    ];
    assert.deepEqual(normalizeFavorites(raw), [
      { kind: 'ssh', alias: 'fhem', level: 1 },
      { kind: 'ssh', alias: 'fhem', path: '/opt/fhem', level: 2 },
      { kind: 'smb', host: 'nas', level: 1 },
      { kind: 'smb', host: 'nas', share: 'Filme', level: 2 }
    ]);
    assert.deepEqual(normalizeFavorites({ docker1: ['/srv'] }), []);
    for (const bad of [null, undefined, 5, 'x']) assert.deepEqual(normalizeFavorites(bad), []);
  });

  it('normalizeFavoriteEntry prüft Art, Stufe und Pfad', () => {
    assert.equal(normalizeFavoriteEntry({ kind: 'ssh', alias: 'a', level: '1' }), null);
    assert.equal(normalizeFavoriteEntry({ kind: 'ssh', alias: 'a' }), null);
    assert.equal(normalizeFavoriteEntry({ kind: 'smb', host: 'bad host', level: 1 }), null);
    assert.equal(normalizeFavoriteEntry({ kind: 'smb', host: 'nas', share: 'a/b', level: 1 }), null);
    assert.equal(normalizeFavoriteEntry(null), null);
    assert.deepEqual(normalizeFavoriteEntry({ kind: 'ssh', alias: 'a', path: '/x/', level: 2, extra: 1 }), { kind: 'ssh', alias: 'a', path: '/x', level: 2 });
  });

  it('entryKey kennt den SMB-Server', () => {
    assert.equal(entryKey({ kind: 'smb', host: 'NAS' }), 'smb:nas');
    assert.equal(entryKey({ kind: 'smb', host: 'NAS', share: 'Filme' }), 'smb:nas/filme');
  });

  it('Stufenwechsel: Pinnen ans Ende, Pin lösen behält Position, 0 entfernt', () => {
    const a = { kind: 'ssh', alias: 'fhem', path: '/a' };
    const b = { kind: 'smb', host: 'nas', share: 'Filme' };
    const empty = emptyState();
    let s = setFavoriteLevel(setFavoriteLevel(empty, a, 2), b, 2);
    assert.deepEqual(keys(s.favorites), [['ssh:fhem:/a', 2], ['smb:nas/filme', 2]]);
    s = setFavoriteLevel(s, a, 1);
    assert.deepEqual(keys(s.favorites), [['smb:nas/filme', 2], ['ssh:fhem:/a', 1]]);
    s = setFavoriteLevel(s, a, 2);
    assert.deepEqual(keys(s.favorites), [['smb:nas/filme', 2], ['ssh:fhem:/a', 2]]);
    s = setFavoriteLevel(s, b, 0);
    assert.deepEqual(keys(s.favorites), [['ssh:fhem:/a', 2]]);
    assert.deepEqual(empty.favorites, []);
    assert.deepEqual(setFavoriteLevel(s, { ...a, alias: 'FHEM' }, 0).favorites, []);
    assert.deepEqual(setFavoriteLevel(emptyState(), { kind: 'ssh', alias: 'web' }, 0).favorites, []);
  });

  it('Host und Server lassen sich pinnen und lösen', () => {
    let s = setFavoriteLevel(emptyState(), { kind: 'ssh', alias: 'web' }, 1);
    s = setFavoriteLevel(s, { kind: 'smb', host: 'nas' }, 1);
    assert.deepEqual(keys(s.favorites), [['ssh:web', 1], ['smb:nas', 1]]);
    s = setFavoriteLevel(s, { kind: 'ssh', alias: 'WEB' }, 1);
    assert.equal(s.favorites.length, 2);
    s = setFavoriteLevel(s, { kind: 'smb', host: 'NAS' }, 0);
    assert.deepEqual(keys(s.favorites), [['ssh:web', 1]]);
  });

  it('lehnt unerlaubte Stufen und ungültige Einträge ab', () => {
    assert.equal(codeOf(() => setFavoriteLevel(emptyState(), { kind: 'ssh', alias: 'web' }, 2)), 'INVALID');
    assert.equal(codeOf(() => setFavoriteLevel(emptyState(), { kind: 'smb', host: 'nas' }, 2)), 'INVALID');
    for (const level of [5, -1, '1', null, undefined, 1.5]) {
      assert.equal(codeOf(() => setFavoriteLevel(emptyState(), { kind: 'ssh', alias: 'web' }, level)), 'INVALID', String(level));
    }
    assert.equal(codeOf(() => setFavoriteLevel(emptyState(), { kind: 'ssh', alias: 'web', path: '/' }, 1)), 'INVALID');
    assert.equal(codeOf(() => setFavoriteLevel(emptyState(), { kind: 'smb', host: 'nas', share: 'a/b' }, 1)), 'INVALID');
    assert.equal(codeOf(() => setFavoriteLevel(emptyState(), null, 1)), 'INVALID');
  });

  it('setFavoritesOrder sortiert nur Stufe 1, Stufe 2 bleibt auf ihrem Platz', () => {
    const p1 = { kind: 'ssh', alias: 'p1' };
    const f = { kind: 'ssh', alias: 'fhem', path: '/f' };
    const p2 = { kind: 'smb', host: 'nas' };
    const s = { ...emptyState(), favorites: [{ ...p1, level: 1 }, { ...f, level: 2 }, { ...p2, level: 1 }] };
    const r = setFavoritesOrder(s, [{ kind: 'smb', host: 'NAS' }, p1]);
    assert.deepEqual(keys(r.favorites), [['smb:nas', 1], ['ssh:fhem:/f', 2], ['ssh:p1', 1]]);
    assert.equal(codeOf(() => setFavoritesOrder(s, [p1])), 'FAVORITES_STALE');
    assert.equal(codeOf(() => setFavoritesOrder(s, [p1, p2, { kind: 'ssh', alias: 'x' }])), 'FAVORITES_STALE');
    assert.equal(codeOf(() => setFavoritesOrder(s, [p1, p1])), 'FAVORITES_STALE');
    assert.equal(codeOf(() => setFavoritesOrder(s, [p1, p2, f])), 'FAVORITES_STALE');
    assert.equal(codeOf(() => setFavoritesOrder(s, 'x')), 'INVALID');
    assert.equal(codeOf(() => setFavoritesOrder(s, [p1, { kind: 'x' }])), 'INVALID');
  });

  it('pruneState und removeSmbServer entfernen Favoriten unbekannter Ziele', () => {
    const s = {
      ...emptyState(),
      smb: [{ host: 'nas', user: '', domain: '' }],
      favorites: [
        { kind: 'ssh', alias: 'fhem', level: 1 },
        { kind: 'ssh', alias: 'weg', level: 1 },
        { kind: 'ssh', alias: 'weg', path: '/x', level: 2 },
        { kind: 'smb', host: 'nas', level: 1 },
        { kind: 'smb', host: 'nas', share: 'Filme', level: 2 },
        { kind: 'smb', host: 'fremd', level: 1 }
      ]
    };
    assert.deepEqual(keys(pruneState(s, ['fhem']).favorites), [['ssh:fhem', 1], ['smb:nas', 1], ['smb:nas/filme', 2]]);
    assert.deepEqual(keys(removeSmbServer(s, 'NAS').favorites), [['ssh:fhem', 1], ['ssh:weg', 1], ['ssh:weg:/x', 2], ['smb:fremd', 1]]);
  });

  it('buildView liefert favorites, pinnedPaths, pinned je Host und pinned je SMB-Server', () => {
    const s = {
      ...emptyState(),
      favorites: [
        { kind: 'ssh', alias: 'fhem', path: '/z', level: 2 },
        { kind: 'ssh', alias: 'FHEM', path: '/a', level: 1 },
        { kind: 'ssh', alias: 'fhem', level: 1 },
        { kind: 'ssh', alias: 'other', path: '/o', level: 1 },
        { kind: 'smb', host: 'nas', level: 1 }
      ]
    };
    const smbHosts = [
      { kind: 'smb-server', alias: 'smb:nas', host: 'nas', mounted: false, mountedCount: 0 },
      { kind: 'smb-server', alias: 'smb:zwei', host: 'zwei', mounted: false, mountedCount: 0 }
    ];
    const view = buildView([{ alias: 'fhem', sourceFile: 'c' }, { alias: 'web', sourceFile: 'c' }], s, [], smbHosts);
    const all = Object.fromEntries(view.groups.flatMap((g) => g.hosts).map((h) => [h.alias, h]));
    assert.deepEqual(all.fhem.favorites, ['/a', '/z']);
    assert.deepEqual(all.fhem.pinnedPaths, ['/a']);
    assert.equal(all.fhem.pinned, true);
    assert.deepEqual(all.web.favorites, []);
    assert.deepEqual(all.web.pinnedPaths, []);
    assert.equal(all.web.pinned, false);
    assert.equal(all['smb:nas'].pinned, true);
    assert.equal(all['smb:zwei'].pinned, false);
  });
});

describe('Reihenfolge (order)', () => {
  const base = {
    seeded: true,
    groups: ['Home', 'Docker'],
    hostGroup: { ha: 'Home', Web1: 'Home', docker1: 'Docker' },
    favorites: [],
    settings: { ...DEFAULT_SETTINGS },
    collapsed: [],
    order: {}
  };
  const known = ['ha', 'Web1', 'docker1'];

  function withState(content, fn) {
    const { home, cleanup } = makeTempHome();
    try {
      const p = path.join(home, '.config/hostbuddy/state.json');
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
    assert.deepEqual(setFavoriteLevel(laid, { kind: 'ssh', alias: 'ha', path: '/x' }, 2).order, laid.order);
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
    const seeded = seedFromHints({ seeded: false, groups: [], hostGroup: {}, favorites: [] }, { ha: long }, ['ha']);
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
  const base = (extra = {}) => ({ seeded: false, groups: [], hostGroup: {}, favorites: [], settings: { ...DEFAULT_SETTINGS }, collapsed: [], order: {}, smb: [], smbGrouped: false, ...extra });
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
      setFavoriteLevel: setFavoriteLevel(s, { kind: 'ssh', alias: 'h', path: '/x' }, 2),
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
  const base = (extra = {}) => ({ seeded: false, groups: [], hostGroup: {}, favorites: [], settings: { ...DEFAULT_SETTINGS }, collapsed: [], order: {}, smb: [], smbGrouped: false, ...extra });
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

  it('ensureGroup legt fehlende Gruppe an und lässt vorhandene unverändert', () => {
    const s = normalizeState({ groups: ['A'] });
    assert.deepEqual(ensureGroup(s, 'B').groups, ['A', 'B']);
    assert.deepEqual(ensureGroup(s, 'A').groups, ['A']);
    assert.throws(() => ensureGroup(s, ''), { code: 'INVALID' });
  });

  it('addSmbServer mit group nutzt diese Gruppe statt Samba und legt sie an', () => {
    const s = addSmbServer(base({ groups: ['X'] }), { host: 'a', group: 'Neu' });
    assert.deepEqual(s.groups, ['X', 'Neu']);
    assert.equal(s.hostGroup['smb:a'], 'Neu');
    const t = addSmbServer(base({ groups: ['X'] }), { host: 'b', group: 'X' });
    assert.deepEqual(t.groups, ['X']);
    assert.equal(t.hostGroup['smb:b'], 'X');
    assert.equal(codeOf(() => addSmbServer(base(), { host: 'c', group: 'x'.repeat(41) })), 'INVALID');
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

  it('removeSmbServer entfernt hostGroup- und order-Schlüssel; entfernt Einträge des Servers aus favorites und recent', () => {
    const s = base({
      groups: ['Samba'],
      hostGroup: { 'smb:nas.local': 'Samba', 'smb:zwei': 'Samba' },
      order: { Samba: ['smb:nas.local', 'smb:zwei'], '': ['SMB:NAS.local'] },
      smb: [NAS, { host: 'zwei', user: '', domain: '' }],
      favorites: [{ kind: 'smb', host: 'NAS.local', level: 1 }, { kind: 'smb', host: 'NAS.local', share: 'Filme', level: 2 }, { kind: 'smb', host: 'zwei', share: 'a', level: 2 }, { kind: 'ssh', alias: 'h', level: 1 }],
      recent: [{ kind: 'smb', host: 'nas.local', share: 'x', at: '2026-01-01T00:00:00Z' }, { kind: 'ssh', alias: 'h', at: '2026-01-01T00:00:00Z' }]
    });
    const r = removeSmbServer(s, 'NAS.local');
    assert.deepEqual(r.hostGroup, { 'smb:zwei': 'Samba' });
    assert.deepEqual(r.order, { Samba: ['smb:zwei'] });
    assert.deepEqual(r.favorites, [{ kind: 'smb', host: 'zwei', share: 'a', level: 2 }, { kind: 'ssh', alias: 'h', level: 1 }]);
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

  it('Mutationen erhalten favorites, recent und smbGrouped', () => {
    const favorites = [{ kind: 'smb', host: 'nas.local', share: 'Filme', level: 2 }, { kind: 'ssh', alias: 'h', level: 1 }];
    const recent = [{ kind: 'ssh', alias: 'h', at: '2026-01-01T00:00:00Z' }];
    const s = base({ groups: ['A'], hostGroup: { h: 'A' }, smb: [NAS], favorites, recent, smbGrouped: true });
    const results = {
      createGroup: createGroup(s, 'B'),
      renameGroup: renameGroup(s, 'A', 'C'),
      deleteGroup: deleteGroup(s, 'A'),
      applyLayout: applyLayout(s, [{ name: 'A', hosts: ['h'] }, { name: '', hosts: [] }], ['h']),
      setHostGroup: setHostGroup(s, 'h', ''),
      setSettings: setSettings(s, { theme: 'dark' }),
      setGroupCollapsed: setGroupCollapsed(s, 'A', true),
      pruneState: pruneState(s, ['h']),
      seedFromHints: seedFromHints(s, { h: 'G' }, ['h']),
      updateSmbServer: updateSmbServer(s, 'nas.local', { user: 'u' })
    };
    for (const [name, result] of Object.entries(results)) {
      assert.deepEqual(result.favorites, favorites, name);
      assert.deepEqual(result.recent, recent, name);
      assert.equal(result.smbGrouped, true, name);
    }
  });
});

describe('Merkzeichen (passwords)', () => {
  const baseState = (extra = {}) => ({
    seeded: false, groups: [], hostGroup: {}, favorites: [], settings: { ...DEFAULT_SETTINGS },
    collapsed: [], order: {}, smb: [], smbGrouped: false, passwords: [], noRemote: [], configOnly: [], presetChecked: [], ...extra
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
  const base = (extra = {}) => ({ seeded: false, groups: [], hostGroup: {}, favorites: [], recent: [], settings: { ...DEFAULT_SETTINGS }, collapsed: [], order: {}, smb: [], smbGrouped: false, ...extra });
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

  it('pruneState entfernt Einträge unbekannter Aliase und Server aus recent', () => {
    const s = base({
      smb: [{ host: 'nas', user: '', domain: '' }],
      recent: [{ ...ssh('H'), at: at(1) }, { ...ssh('weg'), at: at(2) }, { ...smb('nas', 'a'), at: at(3) }, { ...smb('fremd', 'a'), at: at(4) }]
    });
    const r = pruneState(s, ['h']);
    assert.deepEqual(r.recent.map(entryKey), ['ssh:h', 'smb:nas/a']);
  });

  it('carry erhält favorites und recent', () => {
    const fav = { ...ssh('h'), level: 1 };
    const s = base({ favorites: [fav], recent: [{ ...ssh('h'), at: at(1) }] });
    const r = createGroup(s, 'G');
    assert.deepEqual(r.favorites, [fav]);
    assert.deepEqual(r.recent, [{ ...ssh('h'), at: at(1) }]);
  });
});

describe('dauerhafte Einträge', () => {
  const NASSRV = { host: 'nas.local', user: '', domain: '' };
  const base = (extra = {}) => ({ seeded: false, groups: [], hostGroup: {}, favorites: [], persistent: [], recent: [], settings: { ...DEFAULT_SETTINGS }, collapsed: [], order: {}, smb: [], smbGrouped: false, ...extra });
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
    s = setFavoriteLevel(s, { kind: 'ssh', alias: 'docker1' }, 1);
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
    favorites: [],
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
      assert.equal(setFavoriteLevel(loaded, { kind: 'ssh', alias: 'a' }, 1).extraField, 'gespeichert');
      assert.equal(addSmbServer(loaded, NASSRV).extraField, 'gespeichert');
      assert.equal(clearRecent(loaded).extraField, 'gespeichert');
    });
  });

  it('emptyState ist normalizeState({})', () => {
    assert.deepEqual(emptyState(), normalizeState({}));
  });

  it('setPersistent speichert Ordner, setFavoriteLevel kennt sie nur mit Stufe 1 und 2', () => {
    const state = emptyState();
    const folder = { kind: 'ssh', alias: 'a', path: '/srv' };
    assert.equal(codeOf(() => setFavoriteLevel(state, folder, 3)), 'INVALID');
    assert.deepEqual(setPersistent(state, folder, true).persistent, [folder]);
    assert.deepEqual(setFavoriteLevel(state, folder, 2).favorites, [{ ...folder, level: 2 }]);
  });
});

describe('Schlüsselreihenfolge bleibt bei unverändertem Inhalt gleich', () => {
  // api.js speichert nur, wenn JSON.stringify(neu) !== JSON.stringify(geladen); die Reihenfolge der Schlüssel zählt.
  it('Mutationen ohne inhaltliche Änderung liefern denselben JSON-Text', () => {
    const { home } = makeTempHome();
    const p = path.join(home, 'state.json');
    fs.writeFileSync(p, JSON.stringify({ seeded: true, groups: ['A'], hostGroup: { a: 'A' }, favorites: [], persistent: [], recent: [], settings: {}, collapsed: [], order: {}, smb: [], smbGrouped: true, passwords: [] }));
    const loaded = loadState(p);
    const json = JSON.stringify(loaded);
    const same = {
      pruneState: pruneState(loaded, ['a']),
      seedFromHints: seedFromHints(loaded, {}, ['a']),
      migrateSmbGroups: migrateSmbGroups(loaded),
      setHostGroup: setHostGroup(loaded, 'a', 'A'),
      setSettings: setSettings(loaded, {}),
      setGroupCollapsed: setGroupCollapsed(loaded, 'A', false),
      setFavoriteLevel: setFavoriteLevel(loaded, { kind: 'ssh', alias: 'x' }, 0),
      setPersistent: setPersistent(loaded, { kind: 'ssh', alias: 'x' }, false),
      clearRecent: clearRecent(loaded),
      setPasswordFlag: setPasswordFlag(loaded, 'x', false)
    };
    for (const [name, state] of Object.entries(same)) {
      assert.equal(JSON.stringify(state), json, name);
    }
  });
});

describe('targets (eigene Mount-Ziele)', () => {
  const folder = { kind: 'ssh', alias: 'a', path: '/p' };
  const host = { kind: 'ssh', alias: 'b' };
  const share = { kind: 'smb', host: 'nas', share: 'F' };

  it('startet leer und normalisiert beim Laden', () => {
    assert.deepEqual(emptyState().targets, []);
    const targets = normalizeState({
      targets: [
        { ...folder, target: '~/x' },
        { ...folder, target: '~/y' },
        { ...host, target: 'rel' },
        { ...share, target: '~/f', shared: true },
        { kind: 'ssh', alias: 'c', target: '~/c', shared: 'ja' }
      ]
    }).targets;
    assert.deepEqual(targets, [
      { ...folder, target: '~/x' },
      { ...share, target: '~/f' },
      { kind: 'ssh', alias: 'c', target: '~/c' }
    ]);
    assert.deepEqual(normalizeTargets('kein Array'), []);
  });

  it('setzt, ersetzt und entfernt ein Ziel', () => {
    let s = setTarget(emptyState(), folder, '~/x');
    assert.deepEqual(s.targets, [{ ...folder, target: '~/x' }]);
    s = setTarget(s, folder, '~/y', { shared: true });
    assert.deepEqual(s.targets, [{ ...folder, target: '~/y', shared: true }]);
    s = setTarget(s, folder, '~/y', { shared: false });
    assert.deepEqual(s.targets, [{ ...folder, target: '~/y' }]);
    s = setTarget(s, folder, null);
    assert.deepEqual(s.targets, []);
  });

  it('weist ein schon vergebenes Ziel ab und nennt den Eintrag', () => {
    const s = setTarget(emptyState(), folder, '~/x');
    assert.throws(() => setTarget(s, host, '~/x/'), { code: 'CONFLICT', message: 'Ziel ist schon vergeben an a: /p.' });
    // Derselbe Eintrag darf sein Ziel erneut setzen.
    assert.deepEqual(setTarget(s, folder, '~/x').targets, [{ ...folder, target: '~/x' }]);
  });

  it('erlaubt den Haken nur bei SSH', () => {
    assert.throws(() => setTarget(emptyState(), share, '~/f', { shared: true }), { code: 'INVALID' });
  });

  it('findet und löst Ziele auf', () => {
    const s = setTarget(emptyState(), folder, '~/x', { shared: true });
    assert.deepEqual(findTarget(s, { kind: 'ssh', alias: 'A', path: '/p' }), { target: '~/x', shared: true });
    assert.deepEqual(resolveMountTarget(s, folder, '/home/u'), { path: '/home/u/x', shared: true });
    assert.equal(findTarget(s, host), undefined);
    assert.equal(resolveMountTarget(s, host, '/home/u'), undefined);
  });

  it('räumt Ziele mit Host bzw. SMB-Server auf', () => {
    let s = addSmbServer(emptyState(), { host: 'nas' });
    s = setTarget(s, folder, '~/x');
    s = setTarget(s, host, '~/b');
    s = setTarget(s, share, '~/f');
    assert.deepEqual(pruneState(s, ['b']).targets.map((t) => t.target), ['~/b', '~/f']);
    assert.deepEqual(removeSmbServer(s, 'nas').targets.map((t) => t.target), ['~/x', '~/b']);
  });
});

describe('smbLinkTargets', () => {
  it('liefert nur SMB-Ziele als Map »host/share« (klein) → absoluter Pfad', () => {
    let s = setTarget(emptyState(), { kind: 'smb', host: 'NAS', share: 'Filme' }, '~/p/filme');
    s = setTarget(s, { kind: 'ssh', alias: 'a' }, '~/p/a');
    assert.deepEqual([...smbLinkTargets(s, '/home/u')], [['nas/filme', '/home/u/p/filme']]);
  });
});

describe('Basisverzeichnis (#8)', () => {
  it('normalisiert mountBase und mountBaseMigration; leer bzw. ungültig entfällt', () => {
    assert.equal(DEFAULT_MOUNT_BASE, '~/mnt');
    const empty = normalizeState({});
    assert.equal('mountBase' in empty, false);
    assert.equal('mountBaseMigration' in empty, false);
    assert.equal(normalizeState({ mountBase: 'rel' }).mountBase, undefined);
    assert.equal(normalizeState({ mountBase: '~/netz' }).mountBase, '~/netz');
    assert.deepEqual(normalizeState({ mountBaseMigration: { from: ['~/mnt', '~/mnt', 'rel', 4] } }).mountBaseMigration, { from: ['~/mnt'] });
    assert.equal('mountBaseMigration' in normalizeState({ mountBaseMigration: { from: [] } }), false);
  });

  it('mountBasePath fällt auf ~/mnt zurück', () => {
    assert.equal(mountBasePath(emptyState(), '/home/u'), '/home/u/mnt');
    assert.equal(mountBasePath(setMountBase(emptyState(), '~/netz'), '/home/u'), '/home/u/netz');
    assert.equal(mountBasePath({ mountBase: '/etc/x' }, '/home/u'), '/home/u/mnt');
  });

  it('setMountBaseMigration setzt und entfernt den offenen Umzug', () => {
    let s = setMountBaseMigration(emptyState(), ['~/mnt']);
    assert.deepEqual(s.mountBaseMigration, { from: ['~/mnt'] });
    s = setMountBaseMigration(s, []);
    assert.equal('mountBaseMigration' in s, false);
  });

  it('ignoriert Ziele im Basisverzeichnis beim Verwenden, zeigt sie aber markiert an', () => {
    let s = setTarget(emptyState(), { kind: 'ssh', alias: 'a', path: '/p' }, '~/netz/a');
    s = setTarget(s, { kind: 'smb', host: 'nas', share: 'F' }, '~/netz/f');
    s = setMountBase(s, '~/netz');
    assert.equal(resolveMountTarget(s, { kind: 'ssh', alias: 'a', path: '/p' }, '/home/u'), undefined);
    assert.equal(smbLinkTargets(s, '/home/u').size, 0);
    assert.deepEqual(findTarget(s, { kind: 'ssh', alias: 'a', path: '/p' }), { target: '~/netz/a', shared: false });
    assert.deepEqual(targetsView(s, '/home/u').map((t) => t.invalid), [true, true]);
    assert.deepEqual(targetsView(setMountBase(s, '~/mnt'), '/home/u').map((t) => t.invalid), [undefined, undefined]);
  });
});

describe('renameSshAlias', () => {
  function build() {
    let s = createGroup(emptyState(), 'G');
    s = createGroup(s, 'H');
    s = setHostGroup(s, 'alt', 'G');
    s = addSmbServer(s, { host: 'alt', group: 'H' });
    s = applyLayout(s, [{ name: 'G', hosts: ['alt', 'x'] }, { name: 'H', hosts: [smbKey('alt')] }], ['alt', 'x', smbKey('alt')]);
    s = setFavoriteLevel(s, { kind: 'ssh', alias: 'alt' }, 1);
    s = setFavoriteLevel(s, { kind: 'ssh', alias: 'alt', path: '/srv' }, 2);
    s = setFavoriteLevel(s, { kind: 'smb', host: 'alt' }, 1);
    s = setPersistent(s, { kind: 'ssh', alias: 'alt' }, true);
    s = recordRecent(s, { kind: 'ssh', alias: 'alt', path: '/srv' }, '2026-12-01T10:00:00.000Z');
    s = recordRecent(s, { kind: 'smb', host: 'alt', share: 'F' }, '2026-12-01T11:00:00.000Z');
    s = setTarget(s, { kind: 'ssh', alias: 'alt', path: '/srv' }, '~/mnt/srv', { shared: true });
    s = setPasswordFlag(s, passwordKey('ssh', 'alt'), true);
    s = setPasswordFlag(s, passwordKey('smb', 'alt'), true);
    return s;
  }

  it('benennt den Alias überall um und lässt SMB-Einträge unberührt', () => {
    const before = build();
    const s = renameSshAlias(before, 'ALT', 'neu');
    assert.equal(findKey(s.hostGroup, 'alt'), undefined);
    assert.equal(s.hostGroup.neu, 'G');
    assert.equal(s.hostGroup[smbKey('alt')], 'H');
    assert.deepEqual(s.order.G, ['neu', 'x']);
    assert.deepEqual(s.order.H, [smbKey('alt')]);
    assert.deepEqual(s.groups, before.groups);
    assert.deepEqual(s.favorites.map((f) => [f.kind, f.alias ?? f.host, f.path, f.level]), [
      ['ssh', 'neu', undefined, 1],
      ['ssh', 'neu', '/srv', 2],
      ['smb', 'alt', undefined, 1]
    ]);
    assert.deepEqual(s.persistent, [{ kind: 'ssh', alias: 'neu' }]);
    assert.deepEqual(s.recent.map((r) => [r.kind, r.alias ?? r.host, r.path ?? r.share, r.at]), [
      ['smb', 'alt', 'F', '2026-12-01T11:00:00.000Z'],
      ['ssh', 'neu', '/srv', '2026-12-01T10:00:00.000Z']
    ]);
    assert.deepEqual(s.targets, [{ kind: 'ssh', alias: 'neu', path: '/srv', target: '~/mnt/srv', shared: true }]);
    assert.equal(hasPasswordFlag(s, passwordKey('ssh', 'neu')), true);
    assert.equal(hasPasswordFlag(s, passwordKey('ssh', 'alt')), false);
    assert.equal(hasPasswordFlag(s, passwordKey('smb', 'alt')), true);
    assert.deepEqual(s.smb, before.smb);
  });

  it('erlaubt den gleichen Alias in anderer Schreibweise', () => {
    const s = renameSshAlias(build(), 'alt', 'ALT');
    assert.equal(s.hostGroup.ALT, 'G');
    assert.equal(Object.keys(s.hostGroup).filter((k) => k.toLowerCase() === 'alt').length, 1);
    assert.deepEqual(s.order.G, ['ALT', 'x']);
    assert.equal(s.persistent[0].alias, 'ALT');
    assert.equal(hasPasswordFlag(s, 'alt'), true);
  });

  function findKey(obj, k) {
    return Object.keys(obj).find((x) => x === k);
  }
});

describe('editSmbServer', () => {
  function build() {
    let s = createGroup(emptyState(), 'H');
    s = addSmbServer(s, { host: 'nas', user: 'u', domain: 'D', group: 'H' });
    s = addSmbServer(s, { host: 'andere' });
    s = setHostGroup(s, 'nas', 'H');
    s = applyLayout(s, [{ name: 'H', hosts: [smbKey('nas'), 'nas'] }], [smbKey('nas'), 'nas']);
    s = setFavoriteLevel(s, { kind: 'smb', host: 'nas', share: 'daten' }, 1);
    s = setFavoriteLevel(s, { kind: 'ssh', alias: 'nas' }, 1);
    s = setPersistent(s, { kind: 'smb', host: 'nas', share: 'daten' }, true);
    s = recordRecent(s, { kind: 'smb', host: 'nas', share: 'daten' }, '2026-12-01T10:00:00.000Z');
    s = setTarget(s, { kind: 'smb', host: 'nas', share: 'daten' }, '~/mnt/daten', { shared: false });
    s = setPasswordFlag(s, passwordKey('smb', 'nas'), true);
    s = setPasswordFlag(s, passwordKey('ssh', 'nas'), true);
    return s;
  }

  it('benennt den Host überall um und lässt den SSH-Alias gleichen Namens unberührt', () => {
    const s = editSmbServer(build(), 'NAS', { host: 'nas2', user: 'neu', domain: '' });
    assert.deepEqual(s.smb, [{ host: 'nas2', user: 'neu', domain: '' }, { host: 'andere', user: '', domain: '' }]);
    assert.equal(s.hostGroup[smbKey('nas2')], 'H');
    assert.equal(s.hostGroup[smbKey('nas')], undefined);
    assert.equal(s.hostGroup.nas, 'H');
    assert.deepEqual(s.order.H, [smbKey('nas2'), 'nas']);
    assert.deepEqual(s.favorites.map((f) => [f.kind, f.alias ?? f.host, f.share]), [
      ['smb', 'nas2', 'daten'],
      ['ssh', 'nas', undefined]
    ]);
    assert.deepEqual(s.persistent, [{ kind: 'smb', host: 'nas2', share: 'daten' }]);
    assert.deepEqual(s.recent.map((r) => [r.kind, r.host, r.share]), [['smb', 'nas2', 'daten']]);
    assert.deepEqual(s.targets.map((x) => [x.kind, x.host, x.share, x.target]), [['smb', 'nas2', 'daten', '~/mnt/daten']]);
    assert.equal(hasPasswordFlag(s, passwordKey('smb', 'nas2')), true);
    assert.equal(hasPasswordFlag(s, passwordKey('smb', 'nas')), false);
    assert.equal(hasPasswordFlag(s, passwordKey('ssh', 'nas')), true);
  });

  it('ändert nur Benutzer und Domain bei gleichem Host', () => {
    const s = editSmbServer(build(), 'nas', { host: 'nas', user: 'x', domain: 'Y' });
    assert.deepEqual(s.smb[0], { host: 'nas', user: 'x', domain: 'Y' });
    assert.equal(s.hostGroup[smbKey('nas')], 'H');
    assert.equal(hasPasswordFlag(s, passwordKey('smb', 'nas')), true);
  });

  it('nimmt eine reine Änderung der Schreibweise an', () => {
    const s = editSmbServer(build(), 'nas', { host: 'NAS', user: 'u', domain: 'D' });
    assert.equal(s.smb[0].host, 'NAS');
    assert.equal(s.hostGroup[smbKey('nas')], 'H');
    assert.equal(s.favorites[0].host, 'NAS');
  });

  it('meldet UNKNOWN_SERVER, INVALID und DUPLICATE', () => {
    const s = build();
    assert.throws(() => editSmbServer(s, 'fehlt', { host: 'x' }), { code: 'UNKNOWN_SERVER' });
    assert.throws(() => editSmbServer(s, 'nas', { host: 'bad host' }), { code: 'INVALID' });
    assert.throws(() => editSmbServer(s, 'nas', { host: 'nas', user: 'a\nb' }), { code: 'INVALID' });
    assert.throws(() => editSmbServer(s, 'nas', { host: 'ANDERE' }), { code: 'DUPLICATE' });
  });
});

describe('noRemote: VS Code Remote je Host', () => {
  const base = { seeded: true, groups: [], hostGroup: {}, favorites: [] };

  it('setRemoteEnabled schaltet aus und wieder ein (Alias klein, ohne Doppelte)', () => {
    const off = setRemoteEnabled(base, 'Web1', false);
    assert.deepEqual(off.noRemote, ['web1']);
    assert.deepEqual(setRemoteEnabled(off, 'WEB1', false).noRemote, ['web1']);
    assert.deepEqual(setRemoteEnabled(off, 'web1', true).noRemote, []);
  });

  it('normalisiert nur nicht leere Strings ohne smb:-Präfix', () => {
    const s = normalizeState({ noRemote: ['A', 'a', '', 5, 'smb:nas', 'b'] });
    assert.deepEqual(s.noRemote, ['a', 'b']);
    assert.deepEqual(normalizeState({}).noRemote, []);
  });

  it('pruneState entfernt unbekannte Aliase', () => {
    const s = setRemoteEnabled(setRemoteEnabled(base, 'web1', false), 'weg', false);
    assert.deepEqual(pruneState(s, ['web1']).noRemote, ['web1']);
    assert.deepEqual(pruneState(s, ['andere']).noRemote, []);
  });

  it('renameSshAlias zieht den Eintrag mit', () => {
    const s = setRemoteEnabled(base, 'web1', false);
    assert.deepEqual(renameSshAlias(s, 'web1', 'web2').noRemote, ['web2']);
    assert.deepEqual(renameSshAlias(s, 'other', 'x').noRemote, ['web1']);
  });

  it('buildView liefert remote je SSH-Host, SMB-Server bekommen kein Feld', () => {
    const s = setRemoteEnabled(base, 'web1', false);
    const smbHosts = [{ kind: 'smb-server', alias: 'smb:nas', host: 'nas', mounted: false, mountedCount: 0 }];
    const hosts = buildView([{ alias: 'Web1', sourceFile: 'c' }, { alias: 'web2', sourceFile: 'c' }], s, [], smbHosts).groups.flatMap((g) => g.hosts);
    const by = Object.fromEntries(hosts.map((h) => [h.alias, h]));
    assert.equal(by.Web1.remote, false);
    assert.equal(by.web2.remote, true);
    assert.equal('remote' in by['smb:nas'], false);
  });
});

describe('configOnly: Nur-Konfiguration-Hosts', () => {
  const base = { seeded: true, groups: [], hostGroup: {}, favorites: [] };

  it('normalisiert wie noRemote (klein, eindeutig, ohne smb:)', () => {
    const s = normalizeState({ configOnly: ['A', 'a', '', 5, 'smb:nas', 'b'], presetChecked: ['X', 'x', 'smb:y'] });
    assert.deepEqual(s.configOnly, ['a', 'b']);
    assert.deepEqual(s.presetChecked, ['x']);
    assert.deepEqual(normalizeState({}).configOnly, []);
    assert.deepEqual(normalizeState({}).presetChecked, []);
  });

  it('activePersistentCount zählt Einträge gekennzeichneter SSH-Hosts nicht mit', () => {
    const state = normalizeState({
      persistent: [{ kind: 'ssh', alias: 'A' }, { kind: 'ssh', alias: 'a', path: '/x' }, { kind: 'ssh', alias: 'b' }, { kind: 'smb', host: 'nas', share: 'f' }],
      configOnly: ['a']
    });
    assert.equal(activePersistentCount(state), 2);
    assert.equal(activePersistentCount({}), 0);
  });

  it('setConfigOnly/isConfigOnly setzen, entfernen und tragen presetChecked ein', () => {
    const on = setConfigOnly(base, 'GitHub.com', true);
    assert.deepEqual(on.configOnly, ['github.com']);
    assert.deepEqual(on.presetChecked, ['github.com']);
    assert.equal(isConfigOnly(on, 'github.COM'), true);
    assert.equal(isConfigOnly(base, 'github.com'), false);
    const off = setConfigOnly(on, 'github.com', false);
    assert.deepEqual(off.configOnly, []);
    assert.deepEqual(off.presetChecked, ['github.com']);
    assert.equal(isConfigOnly(off, 'github.com'), false);
  });

  it('isConfigOnlyCandidate: Alias, HostName und User', () => {
    assert.equal(isConfigOnlyCandidate({ alias: 'github.com' }), true);
    assert.equal(isConfigOnlyCandidate({ alias: 'gl', hostName: 'GitLab.com' }), true);
    assert.equal(isConfigOnlyCandidate({ alias: 'bb', hostName: 'bitbucket.org' }), true);
    assert.equal(isConfigOnlyCandidate({ alias: 'cb', hostName: 'codeberg.org' }), true);
    assert.equal(isConfigOnlyCandidate({ alias: 'x', hostName: 'h.example', user: 'GIT' }), true);
    assert.equal(isConfigOnlyCandidate({ alias: 'web1', hostName: 'h.example', user: 'root' }), false);
    assert.equal(isConfigOnlyCandidate({ alias: 'web1' }), false);
    // HostName vorhanden: der Alias allein zählt dann nicht
    assert.equal(isConfigOnlyCandidate({ alias: 'github.com', hostName: 'h.example' }), true);
  });

  it('presetConfigOnly wirkt einmalig, respektiert skip und merkt Nicht-Kandidaten', () => {
    const hosts = [{ alias: 'github.com' }, { alias: 'web1', hostName: 'h.example' }, { alias: 'Gitlab.com' }];
    const s1 = presetConfigOnly(base, hosts, { skip: (a) => a === 'Gitlab.com' });
    assert.deepEqual(s1.configOnly, ['github.com']);
    assert.deepEqual([...s1.presetChecked].sort(), ['github.com', 'web1']);
    assert.deepEqual(base.configOnly ?? [], []);
    // manuell ausschalten, zweiter Lauf setzt nicht wieder
    const s2 = setConfigOnly(s1, 'github.com', false);
    const s3 = presetConfigOnly(s2, hosts, { skip: (a) => a === 'Gitlab.com' });
    assert.deepEqual(s3.configOnly, []);
    assert.equal(JSON.stringify(s3), JSON.stringify(s2));
    // der übersprungene Host wird später erfasst
    assert.deepEqual(presetConfigOnly(s3, hosts).configOnly, ['gitlab.com']);
  });

  it('pruneState entfernt unbekannte Aliase', () => {
    const s = setConfigOnly(setConfigOnly(base, 'web1', true), 'weg', true);
    const p = pruneState(s, ['web1']);
    assert.deepEqual(p.configOnly, ['web1']);
    assert.deepEqual(p.presetChecked, ['web1']);
    assert.deepEqual(pruneState(s, ['andere']).configOnly, []);
  });

  it('renameSshAlias zieht beide Felder mit', () => {
    const s = setConfigOnly(base, 'web1', true);
    const r = renameSshAlias(s, 'web1', 'web2');
    assert.deepEqual(r.configOnly, ['web2']);
    assert.deepEqual(r.presetChecked, ['web2']);
    assert.deepEqual(renameSshAlias(s, 'other', 'x').configOnly, ['web1']);
  });

  it('buildView trennt gekennzeichnete Hosts, behält leere Gruppen und leert Favoriten', () => {
    let s = { ...base, groups: ['Git'], hostGroup: { 'github.com': 'Git' }, favorites: [{ kind: 'ssh', alias: 'github.com', path: '/x', level: 1 }], persistent: [{ kind: 'ssh', alias: 'github.com' }] };
    s = setConfigOnly(s, 'github.com', true);
    const hosts = [{ alias: 'web1', sourceFile: 'c' }, { alias: 'github.com', sourceFile: 'c' }, { alias: 'Aber', sourceFile: 'c' }];
    const s2 = setConfigOnly(s, 'Aber', true);
    const view = buildView(hosts, s2, []);
    assert.deepEqual(view.groups.map((g) => g.name), ['Git', '']);
    assert.deepEqual(view.groups[0].hosts, []);
    assert.deepEqual(view.groups[1].hosts.map((h) => h.alias), ['web1']);
    assert.equal(view.groups[1].hosts[0].configOnly, false);
    assert.deepEqual(view.configOnly.map((h) => h.alias), ['Aber', 'github.com']);
    const gh = view.configOnly[1];
    assert.equal(gh.configOnly, true);
    assert.equal(gh.kind, 'ssh');
    assert.equal(gh.group, 'Git');
    assert.deepEqual(gh.favorites, []);
    assert.deepEqual(gh.pinnedPaths, []);
    assert.deepEqual(gh.persistentPaths, []);
    assert.equal(gh.pinned, false);
    assert.equal(gh.persistent, false);
    assert.deepEqual(buildView(hosts, base, []).configOnly, []);
  });
});

describe('Einhängen bei Zugriff (onAccess)', () => {
  const folder = { kind: 'ssh', alias: 'a', path: '/p' };
  const host = { kind: 'ssh', alias: 'b' };
  const share = { kind: 'smb', host: 'nas', share: 'F' };
  const oa = (extra = {}) => ({ idleMinutes: 10, ...extra });

  it('normalisiert onAccess: nur SSH, nur mit shared, Minuten ganzzahlig 1–1440', () => {
    const t = (item) => normalizeTargets([item])[0];
    assert.deepEqual(t({ ...host, target: '~/b', shared: true, onAccess: oa() }), { ...host, target: '~/b', shared: true, onAccess: { idleMinutes: 10 } });
    assert.equal('onAccess' in t({ ...share, target: '~/f', shared: true, onAccess: oa() }), false);
    assert.equal('onAccess' in t({ ...host, target: '~/b', onAccess: oa() }), false);
    for (const bad of [0, 1441, 2.5, '10', null]) {
      assert.equal('onAccess' in t({ ...host, target: '~/b', shared: true, onAccess: { idleMinutes: bad } }), false, String(bad));
    }
    assert.equal('onAccess' in t({ ...host, target: '~/b', shared: true, onAccess: 'x' }), false);
    assert.equal(t({ ...host, target: '~/b', shared: true, onAccess: { idleMinutes: 1440 } }).onAccess.idleMinutes, 1440);
  });

  it('speichert followSymlinks nur bei genau true', () => {
    const get = (v) => normalizeTargets([{ ...host, target: '~/b', shared: true, onAccess: { idleMinutes: 5, followSymlinks: v } }])[0].onAccess;
    assert.deepEqual(get(true), { idleMinutes: 5, followSymlinks: true });
    for (const v of ['ja', 1, false, undefined, null]) assert.deepEqual(get(v), { idleMinutes: 5 });
  });

  it('setTarget mit onAccess setzt shared und entfernt ⚓ desselben Eintrags', () => {
    let s = setPersistent(emptyState(), host, true);
    s = setPersistent(s, folder, true);
    s = setTarget(s, host, '~/b', { onAccess: oa({ followSymlinks: true }) });
    assert.deepEqual(s.targets, [{ ...host, target: '~/b', shared: true, onAccess: { idleMinutes: 10, followSymlinks: true } }]);
    assert.deepEqual(s.persistent, [folder]);
  });

  it('setTarget: onAccess ohne Ziel oder bei SMB oder ungültig → INVALID', () => {
    assert.throws(() => setTarget(emptyState(), host, null, { onAccess: oa() }), { code: 'INVALID' });
    assert.throws(() => setTarget(emptyState(), share, '~/f', { onAccess: oa() }), { code: 'INVALID' });
    assert.throws(() => setTarget(emptyState(), host, '~/b', { onAccess: { idleMinutes: 0 } }), { code: 'INVALID' });
  });

  it('setPersistent(true) wirft CONFLICT bei onAccess, false und andere Einträge nicht', () => {
    const s = setTarget(emptyState(), host, '~/b', { onAccess: oa() });
    assert.throws(() => setPersistent(s, { ...host, alias: 'B' }, true), { code: 'CONFLICT', message: 'Wird bei Zugriff eingehängt.' });
    assert.deepEqual(setPersistent(s, host, false).persistent, []);
    assert.deepEqual(setPersistent(s, folder, true).persistent, [folder]);
    assert.deepEqual(setTarget(s, host, '~/b', { shared: true }).targets[0].onAccess, undefined);
  });

  it('resolveMountTarget, findOnAccess und targetsView liefern onAccess', () => {
    const s = setTarget(setTarget(emptyState(), host, '~/b', { onAccess: oa() }), folder, '~/x', { shared: true });
    assert.deepEqual(resolveMountTarget(s, host, '/home/u'), { path: '/home/u/b', shared: true, onAccess: { idleMinutes: 10, followSymlinks: false } });
    assert.equal(resolveMountTarget(s, folder, '/home/u').onAccess, undefined);
    assert.deepEqual(findOnAccess(s, { ...host, alias: 'B' }), { idleMinutes: 10, followSymlinks: false });
    assert.equal(findOnAccess(s, folder), null);
    assert.equal(findOnAccess(s, { kind: 'ssh', alias: 'zz' }), null);
    const view = targetsView(s, '/home/u');
    assert.deepEqual(view.find((t) => t.alias === 'b').onAccess, { idleMinutes: 10, followSymlinks: false });
    assert.equal(view.find((t) => t.alias === 'a').onAccess, null);
  });

  it('onAccessTargets und loginRunCount zählen ohne Nur-Konfiguration', () => {
    let s = setTarget(emptyState(), host, '~/b', { onAccess: oa({ followSymlinks: true }) });
    s = setTarget(s, folder, '~/x', { onAccess: oa({ idleMinutes: 3 }) });
    s = setTarget(s, { kind: 'ssh', alias: 'c' }, '~/c', { onAccess: oa() });
    s = setPersistent(s, { kind: 'ssh', alias: 'd' }, true);
    s = setConfigOnly(s, 'c', true);
    const list = onAccessTargets(s);
    assert.deepEqual(list.map((x) => [x.entry, x.target, x.idleMinutes, x.followSymlinks]), [
      [host, '~/b', 10, true],
      [folder, '~/x', 3, false]
    ]);
    assert.equal(loginRunCount(s), 3);
    assert.equal(loginRunCount({}), 0);
  });

  it('buildView trennt Host und Ordner bei onAccess und waiting; eingehängt kommt nur aus mounted', () => {
    const hosts = [{ alias: 'a', sourceFile: 'c' }, { alias: 'b', sourceFile: 'c' }];
    let s = setTarget(emptyState(), { kind: 'ssh', alias: 'a', path: '/p' }, '~/x', { onAccess: oa() });
    s = setTarget(s, { kind: 'ssh', alias: 'b' }, '~/b', { onAccess: oa() });
    const access = (e) => (e.alias === 'b' && e.path === undefined ? 'waiting' : e.path === '/p' ? 'mounted' : 'off');
    const mounted = [{ alias: 'a', remotePath: '/p', mountpoint: '/home/u/x', partial: true }];
    const [a, b] = buildView(hosts, s, mounted, [], { access }).groups[0].hosts;
    assert.deepEqual([a.onAccess, a.waiting, a.mounted, a.onAccessPaths, a.waitingPaths], [false, false, false, ['/p'], []]);
    assert.deepEqual([b.onAccess, b.waiting, b.mounted, b.onAccessPaths, b.waitingPaths], [true, true, false, [], []]);
    const access2 = (e) => (e.path === '/p' ? 'waiting' : 'off');
    const [a2] = buildView(hosts, s, [], [], { access: access2 }).groups[0].hosts;
    assert.deepEqual([a2.waiting, a2.waitingPaths], [false, ['/p']]);
    // Standard: alles aus; waiting nur für Einträge mit onAccess.
    const [a3] = buildView(hosts, s, []).groups[0].hosts;
    assert.deepEqual([a3.waiting, a3.waitingPaths], [false, []]);
    const [a4] = buildView(hosts, emptyState(), [], [], { access: () => 'waiting' }).groups[0].hosts;
    assert.deepEqual([a4.onAccess, a4.waiting, a4.waitingPaths, a4.onAccessPaths], [false, false, [], []]);
  });
});
