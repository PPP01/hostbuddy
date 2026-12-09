import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIONS,
  GROUP_ZONE,
  HOST_ZONE,
  UNGROUPED_ID,
  layoutFromGroups,
  layoutRequest,
  sameLayout,
  CODE_MODES,
  DEFAULT_SETTINGS,
  GENERIC_AUTH_MESSAGE,
  aliasKey,
  endpointLabel,
  findHostInGroups,
  homeDir,
  tildePath,
  homeRelative,
  isFavoritePath,
  isKeyboardTriggered,
  friendlyError,
  loginErrorText,
  needsLogin,
  orderedCodeModes,
  failureApplies,
  folderErrorApplies,
  resolveTheme,
  sameAlias,
  smbAlias,
  parseSmbAlias,
  smbEntries,
  findEntry,
  resolveSelection,
  selectionMark,
  smbServerRows,
  smbBrowserOpenByDefault,
  smbPanelSections,
  hostPanelSections,
  mountedItems,
  RECENT_LIMITS,
  entryAlias,
  entryFromAlias,
  withFavorites,
  entryKey,
  markState,
  markAction,
  MARK_LEVELS,
  smbShareHost,
  resolveEntries,
  matchesQuery,
  smbShareNames,
  filterGroups,
  filterConfigOnly,
  PINNED_ZONE,
  favoriteItems,
  reorderFavorites,
  TABS,
  initialTab,
  overviewTiles,
  overviewStatus,
  pinnedNotMounted,
  targetMenuItems,
  targetManageItems,
  targetChangeBlocked,
  recentMenuExtra,
  mutateAndRefresh,
  configLocked,
  persistAction,
  rowTarget,
  defaultMountPath,
  canSetTarget,
  targetInfo,
  onAccessBlock,
  mountResultText,
  fieldError,
  targetDialogCheck
} from '../ui/src/lib/viewModel.js';
import { KIND, kindOf, mountTarget } from '../ui/src/lib/mountTarget.js';
import { buildSmbView } from '../server/smb.js';
import { entryKey as serverEntryKey } from '../server/state.js';

const groups = [
  { name: 'G1', collapsed: false, hosts: [{ alias: 'zeta', mounted: true, group: 'G1' }] },
  { name: 'G2', collapsed: false, hosts: [{ alias: 'Alpha', mounted: true, group: 'G2' }] },
  {
    name: 'G3',
    collapsed: true,
    hosts: [
      { alias: 'alpha', mounted: true, group: 'G3' },
      { alias: 'beta', mounted: false, group: 'G3' }
    ]
  }
];

describe('viewModel', () => {
  it('endpointLabel', () => {
    assert.equal(endpointLabel({ alias: 'a', user: 'u', hostName: 'h', port: 2222 }), 'u@h:2222');
    assert.equal(endpointLabel({ alias: 'a' }), 'a');
    assert.equal(endpointLabel({ alias: 'a', user: 'u', port: 2222 }), 'u@a:2222');
    assert.equal(endpointLabel({ alias: 'a', hostName: 'h', port: 22 }), 'h');
  });

  it('sameAlias', () => {
    assert.equal(sameAlias('Alpha', 'alpha'), true);
    assert.equal(sameAlias('', ''), false);
    assert.equal(sameAlias('a', ''), false);
    assert.equal(sameAlias(undefined, 'a'), false);
    assert.equal(sameAlias(1, 1), false);
  });

  it('aliasKey', () => {
    assert.equal(aliasKey('AlPha'), 'alpha');
  });

  it('Host-Aktionen (mountTarget(...).actions)', () => {
    assert.deepEqual(mountTarget({ mounted: true }).actions, ['code', 'files', 'remote', 'terminal', 'unmount', 'password']);
    assert.deepEqual(mountTarget({ mounted: false }).actions, ['remote', 'terminal', 'mount', 'password']);
  });

  it('ACTIONS', () => {
    assert.deepEqual(Object.keys(ACTIONS), ['code', 'files', 'remote', 'terminal', 'unmount', 'mount', 'password']);
    assert.equal(ACTIONS.unmount.icon, 'unmount');
    assert.equal(ACTIONS.mount.title, 'Einhängen');
    assert.deepEqual(ACTIONS.terminal, { icon: 'terminal', label: 'Terminal', title: 'Terminal öffnen' });
    assert.equal(ACTIONS.password.label, 'Passwort …');
  });

  it('DEFAULT_SETTINGS hat genau die vier Schlüssel', () => {
    assert.deepEqual(Object.keys(DEFAULT_SETTINGS), ['theme', 'codeOpen', 'recentLimit', 'tray']);
    assert.deepEqual(DEFAULT_SETTINGS.tray.map((e) => e.id), ['mounted', 'pinned', 'all']);
    assert.deepEqual(RECENT_LIMITS, [5, 10, 15, 20]);
  });

  it('orderedCodeModes setzt den Standard nach vorn', () => {
    assert.deepEqual(CODE_MODES.map((m) => m.value), ['replace', 'add', 'new']);
    assert.deepEqual(orderedCodeModes('add').map((m) => m.value), ['add', 'replace', 'new']);
    assert.deepEqual(orderedCodeModes('new').map((m) => m.value), ['new', 'replace', 'add']);
    assert.deepEqual(orderedCodeModes('x'), CODE_MODES);
    assert.equal(CODE_MODES[0].label, 'Im HostBuddy-Fenster ersetzen');
    assert.equal(CODE_MODES[1].label, 'Zusätzlich ins HostBuddy-Fenster');
  });

  it('Aktions-Menüpunkte beschriften und rufen run mit dem Schlüssel', () => {
    const calls = [];
    const target = { kind: 'ssh', actions: ['code', 'terminal'], canPin: false, canPersist: false };
    const items = targetMenuItems(target, (k) => calls.push(k));
    assert.deepEqual(items.map((i) => i.type ?? i.label), ['Code', 'Terminal', 'separator', 'Ziel ändern …']);
    items[1].onSelect();
    assert.deepEqual(calls, ['terminal']);
  });

  it('isFavoritePath erkennt Favoriten exakt und toleriert fehlende Liste', () => {
    assert.equal(isFavoritePath({ favorites: ['/etc', '/srv'] }, '/srv'), true);
    assert.equal(isFavoritePath({ favorites: ['/etc', '/srv'] }, '/srv/app'), false);
    assert.equal(isFavoritePath({ favorites: [] }, '/srv'), false);
    assert.equal(isFavoritePath({}, '/srv'), false);
  });

  // Ordnerzustand aus mountTarget, in der Form des früheren folderMountState.
  const folderState = (host, path) => {
    const t = mountTarget(host, path);
    return { mounted: t.mounted, covered: t.covered, persistent: t.persistent, ...(t.mountLocation ? { mountpoint: t.mountLocation } : {}) };
  };

  it('Ordnerzustand unterscheidet eingehängt, abgedeckt und dauerhaft', () => {
    const host = {
      alias: 'fhem',
      mounted: false,
      mounts: [{ path: '/opt/fhem', mountpoint: '/m/fhem.opt-fhem' }],
      persistentPaths: ['/opt/fhem']
    };
    assert.deepEqual(folderState(host, '/opt/fhem'), {
      mounted: true, covered: false, persistent: true, mountpoint: '/m/fhem.opt-fhem'
    });
    assert.deepEqual(folderState(host, '/opt/fhem/conf'), { mounted: false, covered: true, persistent: false });
    assert.deepEqual(folderState(host, '/opt/fhemx'), { mounted: false, covered: false, persistent: false });
    assert.equal(folderState({ ...host, mounted: true }, '/etc').covered, true);
    assert.deepEqual(folderState({ alias: 'x', mounted: false }, '/a'), { mounted: false, covered: false, persistent: false });
  });

  it('Ordnerzustand von »/« ist der des ganzen Hosts', () => {
    const host = { alias: 'fhem', mounted: true, mountpoint: '/m/fhem', persistent: true, mounts: [] };
    assert.deepEqual(folderState(host, '/'), { mounted: true, covered: true, persistent: true, mountpoint: '/m/fhem' });
    assert.deepEqual(folderState({ alias: 'fhem', mounted: false }, '/'), { mounted: false, covered: false, persistent: false });
    assert.deepEqual(mountTarget(host, '/').actions, ['code', 'files', 'remote', 'terminal', 'unmount']);
    assert.deepEqual(mountTarget({ alias: 'fhem', mounted: false }, '/').actions, ['remote', 'terminal', 'mount']);
  });

  it('failureApplies: ein Fehler gilt, solange sein Mount (Host oder Ordner) noch besteht', () => {
    const host = { mounted: false, mounts: [{ path: '/opt/fhem', mountpoint: '/m/x' }] };
    assert.equal(failureApplies(host, { failedAction: '' }), true);
    assert.equal(failureApplies(host, { failedAction: 'unmount', failedPath: '/opt/fhem' }), true);
    assert.equal(failureApplies(host, { failedAction: 'unmount', failedPath: '/opt/weg' }), false);
    assert.equal(failureApplies(host, { failedAction: 'unmount', failedPath: '' }), false);
    assert.equal(failureApplies({ ...host, mounted: true }, { failedAction: 'unmount', failedPath: '' }), true);
  });

  it('folderErrorApplies: eine Teilmount-Zeile zeigt nur den Fehler ihres eigenen Ordners', () => {
    assert.equal(folderErrorApplies('/opt/fhem', { error: 'busy', failedPath: '/opt/fhem' }), true);
    assert.equal(folderErrorApplies('/opt/fhem', { error: 'busy', failedPath: '/opt/anders' }), false);
    assert.equal(folderErrorApplies('/opt/fhem', { error: 'Host-Fehler', failedPath: '' }), false);
    assert.equal(folderErrorApplies('/opt/fhem', { error: '', failedPath: '/opt/fhem' }), false);
  });

  it('Ordner-Aktionen: Einhängen/Aushängen und Dateien/Code nach Abdeckung', () => {
    const host = { alias: 'fhem', mounted: false, mounts: [{ path: '/opt/fhem', mountpoint: '/m/x' }] };
    assert.deepEqual(mountTarget({ alias: 'fhem', mounted: false }, '/opt/fhem').actions, ['remote', 'terminal', 'mount']);
    assert.deepEqual(mountTarget(host, '/opt/fhem').actions, ['code', 'files', 'remote', 'terminal', 'unmount']);
    assert.deepEqual(mountTarget(host, '/opt/fhem/conf').actions, ['code', 'files', 'remote', 'terminal', 'mount']);
    assert.deepEqual(mountTarget({ alias: 'fhem', mounted: true }, '/etc').actions, ['code', 'files', 'remote', 'terminal', 'mount']);
  });

  it('mountedItems führt Teilmounts als eigene Einträge mit eindeutigem key', () => {
    const fhem = {
      alias: 'fhem',
      mounted: true,
      mounts: [{ path: '/opt/b', mountpoint: '/m/fhem.opt-b' }, { path: '/opt/a', mountpoint: '/m/fhem.opt-a' }],
      persistentPaths: ['/opt/a']
    };
    const only = { alias: 'nur', mounted: false, mounts: [{ path: '/srv', mountpoint: '/m/nur.srv' }], persistentPaths: [] };
    const items = mountedItems([{ name: '', hosts: [fhem, only] }], []);
    assert.deepEqual(items.map((i) => i.key), ['fhem', 'fhem:/opt/a', 'fhem:/opt/b', 'nur:/srv']);
    const a = items.find((i) => i.key === 'fhem:/opt/a');
    assert.deepEqual(a, { key: 'fhem:/opt/a', host: fhem, path: '/opt/a' });
    const t = rowTarget(a);
    assert.equal(t.kind, 'ssh-folder');
    assert.equal(t.alias, 'fhem');
    assert.equal(t.path, '/opt/a');
    assert.equal(t.mounted, true);
    assert.equal(t.persistent, true);
    assert.equal(t.label, 'fhem: /opt/a');
    assert.equal(rowTarget(items.find((i) => i.key === 'nur:/srv')).label, 'nur: /srv');
    assert.equal(rowTarget(items.find((i) => i.key === 'fhem:/opt/b')).persistent, false);
  });

  it('eingehängte Hosts: einmal je Alias, sortiert', () => {
    const list = mountedItems(groups, []).map((r) => r.host);
    assert.deepEqual(list.map((h) => h.alias), ['Alpha', 'zeta']);
    assert.equal(list[0].group, 'G2');
  });

  it('findHostInGroups', () => {
    assert.equal(findHostInGroups(groups, 'ALPHA').alias, 'Alpha');
    assert.equal(findHostInGroups(groups, 'weg'), undefined);
    assert.equal(findHostInGroups(groups, ''), undefined);
  });

  it('resolveTheme', () => {
    assert.equal(resolveTheme('system', true), 'dark');
    assert.equal(resolveTheme('system', false), 'light');
    assert.equal(resolveTheme('light', true), 'light');
    assert.equal(resolveTheme('dark', false), 'dark');
  });
});

describe('isKeyboardTriggered', () => {
  it('erkennt Maus und Tastatur', () => {
    assert.equal(isKeyboardTriggered({ type: 'contextmenu', pointerType: 'mouse', button: 2, clientX: 120, clientY: 80 }), false);
    assert.equal(isKeyboardTriggered({ type: 'contextmenu', pointerType: '', button: 0, clientX: 40, clientY: 60 }), true);
    assert.equal(isKeyboardTriggered({ type: 'contextmenu', clientX: 0, clientY: 0 }), true);
    assert.equal(isKeyboardTriggered({ type: 'contextmenu', clientX: 30, clientY: 9, detail: 0 }), false);
    assert.equal(isKeyboardTriggered({ type: 'click', detail: 0, clientX: 0, clientY: 0 }), true);
    assert.equal(isKeyboardTriggered({ type: 'click', detail: 1, pointerType: 'mouse', clientX: 5, clientY: 5 }), false);
    assert.equal(isKeyboardTriggered({ type: 'click', pointerType: '', detail: 0, clientX: 5, clientY: 5 }), true);
  });
});

const PH = 'id:dnd-shadow-placeholder-0000';

describe('Anordnungslogik', () => {
  const view = [
    { name: 'G1', collapsed: true, hosts: [{ alias: 'a' }, { alias: 'b' }] },
    { name: '', collapsed: false, hosts: [{ alias: 'c' }] },
    { name: 'G2', collapsed: false, hosts: [] }
  ];

  it('Zonen und IDs', () => {
    assert.equal(GROUP_ZONE, 'group');
    assert.equal(HOST_ZONE, 'host');
    assert.equal(UNGROUPED_ID, 'ungrouped');
  });

  it('layoutFromGroups: Reihenfolge, IDs, Ohne Gruppe am Ende', () => {
    const l = layoutFromGroups(view, { includeUngrouped: true });
    assert.deepEqual(l.map((g) => [g.id, g.name, g.collapsed]), [
      ['g:G1', 'G1', true],
      ['g:G2', 'G2', false],
      [UNGROUPED_ID, '', false]
    ]);
    assert.deepEqual(l[0].hosts.map((h) => h.id), ['h:a', 'h:b']);
    assert.equal(l[0].hosts[0].host, view[0].hosts[0]);
    assert.deepEqual(l[2].hosts.map((h) => h.id), ['h:c']);
  });

  it('layoutFromGroups: leere Gruppe Ohne Gruppe bei includeUngrouped', () => {
    const l = layoutFromGroups([view[0]], { includeUngrouped: true });
    assert.deepEqual(l.map((g) => g.id), ['g:G1', UNGROUPED_ID]);
    assert.deepEqual(l[1].hosts, []);
    assert.equal(l[1].name, '');
    const o = layoutFromGroups([view[0]], { includeUngrouped: false });
    assert.deepEqual(o.map((g) => g.id), ['g:G1']);
  });

  it('layoutRequest: Array, Platzhalter weg, Doppelte einmal, Ohne Gruppe am Ende', () => {
    const layout = [
      { id: UNGROUPED_ID, name: '', hosts: [{ id: 'h:x' }, { id: PH }] },
      { id: PH, name: 'weg', hosts: [{ id: 'h:q' }] },
      { id: 'g:G1', name: 'G1', hosts: [{ id: 'h:a' }, { id: PH }, { id: 'h:b' }] },
      { id: 'g:G2', name: 'G2', hosts: [{ id: 'h:a' }, { id: 'h:y' }] }
    ];
    const r = layoutRequest(layout);
    assert.ok(Array.isArray(r));
    assert.deepEqual(r, [
      { name: 'G1', hosts: ['a', 'b'] },
      { name: 'G2', hosts: ['y'] },
      { name: '', hosts: ['x'] }
    ]);
  });

  it('IDs kollisionsfrei: ungrouped, __ungrouped__, Platzhalter-Alias', () => {
    const l = layoutFromGroups(
      [
        { name: 'ungrouped', hosts: [{ alias: PH }] },
        { name: '__ungrouped__', hosts: [] }
      ],
      { includeUngrouped: true }
    );
    assert.equal(new Set(l.map((g) => g.id)).size, 3);
    assert.equal(l[2].id, UNGROUPED_ID);
    assert.deepEqual(layoutRequest(l), [
      { name: 'ungrouped', hosts: [PH] },
      { name: '__ungrouped__', hosts: [] },
      { name: '', hosts: [] }
    ]);
  });

  it('sameLayout', () => {
    const a = layoutFromGroups(view, { includeUngrouped: true });
    const b = layoutFromGroups(view, { includeUngrouped: true });
    assert.equal(sameLayout(a, b), true);
    const c = structuredClone(b);
    c[0].hosts[1].id = 'h:z';
    assert.equal(sameLayout(a, c), false);
    assert.equal(sameLayout(a, [b[1], b[0], b[2]]), false);
    const d = structuredClone(b);
    d[0].hosts.splice(1, 0, { id: PH });
    d.splice(1, 0, { id: PH, name: '', hosts: [] });
    assert.equal(sameLayout(a, d), true);
  });
});

describe('SMB-Helfer', () => {
  it('needsLogin erkennt AUTH_REQUIRED und AUTH_FAILED', () => {
    assert.equal(needsLogin({ code: 'AUTH_REQUIRED' }), true);
    assert.equal(needsLogin({ code: 'AUTH_FAILED' }), true);
    assert.equal(needsLogin({ code: 'TIMEOUT' }), false);
    assert.equal(needsLogin(null), false);
  });

  it('loginErrorText liefert leer für generische AUTH_REQUIRED-Meldung und die Meldung sonst', () => {
    assert.equal(loginErrorText({ code: 'AUTH_REQUIRED', message: GENERIC_AUTH_MESSAGE }), '');
    assert.equal(loginErrorText({ code: 'AUTH_FAILED', message: 'Passwort falsch' }), 'Passwort falsch');
    assert.equal(loginErrorText({ code: 'AUTH_REQUIRED', message: 'Schlüsselbund nicht erreichbar.' }), 'Schlüsselbund nicht erreichbar.');
    assert.equal(loginErrorText(null), '');
    assert.equal(loginErrorText({}), '');
    assert.equal(loginErrorText({ message: '' }), '');
  });
});

describe('SMB-Pseudo-Hosts', () => {
  const smb = [
    { host: 'nas', user: 'max', domain: '', shares: [{ name: 'Filme', mounted: true, mountpoint: '/g/a' }, { name: 'Musik', mounted: false }] }
  ];

  it('smbAlias und parseSmbAlias', () => {
    assert.equal(smbAlias('nas', 'Meine Fotos'), 'nas/Meine Fotos');
    assert.deepEqual(parseSmbAlias('nas/Meine Fotos'), { host: 'nas', share: 'Meine Fotos' });
    assert.equal(parseSmbAlias('docker1'), null);
    assert.equal(parseSmbAlias('/x'), null);
    assert.equal(parseSmbAlias('x/'), null);
    assert.equal(parseSmbAlias(5), null);
  });

  it('smbEntries bildet Freigaben als Pseudo-Hosts ab', () => {
    const entries = smbEntries(smb);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].server, smb[0]);
    assert.equal(entries[0].hosts.length, 2);
    assert.deepEqual(entries[0].hosts[0], {
      kind: 'smb', alias: 'nas/Filme', host: 'nas', share: 'Filme',
      hostName: 'nas', user: 'max', mounted: true, mountpoint: '/g/a', linkPath: undefined, favorite: false, pinned: false, persistent: false
    });
    assert.equal(entries[0].hosts[1].alias, 'nas/Musik');
    const anon = smbEntries([{ host: 'nas', user: '', shares: [{ name: 'A', mounted: false }] }]);
    assert.equal(anon[0].hosts[0].user, undefined);
  });

  it('hostActions und endpointLabel kennen SMB', () => {
    const [{ hosts }] = smbEntries(smb);
    assert.deepEqual(mountTarget(hosts[0]).actions, ['code', 'files', 'unmount']);
    assert.deepEqual(mountTarget(hosts[1]).actions, ['mount']);
    assert.equal(endpointLabel(hosts[0]), 'max@nas');
    const anon = smbEntries([{ host: 'nas', shares: [{ name: 'A' }] }]);
    assert.equal(endpointLabel(anon[0].hosts[0]), 'nas');
    assert.deepEqual(mountTarget({ alias: 'a', mounted: true }).actions, ['code', 'files', 'remote', 'terminal', 'unmount', 'password']);
  });

  it('findEntry findet SSH- und SMB-Hosts', () => {
    const ssh = [{ name: '', hosts: [{ alias: 'b', mounted: true }] }];
    const entries = smbEntries(smb);
    assert.equal(findEntry(ssh, entries, 'b').alias, 'b');
    assert.equal(findEntry(ssh, entries, 'NAS/filme').alias, 'nas/Filme');
    assert.equal(findEntry(ssh, entries, 'x'), undefined);
  });
});

describe('SMB-Server als Einträge', () => {
  const server = { kind: 'smb-server', alias: 'smb:nas', host: 'nas', user: 'max', mounted: true, mountedCount: 1 };
  const data = [{ host: 'nas', user: 'max', favorites: ['Musik'], pinnedShares: ['Musik'], shares: [{ name: 'Filme', mounted: true, mountpoint: '/m/Filme' }, { name: 'Musik', mounted: false }] }];

  it('kindOf und Aktionen', () => {
    assert.equal(kindOf(server), KIND.SMB_SERVER);
    assert.notEqual(kindOf({ kind: 'smb' }), KIND.SMB_SERVER);
    assert.notEqual(kindOf(undefined), KIND.SMB_SERVER);
    assert.deepEqual(mountTarget({ kind: 'smb-server' }).actions, ['password']);
    assert.deepEqual(mountTarget({ kind: 'smb', mounted: false }).actions, ['mount']);
    assert.equal(parseSmbAlias('smb:nas'), null);
  });

  it('smbServerRows: Favoriten und Eingehängte', () => {
    const rows = smbServerRows(server, data);
    assert.deepEqual(rows.map((r) => [r.name, r.mounted, r.favorite]), [['Musik', false, true], ['Filme', true, false]]);
    assert.equal(rows[1].host.alias, 'nas/Filme');
    assert.equal(rows[1].host.kind, 'smb');
    assert.deepEqual(rows.map((r) => [r.host.favorite, r.host.pinned]), [[true, true], [false, false]]);
    assert.equal(rows[1].host.mountpoint, '/m/Filme');
  });

  it('smbServerRows mit allen geladenen Freigaben, Waisen-Favorit und Schreibweise', () => {
    const more = [{ host: 'nas', favorites: ['Musik'], shares: [{ name: 'Filme', mounted: true }, { name: 'Musik', mounted: false }, { name: 'Zeug', mounted: false }] }];
    assert.deepEqual(smbServerRows(server, more).map((r) => r.name), ['Musik', 'Filme', 'Zeug']);
    const rows = smbServerRows(server, [{ host: 'nas', favorites: ['Weg'], shares: [] }]);
    assert.deepEqual(rows.map((r) => [r.name, r.mounted, r.favorite]), [['Weg', false, true]]);
    const dup = smbServerRows(server, [{ ...data[0], favorites: ['filme'] }]);
    assert.equal(dup.filter((r) => r.name.toLowerCase() === 'filme').length, 1);
    assert.equal(dup.find((r) => r.name.toLowerCase() === 'filme').name, 'filme');
    assert.equal(dup.find((r) => r.name.toLowerCase() === 'filme').favorite, true);
  });

  it('smbServerRows ohne Serverdaten liefert keine Zeilen', () => {
    assert.deepEqual(smbServerRows(server, []), []);
  });

  it('smbServerRows ordnet Favoriten in der Reihenfolge von favorites (alphabetisch aus withFavorites)', () => {
    const d = [{ host: 'nas', favorites: ['alpha', 'Zeta'], shares: [{ name: 'Alpha', mounted: false }, { name: 'Zeta', mounted: true }, { name: 'Mid', mounted: true }] }];
    const rows = smbServerRows(server, d);
    assert.deepEqual(rows.map((r) => r.name), ['alpha', 'Zeta', 'Mid']);
    assert.deepEqual(rows.map((r) => r.favorite), [true, true, false]);
  });

  it('smbBrowserOpenByDefault', () => {
    assert.equal(smbBrowserOpenByDefault({ host: 'nas', mountedCount: 0 }, [{ host: 'nas', favorites: [] }]), true);
    assert.equal(smbBrowserOpenByDefault({ host: 'nas', mountedCount: 0 }, [{ host: 'NAS', favorites: ['A'] }]), false);
    assert.equal(smbBrowserOpenByDefault({ host: 'nas', mountedCount: 1 }, [{ host: 'nas', favorites: [] }]), false);
    assert.equal(smbBrowserOpenByDefault({ host: 'nas', mountedCount: 0 }, []), true);
  });

  it('mountedItems: je eingehängte Freigabe eine Zeile, nie der SMB-Server selbst', () => {
    const g = [{ name: '', hosts: [{ alias: 'b', mounted: true }, { alias: 'a', mounted: false }, { ...server, mountedCount: 2 }, { ...server, alias: 'smb:leer', host: 'leer', mounted: false, mountedCount: 0 }] }];
    const smb2 = [{ host: 'nas', shares: [{ name: 'Filme', mounted: true }, { name: 'KVM', mounted: true }, { name: 'Musik', mounted: false }] }];
    const items = mountedItems(g, smb2);
    assert.deepEqual(items.map((r) => r.host.alias), ['b', 'nas/Filme', 'nas/KVM']);
    assert.ok(items.every((r) => kindOf(r.host) !== KIND.SMB_SERVER));
    assert.ok(items.every((r) => !('label' in r)), 'keine Sammelzeile mit eigener Beschriftung');
    const two = [{ host: 'nas1', shares: [{ name: 'Filme', mounted: true }] }, { host: 'nas2', shares: [{ name: 'Filme', mounted: true }] }];
    assert.deepEqual(mountedItems([], two).map((r) => r.host.alias), ['nas1/Filme', 'nas2/Filme']);
  });

  it('hostPanelSections: eingehängte Ordner ohne Stern stehen unter »Eingehängt«, jeder Ordner genau einmal (#3)', () => {
    const host = {
      alias: 'fhem',
      favorites: ['/opt/fhem', '/var/log'],
      mounts: [{ path: '/etc', mountpoint: '/m/1' }, { path: '/opt/fhem', mountpoint: '/m/2' }]
    };
    assert.deepEqual(hostPanelSections(host), { favorites: ['/opt/fhem', '/var/log'], mounted: ['/etc'] });
  });

  it('hostPanelSections: ohne Favoriten und Mounts leer', () => {
    assert.deepEqual(hostPanelSections({ alias: 'x' }), { favorites: [], mounted: [] });
  });

  it('smbPanelSections: jede Freigabe genau in Favoriten, Eingehängt oder Freigaben', () => {
    const fm = { name: 'FM', favorite: true, mounted: true };
    const mo = { name: 'MO', favorite: false, mounted: true };
    const sh = { name: 'SH', favorite: false, mounted: false };
    const fo = { name: 'FO', favorite: true, mounted: false };
    const rows = [fm, mo, sh, fo];
    const sec = smbPanelSections(rows);
    assert.deepEqual(sec.favorites, [fm, fo]);
    assert.deepEqual(sec.mounted, [mo]);
    assert.deepEqual(sec.shares, [sh]);
    const all = [...sec.favorites, ...sec.mounted, ...sec.shares];
    assert.equal(all.length, rows.length);
    assert.deepEqual(new Set(all), new Set(rows));
  });

  it('Aktionen enthalten password für SSH-Hosts und SMB-Server, nicht für Freigaben', () => {
    // SSH-Hosts: password wird angehängt
    assert.deepEqual(mountTarget({ mounted: false }).actions, ['remote', 'terminal', 'mount', 'password']);
    assert.deepEqual(mountTarget({ mounted: true }).actions, ['code', 'files', 'remote', 'terminal', 'unmount', 'password']);
    // SMB-Server: nur password
    assert.deepEqual(mountTarget({ kind: 'smb-server' }).actions, ['password']);
    // SMB-Freigaben: unverändert
    assert.deepEqual(mountTarget({ kind: 'smb', mounted: false }).actions, ['mount']);
    assert.deepEqual(mountTarget({ kind: 'smb', mounted: true }).actions, ['code', 'files', 'unmount']);
  });

  it('smbEntries übernimmt hasPassword und linkPath aus buildSmbView', () => {
    // buildSmbView liefert linkPath, wenn es im mounted-Array vorhanden ist
    const view = buildSmbView(
      [{ host: 'nas', user: '', domain: '', favorites: [] }],
      [
        { host: 'nas', share: 'Filme', mountpoint: '/m/Filme', linkPath: '~/mnt/nas-Filme' },
        { host: 'nas', share: 'Musik', mountpoint: '/m/Musik' }
      ],
      () => [], () => false, () => true
    );
    // linkPath muss im Ergebnis von buildSmbView stehen
    const filme = view.servers[0].shares.find((s) => s.name === 'Filme');
    const musik = view.servers[0].shares.find((s) => s.name === 'Musik');
    assert.equal(filme.linkPath, '~/mnt/nas-Filme');
    assert.ok(!('linkPath' in musik), 'Musik darf kein linkPath haben');

    // smbEntries reicht linkPath weiter
    const entries = smbEntries(view.servers.map((s) => ({ ...s, shares: s.shares ?? [] })));
    assert.equal(entries[0].hosts[0].linkPath, '~/mnt/nas-Filme');
    assert.equal(entries[0].hosts[1].linkPath, undefined);
    assert.equal(entries[0].server.hasPassword, true);
  });
});

describe('Favoriten, Verlauf und Filter in der Ansicht', () => {
  const nas = { host: 'nas', user: 'max', favorites: ['Filme'], shares: [{ name: 'Filme', mounted: true, mountpoint: '/m/F' }, { name: 'Musik', mounted: false }] };

  it('entryAlias und entryFromAlias', () => {
    assert.equal(entryAlias({ kind: 'ssh', alias: 'a' }), 'a');
    assert.equal(entryAlias({ kind: 'smb', host: 'nas', share: 'Filme' }), 'nas/Filme');
    assert.deepEqual(entryFromAlias('nas/Filme'), { kind: 'smb', host: 'nas', share: 'Filme' });
    assert.deepEqual(entryFromAlias('docker1'), { kind: 'ssh', alias: 'docker1' });
    assert.deepEqual(entryFromAlias('docker1', '/etc'), { kind: 'ssh', alias: 'docker1', path: '/etc' });
    assert.deepEqual(entryFromAlias('nas/Filme', '/x'), { kind: 'smb', host: 'nas', share: 'Filme' });
    assert.deepEqual(entryFromAlias('smb:nas'), { kind: 'smb', host: 'nas' });
    assert.equal(entryAlias({ kind: 'smb', host: 'nas' }), 'smb:nas');
  });

  it('entryKey: gleiche Schlüssel wie der Server', () => {
    const entries = [
      { kind: 'ssh', alias: 'Fhem' },
      { kind: 'ssh', alias: 'Fhem', path: '/Opt' },
      { kind: 'smb', host: 'NAS' },
      { kind: 'smb', host: 'NAS', share: 'Filme' }
    ];
    for (const entry of entries) assert.equal(entryKey(entry), serverEntryKey(entry), JSON.stringify(entry));
  });

  it('withFavorites trennt Favoriten und gepinnte Freigaben, alphabetisch', () => {
    const favorites = [
      { kind: 'smb', host: 'nas', share: 'Zeug', level: 1 },
      { kind: 'ssh', alias: 'x', level: 1 },
      { kind: 'smb', host: 'NAS', share: 'Filme', level: 2 },
      { kind: 'smb', host: 'nas', level: 1 }
    ];
    const out = withFavorites([{ host: 'nas', shares: [] }, { host: 'andere', shares: [] }], favorites);
    assert.deepEqual(out[0].favorites, ['Filme', 'Zeug']);
    assert.deepEqual(out[0].pinnedShares, ['Zeug']);
    assert.deepEqual([out[1].favorites, out[1].pinnedShares], [[], []]);
  });

  it('withFavorites ergänzt persistentShares, smbShareHost setzt persistent', () => {
    const persistent = [
      { kind: 'smb', host: 'NAS', share: 'filme' },
      { kind: 'ssh', alias: 'x' },
      { kind: 'smb', host: 'andere', share: 'Z' }
    ];
    const out = withFavorites([{ host: 'nas', shares: [] }, { host: 'leer', shares: [] }], [], persistent);
    assert.deepEqual(out[0].persistentShares, ['filme']);
    assert.deepEqual(out[1].persistentShares, []);
    // Ohne dritten Parameter: leere Liste
    assert.deepEqual(withFavorites([{ host: 'nas', shares: [] }], [])[0].persistentShares, []);
    // Groß-/Kleinschreibung des Freigabenamens egal
    assert.equal(smbShareHost(out[0], 'Filme').persistent, true);
    assert.equal(smbShareHost(out[0], 'Musik').persistent, false);
    assert.equal(smbShareHost({ host: 'nas', shares: [] }, 'Filme').persistent, false);
    const [{ hosts }] = smbEntries([{ host: 'nas', favorites: ['Alt'], persistentShares: ['Alt'], shares: [{ name: 'Filme', mounted: true }] }]);
    assert.deepEqual(hosts.map((h) => [h.alias, h.persistent]), [['nas/Filme', false], ['nas/Alt', true]]);
  });

  it('smbEntries enthält nicht geladene Favoriten', () => {
    const [{ hosts }] = smbEntries([{ host: 'nas', favorites: ['Alt'], shares: [{ name: 'Filme', mounted: true }] }]);
    assert.deepEqual(hosts.map((h) => [h.alias, h.mounted, h.favorite, h.pinned]), [['nas/Filme', true, false, false], ['nas/Alt', false, true, false]]);
  });

  it('findEntry findet Verlaufs-Freigabe ohne geladene Liste', () => {
    const servers = [{ host: 'nas', user: 'max', favorites: [], shares: [] }];
    const host = findEntry([], smbEntries(servers), 'nas/Alt');
    assert.equal(host.alias, 'nas/Alt');
    assert.equal(host.mounted, false);
    assert.equal(host.favorite, false);
    assert.equal(host.pinned, false);
    assert.equal(findEntry([], smbEntries(servers), 'fremd/Alt'), undefined);
  });

  it('resolveEntries', () => {
    const g = [{ name: '', hosts: [{ alias: 'docker1', kind: 'ssh' }, { alias: 'smb:nas', kind: 'smb-server', host: 'nas' }] }];
    const servers = [{ ...nas }];
    const entries = [
      { kind: 'ssh', alias: 'DOCKER1' },
      { kind: 'smb', host: 'nas', share: 'filme' },
      { kind: 'smb', host: 'nas', share: 'Ohne' },
      { kind: 'ssh', alias: 'smb:nas' },
      { kind: 'ssh', alias: 'weg' },
      { kind: 'smb', host: 'fremd', share: 'X' }
    ];
    const out = resolveEntries(entries, g, servers);
    assert.deepEqual(out.map((r) => r.host.alias), ['docker1', 'nas/filme', 'nas/Ohne']);
    assert.deepEqual(out.map((r) => r.path), [undefined, undefined, undefined]);
    assert.equal(out[1].host.mounted, true);
    assert.equal(out[1].host.mountpoint, '/m/F');
    assert.equal(out[2].host.mounted, false);
    assert.equal(out[0].entry, entries[0]);
  });

  it('favoriteItems: zwei Ordner desselben Hosts haben verschiedene IDs, SMB-Server wird aufgelöst', () => {
    const fhem = { alias: 'fhem', kind: 'ssh' };
    const nasServer = { alias: 'smb:nas', kind: 'smb-server', host: 'nas' };
    const g = [{ name: '', hosts: [fhem, nasServer] }];
    const entries = [
      { kind: 'ssh', alias: 'fhem', path: '/a', level: 2 },
      { kind: 'ssh', alias: 'fhem', path: '/b', level: 1 },
      { kind: 'smb', host: 'nas', level: 1 },
      { kind: 'ssh', alias: 'weg', path: '/x', level: 1 }
    ];
    const rows = resolveEntries(entries, g, []);
    assert.deepEqual(rows.map((r) => [r.path, r.host.alias]), [['/a', 'fhem'], ['/b', 'fhem'], [undefined, 'smb:nas']]);
    const items = favoriteItems(rows);
    assert.deepEqual(items.map((i) => i.id), ['p:ssh:fhem:/a', 'p:ssh:fhem:/b', 'p:smb:nas']);
    assert.equal(new Set(items.map((i) => i.id)).size, 3);
    assert.equal(items[0].entry, entries[0]);
    assert.equal(items[0].host, fhem);
    assert.equal(items[0].path, '/a');
    assert.equal(items[2].host, nasServer);
  });

  it('matchesQuery', () => {
    assert.equal(matchesQuery({ alias: 'x' }, '  '), true);
    assert.equal(matchesQuery({ alias: 'docker1' }, 'DOC'), true);
    assert.equal(matchesQuery({ alias: 'docker1', hostName: 'a.b' }, '.'), true);
    assert.equal(matchesQuery({ alias: 'docker1', hostName: 'ab' }, '.'), false);
    assert.equal(matchesQuery({ alias: 'a', user: 'Root' }, 'roo'), true);
    assert.equal(matchesQuery({ kind: 'smb-server', alias: 'smb:nas', host: 'nas' }, 'film', ['Filme']), true);
    assert.equal(matchesQuery({ kind: 'smb-server', alias: 'smb:nas', host: 'nas' }, 'film'), false);
    assert.equal(matchesQuery({ kind: 'smb', alias: 'nas/Filme', host: 'nas', share: 'Filme' }, 'FILME'), true);
    assert.equal(matchesQuery({ alias: 'docker1' }, 'fhem', [], '/opt/fhem'), true);
    assert.equal(matchesQuery({ alias: 'docker1' }, 'fhem', [], '/opt/x'), false);
  });

  it('smbShareNames liefert Freigaben und Favoriten nur für SMB-Server', () => {
    const nas = { host: 'nas', shares: [{ name: 'Filme' }], favorites: ['Musik'] };
    assert.deepEqual(smbShareNames({ kind: 'smb-server', alias: 'smb:nas', host: 'nas' }, [nas]), ['Filme', 'Musik']);
    assert.deepEqual(smbShareNames({ alias: 'docker1' }, [nas]), []);
  });

  it('filterGroups entfernt leere Gruppen und klappt Treffer-Gruppen auf', () => {
    const g = [
      { name: 'A', collapsed: true, hosts: [{ alias: 'docker1' }, { alias: 'web' }] },
      { name: 'B', collapsed: true, hosts: [{ alias: 'web2' }, { kind: 'smb-server', alias: 'smb:nas', host: 'nas' }] }
    ];
    const copy = JSON.parse(JSON.stringify(g));
    const out = filterGroups(g, 'doc', [nas]);
    assert.deepEqual(out.map((x) => [x.name, x.collapsed, x.hosts.map((h) => h.alias)]), [['A', false, ['docker1']]]);
    assert.deepEqual(g, copy);
    const viaShare = filterGroups(g, 'film', [nas]);
    assert.deepEqual(viaShare.map((x) => [x.name, x.hosts.map((h) => h.alias)]), [['B', ['smb:nas']]]);
    assert.equal(filterGroups(g, '', [nas]).length, 2);
  });

  it('reorderFavorites vertauscht Ordner desselben Hosts korrekt', () => {
    assert.equal(PINNED_ZONE, 'pinned');
    const fa = { kind: 'ssh', alias: 'fhem', path: '/a', level: 1 };
    const fb = { kind: 'ssh', alias: 'Fhem', path: '/b', level: 1 };
    assert.deepEqual(reorderFavorites([fa, fb], [fb, fa]), [fb, fa]);
    const X = { kind: 'ssh', alias: 'X', level: 2 };
    const b = { kind: 'smb', host: 'nas', share: 'b', level: 1 };
    const c = { kind: 'ssh', alias: 'c', level: 1 };
    const a = { kind: 'ssh', alias: 'a', level: 1 };
    assert.deepEqual(reorderFavorites([a, X, b, c], [c, a, b]), [c, X, a, b]);
  });

  it('initialTab', () => {
    assert.deepEqual(TABS, [
      { id: 'pinned', label: 'Pinned' },
      { id: 'recent', label: 'Zuletzt' },
      { id: 'all', label: 'Alle' }
    ]);
    assert.equal(initialTab('recent', 0), 'recent');
    assert.equal(initialTab(null, 2), 'pinned');
    assert.equal(initialTab(undefined, 0), 'all');
    assert.equal(initialTab('quatsch', 3), 'pinned');
  });
});

describe('overviewTiles', () => {
  const ha = { alias: 'ha', user: 'root', hostName: '10.0.0.5', mounted: false, mounts: [{ path: '/opt/fhem', mountpoint: '~/mnt/ha.opt-fhem' }] };
  const docker2 = { alias: 'docker2', hostName: '192.168.1.31', port: 2222, mounted: false };
  const nasHost = { kind: 'smb-server', alias: 'smb:nas.test', host: 'nas.test', mounted: true, mountedCount: 1 };
  const nas = {
    host: 'nas.test',
    loaded: true,
    shares: [{ name: 'Filme', mounted: false }, { name: 'Meine Fotos', mounted: false }, { name: 'Musik', mounted: true, mountpoint: '/run/m', linkPath: '~/mnt/nas.test-Musik' }]
  };
  const row = (entry, host, path) => ({ entry, host, path });

  it('SSH-Ordner und Freigabe eingehängt: »Eingehängt unter <Ort>«, der Ort in Monospace', () => {
    const [folder, share] = overviewTiles([
      row({ kind: 'ssh', alias: 'ha', path: '/opt/fhem', level: 1 }, ha, '/opt/fhem'),
      row({ kind: 'smb', host: 'nas.test', share: 'Musik', level: 1 }, smbShareHost(nas, 'Musik'))
    ], [nas]);
    assert.equal(folder.key, 'ssh:ha:/opt/fhem');
    assert.equal(folder.target.kind, KIND.SSH_FOLDER);
    assert.equal(folder.subtitle, 'Eingehängt unter ~/mnt/ha.opt-fhem');
    assert.equal(folder.mono, '~/mnt/ha.opt-fhem');
    assert.equal(share.target.kind, KIND.SMB_SHARE);
    assert.equal(share.subtitle, 'Eingehängt unter ~/mnt/nas.test-Musik');
    assert.equal(share.mono, '~/mnt/nas.test-Musik');
  });

  it('Freigabe bzw. Ordner nicht eingehängt', () => {
    const [share, folder] = overviewTiles([
      row({ kind: 'smb', host: 'nas.test', share: 'Filme', level: 1 }, smbShareHost(nas, 'Filme')),
      row({ kind: 'ssh', alias: 'ha', path: '/etc', level: 1 }, ha, '/etc')
    ], [nas]);
    assert.equal(share.subtitle, 'Freigabe · nicht eingehängt');
    assert.equal(share.mono, '');
    assert.equal(folder.subtitle, 'Ordner · nicht eingehängt');
    assert.equal(folder.mono, '');
  });

  it('SSH-Host: Endpunkt in Monospace', () => {
    const [tile] = overviewTiles([row({ kind: 'ssh', alias: 'docker2', level: 1 }, docker2)], []);
    assert.equal(tile.key, 'ssh:docker2');
    assert.equal(tile.target.kind, KIND.SSH);
    assert.equal(tile.subtitle, '192.168.1.31:2222');
    assert.equal(tile.mono, '192.168.1.31:2222');
  });

  it('SMB-Server: Zähler nur mit geladener Freigabenliste', () => {
    const entry = { kind: 'smb', host: 'nas.test', level: 1 };
    const [loaded] = overviewTiles([row(entry, nasHost)], [nas]);
    assert.equal(loaded.key, 'smb:nas.test');
    assert.equal(loaded.target.kind, KIND.SMB_SERVER);
    assert.equal(loaded.subtitle, 'SMB-Server · 1 von 3 Freigaben eingehängt');
    assert.equal(loaded.mono, '');
    const [unloaded] = overviewTiles([row(entry, nasHost)], [{ ...nas, loaded: false }]);
    assert.equal(unloaded.subtitle, 'SMB-Server');
    const [unknown] = overviewTiles([row(entry, nasHost)], []);
    assert.equal(unknown.subtitle, 'SMB-Server');
  });

  it('Zeile ohne entry (aus mountedItems) bringt ihren key mit', () => {
    const [tile] = overviewTiles([{ key: 'ha:/opt/fhem', host: ha, path: '/opt/fhem' }], []);
    assert.equal(tile.key, 'ha:/opt/fhem');
    assert.equal(tile.target.kind, KIND.SSH_FOLDER);
    assert.equal(tile.subtitle, 'Eingehängt unter ~/mnt/ha.opt-fhem');
  });
});

describe('Überblick: Zustandszeile und Pinned ohne Eingehängtes', () => {
  it('overviewStatus: Anzahl eingehängt und gepinnt', () => {
    assert.equal(overviewStatus(2, 3), '2 eingehängt · 3 gepinnt');
    assert.equal(overviewStatus(0, 3), 'Nichts eingehängt · 3 gepinnt');
    assert.equal(overviewStatus(2, 0), '2 eingehängt');
    assert.equal(overviewStatus(0, 0), 'Nichts eingehängt');
  });

  it('pinnedNotMounted: Eingehängtes fällt weg, SMB-Server bleiben', () => {
    const row = (host, path) => ({ entry: {}, host, path });
    const mountedHost = row({ alias: 'docker1', mounted: true });
    const freeFolder = row({ alias: 'ha', mounted: false, mounts: [] }, '/etc');
    const server = row({ kind: 'smb-server', alias: 'smb:nas', host: 'nas', mounted: true, mountedCount: 1 });
    const idleServer = row({ kind: 'smb-server', alias: 'smb:gast', host: 'gast', mounted: false, mountedCount: 0 });
    const nasData = { host: 'nas', shares: [{ name: 'Musik', mounted: true, mountpoint: '/m' }, { name: 'Filme', mounted: false }] };
    const mountedShare = row(smbShareHost(nasData, 'Musik'));
    const freeShare = row(smbShareHost(nasData, 'Filme'));
    assert.deepEqual(pinnedNotMounted([mountedHost, freeFolder, server, idleServer, mountedShare, freeShare]), [
      freeFolder,
      server,
      idleServer,
      freeShare
    ]);
  });
});

describe('markState und markAction', () => {
  const fhem = { alias: 'fhem', mounted: true, pinned: false, favorites: ['/srv', '/etc'], pinnedPaths: ['/etc'], mounts: [] };

  it('markState: SSH-Host toggle, SSH-Ordner levels, »/« keine, SMB-Freigabe levels, SMB-Server toggle', () => {
    assert.deepEqual(markState(mountTarget(fhem)), { mode: 'toggle', level: 0 });
    assert.deepEqual(markState(mountTarget({ ...fhem, pinned: true })), { mode: 'toggle', level: 1 });
    assert.deepEqual(markState(mountTarget(fhem, '/tmp')), { mode: 'levels', level: 0 });
    assert.deepEqual(markState(mountTarget(fhem, '/srv')), { mode: 'levels', level: 2 });
    assert.deepEqual(markState(mountTarget(fhem, '/etc')), { mode: 'levels', level: 1 });
    assert.deepEqual(markState(mountTarget(fhem, '/')), { mode: null, level: 0 });
    const share = smbShareHost({ host: 'nas', favorites: ['Filme'], pinnedShares: [] }, 'Filme');
    assert.deepEqual(markState(mountTarget(share)), { mode: 'levels', level: 2 });
    const server = { kind: 'smb-server', alias: 'smb:nas', host: 'nas', pinned: true };
    assert.deepEqual(markState(mountTarget(server)), { mode: 'toggle', level: 1 });
  });

  it('markAction: Stufe für levels, im Modus toggle nur 0 und 1', () => {
    assert.deepEqual(markAction(mountTarget(fhem, '/tmp'), 2), ['favorite', { level: 2 }]);
    assert.deepEqual(markAction(mountTarget(fhem, '/tmp'), 1), ['favorite', { level: 1 }]);
    assert.deepEqual(markAction(mountTarget(fhem, '/tmp'), 0), ['favorite', { level: 0 }]);
    assert.deepEqual(markAction(mountTarget(fhem), 1), ['favorite', { level: 1 }]);
    assert.deepEqual(markAction(mountTarget(fhem), 0), ['favorite', { level: 0 }]);
    assert.equal(markAction(mountTarget(fhem), 2), null);
    assert.equal(markAction(mountTarget(fhem, '/'), 1), null);
    assert.equal(markAction(mountTarget(fhem, '/tmp'), 3), null);
  });

  it('MARK_LEVELS: Reihenfolge Nicht gemerkt, Favorit, Pinned', () => {
    assert.deepEqual(MARK_LEVELS.map((l) => [l.level, l.label, l.icon]), [[0, 'Nicht gemerkt', 'unmark'], [2, 'Favorit', 'favorite'], [1, 'Pinned', 'pinned']]);
  });
});

describe('targetMenuItems', () => {
  const SEP = '---';
  // Beschriftungen in Reihenfolge; Trenner als SEP, Überschrift als »# Text«.
  const layout = (items) => items.map((i) => (i.type === 'separator' ? SEP : i.type === 'label' ? `# ${i.label}` : i.label));
  const labels = (items) => items.filter((i) => !i.type).map((i) => i.label);
  const recorder = () => {
    const calls = [];
    return { calls, run: (key, opts) => calls.push(opts === undefined ? [key] : [key, opts]) };
  };
  const MARK = ['# Merken', 'Nicht gemerkt', 'Favorit', 'Pinned'];

  it('eingehängter SSH-Ordner: Gruppen mit Trennern, checked an Login und aktueller Stufe', () => {
    const host = { alias: 'fhem', mounted: false, favorites: ['/srv'], mounts: [{ path: '/srv', mountpoint: '/m/x' }], persistentPaths: ['/srv'] };
    const { calls, run } = recorder();
    const extra = [{ label: 'Aus Verlauf entfernen', onSelect: () => calls.push(['extra']) }];
    const items = targetMenuItems(mountTarget(host, '/srv'), run, { extra });
    assert.deepEqual(layout(items), [
      'Code', 'Dateien', 'Remote', 'Terminal', SEP,
      'Aushängen', 'Beim Login einhängen', 'Ziel ändern …', SEP,
      ...MARK, SEP,
      'Aus Verlauf entfernen'
    ]);
    const checked = items.filter((i) => i.checked).map((i) => i.label);
    assert.deepEqual(checked, ['Beim Login einhängen', 'Favorit']);
    items.filter((i) => !i.type).forEach((i) => i.onSelect());
    assert.deepEqual(calls, [
      ['code'], ['files'], ['remote'], ['terminal'], ['unmount'],
      ['persist', { persistent: false, mounted: true }],
      ['target'],
      ['favorite', { level: 0 }], ['favorite', { level: 2 }], ['favorite', { level: 1 }],
      ['extra']
    ]);
    assert.deepEqual(items.filter((i) => i.icon).map((i) => i.icon), [
      'code', 'files', 'remote', 'terminal', 'unmount', 'login', 'folder', 'unmark', 'favorite', 'pinned'
    ]);
  });

  it('SSH-Host: Öffnen, Einhängen, Pinnen als Schalter, Passwort', () => {
    const { calls, run } = recorder();
    const items = targetMenuItems(mountTarget({ alias: 'web1', mounted: false, pinned: false, persistent: false }), run);
    assert.deepEqual(layout(items), [
      'Remote', 'Terminal', SEP,
      'Einhängen', 'Beim Login einhängen', 'Ziel ändern …', SEP,
      'Pinnen', SEP,
      'Passwort …'
    ]);
    items.filter((i) => !i.type).forEach((i) => i.onSelect());
    assert.deepEqual(calls, [
      ['remote'], ['terminal'], ['mount'],
      ['persist', { persistent: true, mounted: false }],
      ['target'],
      ['favorite', { level: 1 }],
      ['password']
    ]);
    const on = targetMenuItems(mountTarget({ alias: 'web1', mounted: true, pinned: true, persistent: true }), run);
    assert.deepEqual(on.filter((i) => i.checked).map((i) => i.label), ['Beim Login einhängen', 'Pinnen']);
    calls.length = 0;
    on.find((i) => i.label === 'Pinnen').onSelect();
    assert.deepEqual(calls, [['favorite', { level: 0 }]]);
  });

  it('Ordner »/«: Aktionen des ganzen Hosts, Login, weder Merken noch Ziel (auch bei gepinntem Host)', () => {
    const host = { alias: 'fhem', mounted: true, pinned: true, persistent: true, favorites: [], mounts: [] };
    assert.deepEqual(layout(targetMenuItems(mountTarget(host, '/'), () => {})), [
      'Code', 'Dateien', 'Remote', 'Terminal', SEP, 'Aushängen', 'Beim Login einhängen'
    ]);
  });

  it('Teilmount: dasselbe Menü in Baum, Favoriten und »Eingehängt« – auch neben einem Ganz-Host-Mount', () => {
    for (const wholeHost of [false, true]) {
      const host = {
        alias: 'fhem',
        mounted: wholeHost,
        favorites: ['/opt/fhem'],
        mounts: [{ path: '/opt/fhem', mountpoint: '/m/fhem.opt-fhem' }],
        persistentPaths: ['/opt/fhem']
      };
      const row = mountedItems([{ name: '', hosts: [host] }], []).find((i) => i.key === 'fhem:/opt/fhem');
      const menu = (target) => layout(targetMenuItems(target, () => {}));
      const expected = ['Code', 'Dateien', 'Remote', 'Terminal', SEP, 'Aushängen', 'Beim Login einhängen', 'Ziel ändern …', SEP, ...MARK];
      assert.deepEqual(menu(rowTarget(row)), expected, 'Eingehängt');
      assert.deepEqual(menu(mountTarget(host, '/opt/fhem')), expected, 'Baum und Favoriten');
    }
    const { calls, run } = recorder();
    const host = { alias: 'fhem', mounted: false, mounts: [{ path: '/opt/fhem', mountpoint: '/m/x' }], persistentPaths: [], favorites: [] };
    targetMenuItems(mountTarget(host, '/opt/fhem'), run).find((i) => i.label === 'Beim Login einhängen').onSelect();
    assert.deepEqual(calls, [['persist', { persistent: true, mounted: true }]]);
  });

  it('SMB-Freigabe: Aktionen der Art, Login, Ziel und Merken-Stufen', () => {
    const server = { host: 'nas', favorites: ['Filme'], persistentShares: [] };
    const share = smbShareHost(server, 'Filme', { name: 'Filme', mounted: true, mountpoint: '/m/nas' });
    const items = targetMenuItems(mountTarget(share), () => {});
    assert.deepEqual(layout(items), ['Code', 'Dateien', SEP, 'Aushängen', 'Beim Login einhängen', 'Ziel ändern …', SEP, ...MARK]);
    assert.deepEqual(items.filter((i) => i.checked).map((i) => i.label), ['Favorit']);
    const notLoaded = smbShareHost({ host: 'nas' }, 'Musik');
    assert.deepEqual(layout(targetMenuItems(mountTarget(notLoaded), () => {})), [
      'Einhängen', 'Beim Login einhängen', 'Ziel ändern …', SEP, ...MARK
    ]);
  });

  it('SMB-Server: Pinnen und Passwort, weder Login noch Ziel', () => {
    const server = { kind: 'smb-server', alias: 'smb:nas', host: 'nas', mounted: true, pinned: true, persistent: true };
    const extra = [{ label: 'Aus Verlauf entfernen', onSelect: () => {} }];
    assert.deepEqual(layout(targetMenuItems(mountTarget(server), () => {})), ['Pinnen', SEP, 'Passwort …']);
    assert.deepEqual(layout(targetMenuItems(mountTarget(server), () => {}, { extra })), ['Pinnen', SEP, 'Passwort …', 'Aus Verlauf entfernen']);
  });

  it('nur extra: ohne weitere Gruppen kein Trenner davor', () => {
    const target = { kind: 'ssh', actions: [], canPin: false, canPersist: false };
    assert.deepEqual(layout(targetMenuItems(target, () => {}, { extra: [{ label: 'X', onSelect: () => {} }] })), ['Ziel ändern …', SEP, 'X']);
  });

  it('gesperrt (unvollständige SSH-Konfiguration): Login, Ziel und Merken disabled, Öffnen und Passwort nicht', () => {
    const lockedLabels = (items) => items.filter((i) => i.disabled).map((i) => i.label);
    const fhem = { alias: 'fhem', mounted: true, favorites: ['/srv'], mounts: [], persistentPaths: [] };
    const share = smbShareHost({ host: 'nas', favorites: ['Filme'] }, 'Filme', { name: 'Filme', mounted: true });
    const server = { kind: 'smb-server', alias: 'smb:nas', host: 'nas', mounted: true };
    const lockedOpts = { disabled: true };
    assert.deepEqual(lockedLabels(targetMenuItems(mountTarget(fhem), () => {}, lockedOpts)), ['Beim Login einhängen', 'Ziel ändern …', 'Pinnen']);
    assert.deepEqual(lockedLabels(targetMenuItems(mountTarget(fhem, '/srv'), () => {}, lockedOpts)), [
      'Beim Login einhängen', 'Ziel ändern …', 'Nicht gemerkt', 'Favorit', 'Pinned'
    ]);
    assert.deepEqual(lockedLabels(targetMenuItems(mountTarget(fhem, '/'), () => {}, lockedOpts)), ['Beim Login einhängen']);
    // SMB-Freigabe: die Konfiguration sperrt nichts; nur »Ziel ändern …« ist gesperrt, weil sie eingehängt ist (#16).
    assert.deepEqual(lockedLabels(targetMenuItems(mountTarget(share), () => {}, lockedOpts)), ['Ziel ändern …']);
    assert.deepEqual(lockedLabels(targetMenuItems(mountTarget(server), () => {}, lockedOpts)), []);
    // Vollständige Konfiguration: nur »Ziel ändern …« ist gesperrt, weil der Host eingehängt ist (#16).
    assert.deepEqual(lockedLabels(targetMenuItems(mountTarget(fhem), () => {})), ['Ziel ändern …']);
    assert.ok(targetMenuItems(mountTarget({ ...fhem, mounted: false }), () => {}).every((i) => !('disabled' in i)));
  });

  it('targetManageItems: »⋯« der Detailansicht – Passwort, Ziel ändern, extra; ohne Öffnen, Mount und Merken', () => {
    const { calls, run } = recorder();
    const extra = [{ label: 'Aus Verlauf entfernen', onSelect: () => calls.push(['extra']) }];
    const host = { alias: 'web1', mounted: false, favorites: ['/srv'], mounts: [], persistentPaths: [] };
    const items = targetManageItems(mountTarget(host), run, { extra });
    assert.deepEqual(layout(items), ['Passwort …', 'Ziel ändern …', 'Aus Verlauf entfernen']);
    assert.deepEqual(items.map((i) => i.icon), ['password', 'folder', undefined]);
    items.forEach((i) => i.onSelect());
    assert.deepEqual(calls, [['password'], ['target'], ['extra']]);
    // Dieselben Einträge wie im Kontextmenü (gleiche Beschriftung und Sperre).
    const strip = ({ onSelect: _run, ...rest }) => rest;
    const [target, password] = targetMenuItems(mountTarget(host), () => {}, { disabled: true })
      .filter((i) => i.label === 'Passwort …' || i.label === 'Ziel ändern …')
      .map(strip);
    const manage = targetManageItems(mountTarget(host), () => {}, { disabled: true }).map(strip);
    assert.deepEqual(manage, [password, target]);
    assert.deepEqual(manage.filter((i) => i.disabled).map((i) => i.label), ['Ziel ändern …']);
    // Ordner: nur Ziel ändern; »/« und SMB-Server ohne eigenes Ziel.
    assert.deepEqual(layout(targetManageItems(mountTarget(host, '/srv'), run)), ['Ziel ändern …']);
    assert.deepEqual(layout(targetManageItems(mountTarget(host, '/'), run)), []);
    const server = { kind: 'smb-server', alias: 'smb:nas', host: 'nas', mounted: false };
    assert.deepEqual(layout(targetManageItems(mountTarget(server), run, { extra })), ['Passwort …', 'Aus Verlauf entfernen']);
  });

  it('persistAction je Art', () => {
    const fhem = { alias: 'fhem', mounted: true, pinned: true, persistent: false, favorites: ['/srv'], mounts: [], persistentPaths: ['/srv'] };
    assert.deepEqual(persistAction(mountTarget(fhem)), ['persist', { persistent: true, mounted: true }]);
    assert.deepEqual(persistAction(mountTarget(fhem, '/srv')), ['persist', { persistent: false, mounted: false }]);
    assert.equal(persistAction(mountTarget({ kind: 'smb-server', alias: 'smb:nas', host: 'nas', mounted: true })), null);
  });

  it('configLocked: nur bei unvollständiger Konfiguration und nur für SSH-Ziele', () => {
    const fhem = { alias: 'fhem', mounted: false, favorites: [], mounts: [] };
    const share = smbShareHost({ host: 'nas' }, 'Filme');
    assert.equal(configLocked(mountTarget(fhem), true), true);
    assert.equal(configLocked(mountTarget(fhem, '/opt'), true), true);
    assert.equal(configLocked(mountTarget(fhem), false), false);
    assert.equal(configLocked(mountTarget(share), true), false);
    assert.equal(configLocked(mountTarget({ kind: 'smb-server', alias: 'smb:nas', host: 'nas' }), true), false);
  });


  it('rowTarget: Teilmount-Zeile ist der Ordner ihres echten Hosts, alles andere der Eintrag selbst', () => {
    const fhem = { alias: 'fhem', mounted: true, mountpoint: '/m/fhem', mounts: [{ path: '/opt/a', mountpoint: '/m/x' }], persistentPaths: [] };
    const g = [{ name: '', hosts: [fhem] }];
    const [whole, row] = mountedItems(g, []);
    assert.deepEqual(whole, { key: 'fhem', host: fhem, path: undefined });
    assert.deepEqual(row, { key: 'fhem:/opt/a', host: fhem, path: '/opt/a' });
    assert.deepEqual(rowTarget(whole), mountTarget(fhem));
    assert.deepEqual(rowTarget(row), mountTarget(fhem, '/opt/a'));
    assert.equal(rowTarget(row).covered, true, 'Ganz-Host-Mount zählt');
  });
});

describe('Auswahl und Markierung', () => {
  const fhem = { alias: 'fhem', mounts: [{ path: '/opt/fhem' }] };
  const nas = { kind: 'smb-server', alias: 'smb:nas.test', host: 'NAS.test', mounted: true, mountedCount: 1 };
  const groups = [{ name: '', hosts: [fhem, nas] }];
  const entries = smbEntries([{ host: 'NAS.test', shares: [{ name: 'Filme', mounted: true }] }]);

  it('resolveSelection: Ordner bleibt auswählbar, auch ausgehängt', () => {
    assert.deepEqual(resolveSelection(groups, entries, { alias: 'fhem', path: '/opt/fhem' }), { host: fhem, path: '/opt/fhem' });
    assert.deepEqual(resolveSelection(groups, entries, { alias: 'fhem', path: '/srv' }), { host: fhem, path: '/srv' });
  });

  it('resolveSelection: Pfad nur bei SSH; Server-Knopf-Alias wird aufgelöst', () => {
    const share = mountTarget(entries[0].hosts[0]);
    assert.equal(resolveSelection(groups, entries, { alias: share.alias, path: '/x' }).path, undefined);
    assert.equal(resolveSelection(groups, entries, { alias: share.parent.alias }).host, nas);
  });

  it('resolveSelection: verwaiste Auswahl ergibt undefined', () => {
    assert.equal(resolveSelection(groups, entries, null), undefined);
    assert.equal(resolveSelection([{ name: '', hosts: [fhem] }], [], { alias: 'NAS.test/Filme' }), undefined);
    assert.equal(resolveSelection(groups, entries, { alias: 'weg' }), undefined);
  });

  it('resolveSelection findet einen gekennzeichneten Host nur über die Liste configOnly', () => {
    const gh = { alias: 'github.com', configOnly: true };
    assert.deepEqual(resolveSelection(groups, entries, { alias: 'GitHub.com', path: '/x' }, [gh]), { host: gh, path: '/x' });
    assert.equal(resolveSelection(groups, entries, { alias: 'github.com' }), undefined);
    assert.equal(findEntry(groups, entries, 'github.com', [gh]), gh);
    assert.equal(findHostInGroups(groups, 'github.com', [gh]), gh);
  });

  it('resolveEntries findet einen gekennzeichneten Host nicht (er fehlt in groups)', () => {
    assert.deepEqual(resolveEntries([{ kind: 'ssh', alias: 'github.com', level: 1 }], groups, []), []);
  });

  it('filterConfigOnly: leere Suche liefert alle, sonst Treffer in Alias, HostName und User', () => {
    const list = [{ alias: 'github.com', user: 'git' }, { alias: 'gl', hostName: 'gitlab.com' }];
    assert.equal(filterConfigOnly(list, ''), list);
    assert.deepEqual(filterConfigOnly(list, 'gitlab').map((h) => h.alias), ['gl']);
    assert.deepEqual(filterConfigOnly(list, 'GIT').map((h) => h.alias), ['github.com', 'gl']);
    assert.deepEqual(filterConfigOnly(list, 'zzz'), []);
  });

  it('selectionMark: angeklickt kräftig, gleicher Server zurückhaltend, sonst nichts', () => {
    const folder = mountTarget(fhem, '/opt/fhem');
    const sel = { alias: 'FHEM', path: '/opt/fhem', server: folder.server };
    assert.equal(selectionMark(folder, sel), 'selected');
    assert.equal(selectionMark(mountTarget({ alias: 'FHEM' }, '/opt/fhem'), { alias: 'fhem', path: '/opt/fhem', server: 'fhem' }), 'selected');
    assert.equal(selectionMark(mountTarget({ alias: 'FHEM' }), sel), 'related');
    assert.equal(selectionMark(mountTarget(nas), sel), null);
    assert.equal(selectionMark(folder, null), null);
  });

  it('selectionMark: SMB-Freigabe markiert ihren Server und umgekehrt', () => {
    const share = mountTarget(entries[0].hosts[0]);
    const server = mountTarget(nas);
    assert.equal(selectionMark(server, { alias: share.alias, server: share.server }), 'related');
    assert.equal(selectionMark(share, { alias: server.alias, server: server.server }), 'related');
    assert.equal(selectionMark(share, { alias: share.alias, server: share.server }), 'selected');
  });
});

describe('Eigene Mount-Ziele (#9)', () => {
  const host = { alias: 'fhem', mounted: false, mounts: [], favorites: ['/opt/fhem'] };
  const share = { kind: 'smb', alias: 'nas/Filme', host: 'nas', share: 'Filme', mounted: false };
  const server = { kind: 'smb-server', alias: 'smb:nas', host: 'nas', mountedCount: 0 };

  it('defaultMountPath nennt den Standard-Ort unter ~/mnt', () => {
    assert.equal(defaultMountPath(mountTarget(host)), '~/mnt/fhem');
    assert.equal(defaultMountPath(mountTarget(host, '/opt/fhem')), '~/mnt/fhem.opt-fhem');
    assert.equal(defaultMountPath(mountTarget(share)), '~/mnt/nas-Filme');
  });

  it('canSetTarget gilt für Host, Ordner und Freigabe, nicht für Server und »/«', () => {
    assert.equal(canSetTarget(mountTarget(host)), true);
    assert.equal(canSetTarget(mountTarget(host, '/opt/fhem')), true);
    assert.equal(canSetTarget(mountTarget(share)), true);
    assert.equal(canSetTarget(mountTarget(server)), false);
    assert.equal(canSetTarget(mountTarget(host, '/')), false);
  });

  it('targetInfo findet das Ziel nach entryKey, sonst null', () => {
    const targets = [
      { kind: 'ssh', alias: 'FHEM', path: '/opt/fhem', target: '~/p/fhem', shared: true },
      { kind: 'smb', host: 'nas', share: 'Filme', target: '~/p/filme' }
    ];
    assert.deepEqual(targetInfo(targets, { kind: 'ssh', alias: 'fhem', path: '/opt/fhem' }), { target: '~/p/fhem', shared: true, onAccess: null, fstabUnit: null });
    assert.deepEqual(targetInfo(targets, { kind: 'smb', host: 'NAS', share: 'filme' }), { target: '~/p/filme', shared: false, onAccess: null, fstabUnit: null });
    assert.equal(targetInfo(targets, { kind: 'ssh', alias: 'fhem' }), null);
    assert.equal(targetInfo(undefined, { kind: 'ssh', alias: 'fhem' }), null);
  });

  it('das Kontextmenü bietet »Ziel ändern…« genau bei canSetTarget', () => {
    const calls = [];
    const run = (key, opts) => calls.push([key, opts]);
    const folderItems = targetMenuItems(mountTarget(host, '/opt/fhem'), run);
    const item = folderItems.find((i) => i.label === 'Ziel ändern …');
    assert.ok(item);
    item.onSelect();
    assert.deepEqual(calls, [['target', undefined]]);
    assert.ok(!targetMenuItems(mountTarget(server), run).some((i) => i.label === 'Ziel ändern …'));
    assert.ok(!targetMenuItems(mountTarget(host, '/'), run).some((i) => i.label === 'Ziel ändern …'));
    // Bei unvollständiger SSH-Konfiguration gesperrt wie Stern, Pin und Anker.
    assert.equal(targetMenuItems(mountTarget(host), run, { disabled: true }).find((i) => i.label === 'Ziel ändern …').disabled, true);
  });
});

describe('Ziel ändern bei eingehängtem Eintrag (#16)', () => {
  const unmounted = { alias: 'fhem', mounted: false, mounts: [], favorites: ['/opt/fhem'] };
  const mountedHost = { ...unmounted, mounted: true };
  const changeItem = (items) => items.find((i) => i.label === 'Ziel ändern …');

  it('targetChangeBlocked: eingehängt oder Konfiguration unvollständig (nur SSH)', () => {
    assert.equal(targetChangeBlocked(mountTarget(unmounted), false), false);
    assert.equal(targetChangeBlocked(mountTarget(mountedHost), false), true);
    assert.equal(targetChangeBlocked(mountTarget(unmounted), true), true);
    assert.equal(targetChangeBlocked(mountTarget(unmounted, '/opt/fhem'), false), false);
  });

  it('Kontextmenü und »⋯« sperren »Ziel ändern …« bei eingehängtem Eintrag, ausgehängt nicht', () => {
    for (const items of [targetMenuItems, targetManageItems]) {
      assert.equal(changeItem(items(mountTarget(mountedHost), () => {})).disabled, true);
      assert.ok(!('disabled' in changeItem(items(mountTarget(unmounted), () => {}))));
    }
  });
});

describe('Basisverzeichnis in der Oberfläche (#8)', () => {
  const host = { alias: 'fhem', mounted: false, mounts: [], favorites: ['/opt/fhem'] };
  const share = { kind: 'smb', alias: 'nas/Filme', host: 'nas', share: 'Filme', mounted: false };

  it('defaultMountPath nutzt das übergebene Basisverzeichnis', () => {
    assert.equal(defaultMountPath(mountTarget(host), '~/netz'), '~/netz/fhem');
    assert.equal(defaultMountPath(mountTarget(host, '/opt/fhem'), '~/netz'), '~/netz/fhem.opt-fhem');
    assert.equal(defaultMountPath(mountTarget(share), '~/netz'), '~/netz/nas-Filme');
    assert.equal(defaultMountPath(mountTarget(host)), '~/mnt/fhem');
  });

  it('targetInfo meldet ungültige Ziele', () => {
    const targets = [{ kind: 'ssh', alias: 'fhem', target: '~/netz/x', invalid: true }];
    assert.deepEqual(targetInfo(targets, { kind: 'ssh', alias: 'fhem' }), { target: '~/netz/x', shared: false, onAccess: null, fstabUnit: null, invalid: true });
  });

  it('targetInfo gibt onAccess und fstabUnit weiter', () => {
    const targets = [{ kind: 'ssh', alias: 'fhem', target: '~/p/fhem', onAccess: { idleMinutes: 5, followSymlinks: true }, fstabUnit: 'home-p-fhem.automount' }];
    assert.deepEqual(targetInfo(targets, { kind: 'ssh', alias: 'fhem' }), {
      target: '~/p/fhem',
      shared: false,
      onAccess: { idleMinutes: 5, followSymlinks: true },
      fstabUnit: 'home-p-fhem.automount'
    });
  });

  it('onAccessBlock: Helfer vor Passwort, sonst kein Sperrgrund', () => {
    assert.equal(onAccessBlock({ available: false, hasPassword: true }), 'Dafür fehlt der Helfer: sudo bin/install-automount');
    assert.equal(onAccessBlock({ available: true, hasPassword: true }), 'Nicht mit gemerktem Passwort: Beim Zugriff kann niemand nachfragen.');
    assert.equal(onAccessBlock({ available: true, hasPassword: false }), null);
  });

  it('targetDialogCheck: vor dem Absenden, Fehler am Feld (Ziel bei Zugriff, Minuten 1–1440)', () => {
    assert.equal(targetDialogCheck({ target: '', onAccess: false, idleMinutes: 'x' }), null);
    assert.equal(targetDialogCheck({ target: '~/a', onAccess: true, idleMinutes: '10' }), null);
    assert.deepEqual(targetDialogCheck({ target: '  ', onAccess: true, idleMinutes: '10' }), {
      field: 'target', message: 'Für »Bei Zugriff einhängen« ein Ziel angeben.'
    });
    for (const idle of ['', '0', '1441', '2.5', 'abc']) {
      assert.deepEqual(targetDialogCheck({ target: '~/a', onAccess: true, idleMinutes: idle }), {
        field: 'idleMinutes', message: 'Ganze Minuten von 1 bis 1440 angeben.'
      }, idle);
    }
    assert.equal(targetDialogCheck({ target: '~/a', onAccess: true, idleMinutes: '1440' }), null);
  });

  it('fieldError: Feld des Servers, sonst allgemein; Ersatztext ohne Meldung', () => {
    assert.deepEqual(fieldError({ message: 'Ziel ist belegt', field: 'target' }), { field: 'target', message: 'Ziel ist belegt' });
    assert.deepEqual(fieldError({ message: 'Erst aushängen.' }), { field: null, message: 'Erst aushängen.' });
    assert.deepEqual(fieldError({ field: 'unbekannt' }), { field: null, message: 'Ziel konnte nicht gespeichert werden.' });
  });

  it('fieldError mit eigener Feldliste und eigenem Ersatztext (andere Dialoge)', () => {
    const fields = new Set(['host', 'user']);
    assert.deepEqual(fieldError({ message: 'x', field: 'host' }, fields, 'y'), { field: 'host', message: 'x' });
    assert.deepEqual(fieldError({ field: 'target' }, fields, 'Server konnte nicht angelegt werden.'), {
      field: null,
      message: 'Server konnte nicht angelegt werden.'
    });
  });

  it('Bei Zugriff blendet Login im Menü aus', () => {
    const target = mountTarget({ alias: 'web1', onAccess: true, waiting: true });
    const item = targetMenuItems(target, () => {}).find((i) => i.label === 'Beim Login einhängen');
    assert.equal(item, undefined);
    const plain = targetMenuItems(mountTarget({ alias: 'web1' }), () => {}).find((i) => i.label === 'Beim Login einhängen');
    assert.notEqual(plain.disabled, true);
  });

  it('Kachel: wartend statt »nicht eingehängt«', () => {
    const [folder] = overviewTiles([{ key: 'ha:/srv', host: { alias: 'ha', waitingPaths: ['/srv'], onAccessPaths: ['/srv'] }, path: '/srv' }], []);
    assert.equal(folder.subtitle, 'Ordner · Wartet auf Zugriff');
    const [idle] = overviewTiles([{ key: 'ha:/etc', host: { alias: 'ha' }, path: '/etc' }], []);
    assert.equal(idle.subtitle, 'Ordner · nicht eingehängt');
  });

  it('mountResultText beschreibt jedes Ergebnis', () => {
    assert.equal(mountResultText({ status: 'moved' }), 'umgezogen');
    assert.equal(mountResultText({ status: 'busy', from: '~/mnt' }), 'belegt – bleibt vorerst in ~/mnt');
    assert.equal(mountResultText({ status: 'failed', message: 'kaputt' }), 'Aushängen fehlgeschlagen: kaputt');
    assert.equal(mountResultText({ status: 'remount_failed', message: 'weg' }), 'Wiedereinhängen fehlgeschlagen: weg');
    assert.equal(mountResultText({ status: 'skipped', message: 'Host nicht in der SSH-Konfiguration' }), 'übersprungen: Host nicht in der SSH-Konfiguration');
    assert.equal(mountResultText({ status: 'link_blocked' }), 'Link im neuen Verzeichnis belegt – Freigabe bleibt über /run/ssm-cifs erreichbar');
  });
});

describe('friendlyError', () => {
  // Übersetzte Meldungen: eigener Titel und Hinweis, der Rohtext bleibt als »Technische Meldung« (raw).
  const translated = [
    ['ssh: connect to host x port 22: Connection refused', undefined, 'Server lehnt die Verbindung ab', 'Läuft der SSH-Dienst?'],
    ['ssh: connect to host x port 22: Connection timed out', undefined, 'Server nicht erreichbar', 'Ist er eingeschaltet und im Netz?'],
    ['ssh: connect to host x port 22: No route to host', undefined, 'Server nicht erreichbar', 'Ist er eingeschaltet und im Netz?'],
    ['mount error(113): could not connect to 10.0.0.1', undefined, 'Server nicht erreichbar', 'Ist er eingeschaltet und im Netz?'],
    ['Server nas.test ist nicht erreichbar.', 'UNREACHABLE', 'Server nicht erreichbar', 'Ist er eingeschaltet und im Netz?'],
    ['WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!', undefined, 'Host-Schlüssel hat sich geändert', 'Eintrag in ~/.ssh/known_hosts prüfen.'],
    ['Host key verification failed.', undefined, 'Host-Schlüssel hat sich geändert', 'Eintrag in ~/.ssh/known_hosts prüfen.'],
    ['x@y: Permission denied (publickey).', undefined, 'Anmeldung fehlgeschlagen', 'Benutzer und Passwort prüfen.'],
    ['authentication failure', undefined, 'Anmeldung fehlgeschlagen', 'Benutzer und Passwort prüfen.'],
    ['umount: /home/u/mnt/ha: target is busy.', 'BUSY', 'Ordner ist noch belegt', 'Eine Datei darin ist noch geöffnet, z. B. in VS Code oder einem Terminal.'],
    ['Zeitüberschreitung beim Aushängen.', 'TIMEOUT', 'Zeitüberschreitung', 'Der Server antwortet nicht rechtzeitig.']
  ];
  for (const [text, code, title, hint] of translated) {
    it(`übersetzt ${code ?? text}`, () => assert.deepEqual(friendlyError({ text, code }), { title, hint, raw: text }));
  }

  it('BUSY hat Vorrang vor dem Rohtext', () => {
    assert.equal(friendlyError({ text: 'Connection refused', code: 'BUSY' }).title, 'Ordner ist noch belegt');
  });

  it('BUSY wiederholt den Titel nicht als Hinweis', () => {
    const { title, hint } = friendlyError({ text: 'umount: target is busy', code: 'BUSY' });
    assert.ok(!hint.toLowerCase().includes(title.toLowerCase()), hint);
  });

  it('TIMEOUT wird über den Code erkannt, auch ohne englisches Muster', () => {
    assert.equal(friendlyError({ text: 'Zeitüberschreitung.', code: 'TIMEOUT' }).title, 'Zeitüberschreitung');
  });

  // Host-Schlüssel: Der Servertext nennt die Handlung (»per `ssh alias` verbinden«) und ist selbst der Hinweis.
  for (const [code, text] of [
    ['HOSTKEY_UNKNOWN', 'Host-Schlüssel unbekannt – einmal im Terminal per `ssh ha` verbinden und bestätigen.'],
    ['HOSTKEY', 'Der Hostschlüssel des Servers hat sich geändert oder ist nicht bestätigt. Verbindung abgelehnt.']
  ]) {
    it(`${code}: Host-Schlüssel-Titel, Servertext als Hinweis`, () => {
      assert.deepEqual(friendlyError({ text, code }), { title: 'Host-Schlüssel nicht bestätigt', hint: text, raw: '' });
    });
  }

  // Rückfall: »Aktion fehlgeschlagen« plus Rohtext sichtbar, keine zugeklappte Technische Meldung.
  const fallback = [
    ['Freigabe für andere Benutzer nicht erlaubt: In /etc/fuse.conf fehlt »user_allow_other«.', 'MOUNT_FAILED'],
    ['Freigabe Filme auf nas.test: vermutlich spricht der Server nur SMB1.', 'MOUNT_FAILED'],
    ['sshfs nicht gefunden – Paket sshfs installieren.', 'NOT_INSTALLED'],
    ['Ziel ist schon vergeben an ha.', 'CONFLICT'],
    ['irgendetwas Unbekanntes', undefined],
    // Lokales »Permission denied« (Mountpunkt, FUSE) ist keine fehlgeschlagene Anmeldung.
    ['fuse: failed to open mountpoint for reading: Permission denied', 'MOUNT_FAILED'],
    ['mount: /home/u/mnt/ha: Permission denied.', 'MOUNT_FAILED']
  ];
  for (const [text, code] of fallback) {
    it(`Rückfall zeigt den Rohtext: ${text}`, () => {
      assert.deepEqual(friendlyError({ text, code }), { title: 'Aktion fehlgeschlagen', hint: text, raw: '' });
    });
  }

  it('ohne Text nur der Titel', () => {
    assert.deepEqual(friendlyError({}), { title: 'Aktion fehlgeschlagen', hint: '', raw: '' });
    assert.deepEqual(friendlyError(), { title: 'Aktion fehlgeschlagen', hint: '', raw: '' });
  });

  it('ohne Rückfall-Titel ist die Meldung selbst der Text (globale Fehler)', () => {
    const text = 'Gruppe "Büro" existiert bereits.';
    assert.deepEqual(friendlyError({ text }, { fallbackTitle: '' }), { title: '', hint: text, raw: '' });
  });

  it('ohne Rückfall-Titel bleiben erkannte Muster übersetzt', () => {
    assert.equal(friendlyError({ text: 'Connection refused' }, { fallbackTitle: '' }).title, 'Server lehnt die Verbindung ab');
  });
});

describe('Verlauf im Detailkopf', () => {
  const recent = [
    { kind: 'ssh', alias: 'ha', at: 1 },
    { kind: 'ssh', alias: 'ha', path: '/opt/fhem', at: 2 },
    { kind: 'smb', host: 'nas.test', share: 'Musik', at: 3 }
  ];
  const deps = (log, { fail = false, refreshFails = false } = {}) => ({
    api: {
      deleteRecent: async (entry) => {
        log.push(['delete', entry]);
        if (fail) throw new Error('kaputt');
      }
    },
    onRefresh: async () => {
      log.push(['refresh']);
      if (refreshFails) throw new Error('weg');
    },
    onError: (msg) => log.push(['error', msg])
  });

  it('recentMenuExtra: Eintrag nur, wenn das Ziel im Verlauf steht (Abgleich über entryKey)', () => {
    const labels = (alias, path) => recentMenuExtra(recent, entryFromAlias(alias, path), deps([])).map((i) => i.label);
    assert.deepEqual(labels('HA'), ['Aus Verlauf entfernen']);
    assert.deepEqual(labels('ha', '/opt/fhem'), ['Aus Verlauf entfernen']);
    assert.deepEqual(labels('nas.test/musik'), ['Aus Verlauf entfernen']);
    assert.deepEqual(labels('ha', '/opt'), []);
    assert.deepEqual(labels('web1'), []);
    assert.deepEqual(recentMenuExtra(undefined, entryFromAlias('ha'), deps([])), []);
  });

  it('recentMenuExtra: Klick entfernt den Verlaufseintrag und lädt neu', async () => {
    const log = [];
    const [item] = recentMenuExtra(recent, entryFromAlias('ha', '/opt/fhem'), deps(log));
    await item.onSelect();
    assert.deepEqual(log, [['delete', recent[1]], ['refresh']]);
  });

  it('mutateAndRefresh: bei Fehler erst neu laden, dann melden; Neuladen-Fehler bleiben still', async () => {
    const log = [];
    const d = deps(log, { refreshFails: true });
    await mutateAndRefresh(() => Promise.reject(new Error('')), 'Ersatztext', d);
    await mutateAndRefresh(() => Promise.reject(new Error('Server sagt nein')), 'Ersatztext', d);
    assert.deepEqual(log, [['refresh'], ['error', 'Ersatztext'], ['refresh'], ['error', 'Server sagt nein']]);
    const failed = [];
    const [item] = recentMenuExtra(recent, entryFromAlias('ha'), deps(failed, { fail: true }));
    await item.onSelect();
    assert.deepEqual(failed, [['delete', recent[0]], ['refresh'], ['error', 'kaputt']]);
  });
});

describe('homeDir und tildePath', () => {
  const groups = [{ name: '', hosts: [
    { alias: 'fremd', managed: false, sourceFile: '/home/p/.ssh/config' },
    { alias: 'eigen', managed: true, sourceFile: '/home/p/.ssh/hostbuddy.config' }
  ] }];

  it('homeDir leitet das Home-Verzeichnis aus der eigenen Datei ab', () => {
    assert.equal(homeDir(groups), '/home/p');
  });

  it('homeDir liefert null ohne eigenen Host oder bei unerwartetem Pfad', () => {
    assert.equal(homeDir([{ name: '', hosts: [groups[0].hosts[0]] }]), null);
    assert.equal(homeDir([{ name: '', hosts: [{ alias: 'x', managed: true, sourceFile: '/etc/x.config' }] }]), null);
    assert.equal(homeDir([]), null);
  });

  it('tildePath kürzt Pfade unter dem Home-Verzeichnis', () => {
    assert.equal(tildePath('/home/p/.ssh/config', '/home/p'), '~/.ssh/config');
    assert.equal(tildePath('/home/p', '/home/p'), '~');
  });

  it('homeRelative: Eingabe im Ziel-Dialog als Pfad unter ~/ (ohne das ~/)', () => {
    const home = '/home/p';
    assert.equal(homeRelative('projekte/x', home), 'projekte/x');
    assert.equal(homeRelative('~/projekte/x', home), 'projekte/x');
    assert.equal(homeRelative('/home/p/tmp/blablub123', home), 'tmp/blablub123');
    // Absoluter Pfad außerhalb des Home: gemeint ist derselbe Pfad unter ~/.
    assert.equal(homeRelative('/tmp/blablub123', home), 'tmp/blablub123');
    assert.equal(homeRelative('  ./a/b/  ', home), 'a/b');
    assert.equal(homeRelative('//a', home), 'a');
    // Ein anderer Benutzer mit gleichem Anfang ist nicht das eigene Home.
    assert.equal(homeRelative('/home/pp/x', home), 'home/pp/x');
  });

  it('homeRelative: Home selbst, ~ und leere Eingabe ergeben leer (Standard)', () => {
    for (const raw of ['', '   ', '~', '~/', '/', '/home/p', '/home/p/']) assert.equal(homeRelative(raw, '/home/p'), '', raw);
    // Ohne bekanntes Home wird nur ~/ bzw. / vorn entfernt.
    assert.equal(homeRelative('/home/p/x', null), 'home/p/x');
    assert.equal(homeRelative('~/x', null), 'x');
  });

  it('tildePath lässt andere Pfade und fehlendes Home unverändert', () => {
    assert.equal(tildePath('/etc/ssh/ssh_config', '/home/p'), '/etc/ssh/ssh_config');
    assert.equal(tildePath('/home/pp/.ssh/config', '/home/p'), '/home/pp/.ssh/config');
    assert.equal(tildePath('/home/p/.ssh/config', null), '/home/p/.ssh/config');
  });
});
