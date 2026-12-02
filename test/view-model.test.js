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
  NARROW_QUERY,
  aliasKey,
  effectiveView,
  endpointLabel,
  findHostInGroups,
  isFavoritePath,
  isKeyboardTriggered,
  loginErrorText,
  needsLogin,
  orderedCodeModes,
  failureApplies,
  folderErrorApplies,
  hostLineHidesError,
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
  starAction,
  pinAction,
  smbShareHost,
  resolveEntries,
  matchesQuery,
  smbShareNames,
  filterGroups,
  PINNED_ZONE,
  favoriteItems,
  reorderFavorites,
  TABS,
  initialTab,
  targetMenuItems,
  configLocked,
  persistAction,
  rowTarget,
  portFromInput,
  defaultMountPath,
  canSetTarget,
  targetInfo,
  mountResultText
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
    assert.equal(ACTIONS.password.label, 'Passwort…');
  });

  it('DEFAULT_SETTINGS hat genau die fünf Schlüssel', () => {
    assert.deepEqual(DEFAULT_SETTINGS, { view: 'columns', buttons: 'both', theme: 'system', codeOpen: 'replace', recentLimit: 10 });
    assert.deepEqual(RECENT_LIMITS, [5, 10, 15, 20]);
  });

  it('orderedCodeModes setzt den Standard nach vorn', () => {
    assert.deepEqual(CODE_MODES.map((m) => m.value), ['replace', 'add', 'new']);
    assert.deepEqual(orderedCodeModes('add').map((m) => m.value), ['add', 'replace', 'new']);
    assert.deepEqual(orderedCodeModes('new').map((m) => m.value), ['new', 'replace', 'add']);
    assert.deepEqual(orderedCodeModes('x'), CODE_MODES);
    assert.equal(CODE_MODES[0].label, 'Im HostDock-Fenster ersetzen');
    assert.equal(CODE_MODES[1].label, 'Zusätzlich ins HostDock-Fenster');
  });

  it('Aktions-Menüpunkte beschriften und rufen run mit dem Schlüssel', () => {
    const calls = [];
    const target = { kind: 'ssh', actions: ['code', 'terminal'], canPin: false, canPersist: false };
    const items = targetMenuItems(target, (k) => calls.push(k));
    assert.deepEqual(items.map((i) => i.label), ['Code', 'Terminal', 'Ziel ändern…']);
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

  it('hostLineHidesError: die Host-Zeile der Liste blendet nur Ordnerfehler aus', () => {
    assert.equal(hostLineHidesError({ path: undefined }, { error: 'busy', failedPath: '/opt' }), true);
    assert.equal(hostLineHidesError({ path: undefined }, { error: 'Host-Fehler', failedPath: '' }), false);
    assert.equal(hostLineHidesError({ path: '/opt' }, { error: 'busy', failedPath: '/opt' }), false);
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

  it('effectiveView', () => {
    assert.equal(effectiveView('columns', true), 'list');
    assert.equal(effectiveView('columns', false), 'columns');
    assert.equal(effectiveView('list', false), 'list');
    assert.equal(NARROW_QUERY, '(max-width: 799px)');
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

  it('smbServerRows ohne Browser: Favoriten und Eingehängte', () => {
    const rows = smbServerRows(server, data, { browserOpen: false });
    assert.deepEqual(rows.map((r) => [r.name, r.mounted, r.favorite]), [['Musik', false, true], ['Filme', true, false]]);
    assert.equal(rows[1].host.alias, 'nas/Filme');
    assert.equal(rows[1].host.kind, 'smb');
    assert.deepEqual(rows.map((r) => [r.host.favorite, r.host.pinned]), [[true, true], [false, false]]);
    assert.equal(rows[1].host.mountpoint, '/m/Filme');
  });

  it('smbServerRows mit Browser, Waisen-Favorit und Schreibweise', () => {
    const more = [{ host: 'nas', favorites: ['Musik'], shares: [{ name: 'Filme', mounted: true }, { name: 'Musik', mounted: false }, { name: 'Zeug', mounted: false }] }];
    assert.deepEqual(smbServerRows(server, more, { browserOpen: true }).map((r) => r.name), ['Musik', 'Filme', 'Zeug']);
    assert.equal(smbServerRows(server, more, { browserOpen: false }).some((r) => r.name === 'Zeug'), false);
        const rows = smbServerRows(server, [{ host: 'nas', favorites: ['Weg'], shares: [] }], { browserOpen: false });
    assert.deepEqual(rows.map((r) => [r.name, r.mounted, r.favorite]), [['Weg', false, true]]);
    const dup = smbServerRows(server, [{ ...data[0], favorites: ['filme'] }], { browserOpen: true });
    assert.equal(dup.filter((r) => r.name.toLowerCase() === 'filme').length, 1);
    assert.equal(dup.find((r) => r.name.toLowerCase() === 'filme').name, 'filme');
    assert.equal(dup.find((r) => r.name.toLowerCase() === 'filme').favorite, true);
  });

  it('smbServerRows ohne Serverdaten liefert keine Zeilen', () => {
    assert.deepEqual(smbServerRows(server, [], { browserOpen: true }), []);
  });

  it('smbServerRows ordnet Favoriten in der Reihenfolge von favorites (alphabetisch aus withFavorites)', () => {
    const d = [{ host: 'nas', favorites: ['alpha', 'Zeta'], shares: [{ name: 'Alpha', mounted: false }, { name: 'Zeta', mounted: true }, { name: 'Mid', mounted: true }] }];
    const rows = smbServerRows(server, d, { browserOpen: true });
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
    assert.deepEqual(TABS[0], { id: 'pinned', label: 'Pinned', icon: 'pin' });
    assert.deepEqual(TABS.map((t) => t.id), ['pinned', 'recent', 'all']);
    assert.equal(initialTab('recent', 0), 'recent');
    assert.equal(initialTab(null, 2), 'pinned');
    assert.equal(initialTab(undefined, 0), 'all');
    assert.equal(initialTab('quatsch', 3), 'pinned');
  });
});

describe('targetMenuItems', () => {
  const labels = (items) => items.map((i) => i.label);
  const recorder = () => {
    const calls = [];
    return { calls, run: (key, opts) => calls.push(opts === undefined ? [key] : [key, opts]) };
  };

  it('Host: Aktionen der Art mit Passwort, Pin und Anker (kein Stern), danach extra', () => {
    const { calls, run } = recorder();
    const extra = [{ label: 'Aus Verlauf entfernen', onSelect: () => calls.push(['extra']) }];
    const items = targetMenuItems(mountTarget({ alias: 'web1', mounted: false, pinned: false, persistent: false }), run, { extra });
    assert.deepEqual(labels(items), [
      'Remote', 'Terminal', 'Einhängen', 'Passwort…', 'Pinnen', '⚓ Dauerhaft einhängen', 'Ziel ändern…', 'Aus Verlauf entfernen'
    ]);
    items.forEach((i) => i.onSelect());
    assert.deepEqual(calls, [
      ['remote'], ['terminal'], ['mount'], ['password'],
      ['favorite', { level: 1 }],
      ['persist', { persistent: true, mounted: false }],
      ['target'],
      ['extra']
    ]);
    const on = targetMenuItems(mountTarget({ alias: 'web1', mounted: true, pinned: true, persistent: true }), () => {});
    assert.deepEqual(labels(on), [
      'Code', 'Dateien', 'Remote', 'Terminal', 'Aushängen', 'Passwort…', 'Nicht mehr pinnen', '⚓ Nicht mehr dauerhaft', 'Ziel ändern…'
    ]);
  });

  it('Ordner im Baum: Ordner-Aktionen ohne Passwort, Ordner-Stern und Pin über favorite, Anker', () => {
    const host = { alias: 'fhem', mounted: true, favorites: ['/srv'], mounts: [], persistentPaths: [] };
    const { calls, run } = recorder();
    const items = targetMenuItems(mountTarget(host, '/srv'), run);
    assert.deepEqual(labels(items), [
      'Code', 'Dateien', 'Remote', 'Terminal', 'Einhängen', '★ Als Favorit entfernen', 'Pinnen', '⚓ Dauerhaft einhängen', 'Ziel ändern…'
    ]);
    items[0].onSelect();
    items[5].onSelect();
    items[6].onSelect();
    items[7].onSelect();
    assert.deepEqual(calls, [
      ['code'], ['favorite', { level: 0 }], ['favorite', { level: 1 }], ['persist', { persistent: true, mounted: false }]
    ]);
    const plain = targetMenuItems(mountTarget({ alias: 'fhem', mounted: false }, '/srv'), () => {});
    assert.deepEqual(labels(plain), ['Remote', 'Terminal', 'Einhängen', '★ Als Favorit setzen', 'Pinnen', '⚓ Dauerhaft einhängen', 'Ziel ändern…']);
  });

  it('Ordner »/«: Ordner-Aktionen des ganzen Hosts, weder Stern noch Pin (auch bei gepinntem Host)', () => {
    const host = { alias: 'fhem', mounted: true, pinned: true, persistent: true, favorites: [], mounts: [] };
    const items = targetMenuItems(mountTarget(host, '/'), () => {});
    assert.deepEqual(labels(items), [
      'Code', 'Dateien', 'Remote', 'Terminal', 'Aushängen', '⚓ Nicht mehr dauerhaft'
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
      const menu = (target) => labels(targetMenuItems(target, () => {}));
      const expected = ['Code', 'Dateien', 'Remote', 'Terminal', 'Aushängen', '★ Als Favorit entfernen', 'Pinnen', '⚓ Nicht mehr dauerhaft', 'Ziel ändern…'];
      assert.deepEqual(menu(rowTarget(row)), expected, 'Eingehängt');
      assert.deepEqual(menu(mountTarget(host, '/opt/fhem')), expected, 'Baum und Favoriten');
    }
    const { calls, run } = recorder();
    const host = { alias: 'fhem', mounted: false, mounts: [{ path: '/opt/fhem', mountpoint: '/m/x' }], persistentPaths: [], favorites: [] };
    const items = targetMenuItems(mountTarget(host, '/opt/fhem'), run);
    items.find((i) => i.label.startsWith('⚓')).onSelect();
    assert.deepEqual(calls, [['persist', { persistent: true, mounted: true }]]);
  });

  it('SMB-Freigabe: Aktionen der Art, Stern, Pin und Anker', () => {
    const server = { host: 'nas', favorites: ['Filme'], persistentShares: [] };
    const share = smbShareHost(server, 'Filme', { name: 'Filme', mounted: true, mountpoint: '/m/nas' });
    const { calls, run } = recorder();
    const items = targetMenuItems(mountTarget(share), run);
    assert.deepEqual(labels(items), ['Code', 'Dateien', 'Aushängen', '★ Als Favorit entfernen', 'Pinnen', '⚓ Dauerhaft einhängen', 'Ziel ändern…']);
    items[3].onSelect();
    items[4].onSelect();
    assert.deepEqual(calls, [['favorite', { level: 0 }], ['favorite', { level: 1 }]]);
    const notLoaded = smbShareHost({ host: 'nas' }, 'Musik');
    assert.deepEqual(labels(targetMenuItems(mountTarget(notLoaded), () => {})), ['Einhängen', '★ Als Favorit setzen', 'Pinnen', '⚓ Dauerhaft einhängen', 'Ziel ändern…']);
  });

  it('starAction und pinAction berechnen die Zielstufe', () => {
    const t = (favorite, pinned, canFavorite = true) => ({ favorite, pinned, canFavorite, canPin: true });
    assert.deepEqual(starAction(t(false, false)), ['favorite', { level: 2 }]);
    assert.deepEqual(starAction(t(true, true)), ['favorite', { level: 0 }]);
    assert.deepEqual(pinAction(t(true, false)), ['favorite', { level: 1 }]);
    assert.deepEqual(pinAction(t(true, true)), ['favorite', { level: 2 }]);
    assert.deepEqual(pinAction(t(false, true, false)), ['favorite', { level: 0 }]);
    assert.equal(starAction(t(false, false, false)), null);
    assert.equal(pinAction({ favorite: false, pinned: false, canFavorite: false, canPin: false }), null);
  });

  it('starAction, pinAction und persistAction je Art: Stern und Anker je Art', () => {
    const fhem = { alias: 'fhem', mounted: true, pinned: true, persistent: false, favorites: ['/srv'], mounts: [], persistentPaths: ['/srv'] };
    assert.equal(starAction(mountTarget(fhem)), null);
    assert.deepEqual(pinAction(mountTarget(fhem)), ['favorite', { level: 0 }]);
    assert.deepEqual(starAction(mountTarget(fhem, '/srv')), ['favorite', { level: 0 }]);
    assert.deepEqual(starAction(mountTarget(fhem, '/etc')), ['favorite', { level: 2 }]);
    assert.deepEqual(pinAction(mountTarget(fhem, '/etc')), ['favorite', { level: 1 }]);
    assert.equal(starAction(mountTarget(fhem, '/')), null);
    assert.equal(pinAction(mountTarget(fhem, '/')), null);
    assert.deepEqual(persistAction(mountTarget(fhem)), ['persist', { persistent: true, mounted: true }]);
    assert.deepEqual(persistAction(mountTarget(fhem, '/srv')), ['persist', { persistent: false, mounted: false }]);
    const server = { kind: 'smb-server', alias: 'smb:nas', host: 'nas', mounted: true };
    assert.equal(starAction(mountTarget(server)), null);
    assert.deepEqual(pinAction(mountTarget(server)), ['favorite', { level: 1 }]);
    assert.equal(persistAction(mountTarget(server)), null);
    const share = smbShareHost({ host: 'nas', favorites: [] }, 'Filme');
    assert.deepEqual(starAction(mountTarget(share)), ['favorite', { level: 2 }]);
    assert.deepEqual(pinAction(mountTarget(share)), ['favorite', { level: 1 }]);
  });

  it('unvollständige SSH-Konfiguration (disabled): Stern und Anker von SSH-Zielen gesperrt, sonst nichts', () => {
    const lockedLabels = (items) => items.filter((i) => i.disabled).map((i) => i.label);
    const fhem = { alias: 'fhem', mounted: true, favorites: ['/srv'], mounts: [], persistentPaths: [] };
    const share = smbShareHost({ host: 'nas', favorites: ['Filme'] }, 'Filme', { name: 'Filme', mounted: true });
    const server = { kind: 'smb-server', alias: 'smb:nas', host: 'nas', mounted: true };
    const locked = ['Pinnen', '⚓ Dauerhaft einhängen', 'Ziel ändern…'];
    assert.deepEqual(lockedLabels(targetMenuItems(mountTarget(fhem), () => {}, { disabled: true })), locked);
    assert.deepEqual(lockedLabels(targetMenuItems(mountTarget(fhem, '/srv'), () => {}, { disabled: true })), [
      '★ Als Favorit entfernen', 'Pinnen', '⚓ Dauerhaft einhängen', 'Ziel ändern…'
    ]);
    assert.deepEqual(lockedLabels(targetMenuItems(mountTarget(fhem, '/'), () => {}, { disabled: true })), ['⚓ Dauerhaft einhängen']);
    assert.deepEqual(lockedLabels(targetMenuItems(mountTarget(share), () => {}, { disabled: true })), []);
    assert.deepEqual(lockedLabels(targetMenuItems(mountTarget(server), () => {}, { disabled: true })), []);
    // Vollständige Konfiguration: kein Eintrag trägt disabled (Menüs wie bisher).
    assert.ok(targetMenuItems(mountTarget(fhem), () => {}).every((i) => !('disabled' in i)));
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

  it('SMB-Server: Passwort und Pin, weder Stern noch Anker', () => {
    const server = { kind: 'smb-server', alias: 'smb:nas', host: 'nas', mounted: true, pinned: true, persistent: true };
    const extra = [{ label: 'Aus Verlauf entfernen', onSelect: () => {} }];
    assert.deepEqual(labels(targetMenuItems(mountTarget(server), () => {})), ['Passwort…', 'Nicht mehr pinnen']);
    assert.deepEqual(labels(targetMenuItems(mountTarget(server), () => {}, { extra })), ['Passwort…', 'Nicht mehr pinnen', 'Aus Verlauf entfernen']);
  });

  it('Zeilen: Teilmount mit Ordnermenü und Ordner-Stern, sonst Eintragsmenü plus extra', () => {
    const host = { alias: 'fhem', mounted: false, favorites: ['/opt/a'], mounts: [{ path: '/opt/a', mountpoint: '/m/x' }] };
    const { calls, run } = recorder();
    const extra = [{ label: 'Aus Verlauf entfernen', onSelect: () => {} }];
    const folder = targetMenuItems(mountTarget(host, '/opt/a'), run);
    assert.deepEqual(labels(folder), ['Code', 'Dateien', 'Remote', 'Terminal', 'Aushängen', '★ Als Favorit entfernen', 'Pinnen', '⚓ Dauerhaft einhängen', 'Ziel ändern…']);
    folder[5].onSelect();
    assert.deepEqual(calls, [['favorite', { level: 0 }]]);
    assert.deepEqual(labels(targetMenuItems(mountTarget(host), run, { extra })), [
      'Remote', 'Terminal', 'Einhängen', 'Passwort…', 'Pinnen', '⚓ Dauerhaft einhängen', 'Ziel ändern…', 'Aus Verlauf entfernen'
    ]);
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

describe('portFromInput', () => {
  it('liest Zahl und Zahlstring', () => {
    assert.equal(portFromInput(2222), 2222);
    assert.equal(portFromInput('2222'), 2222);
    assert.equal(portFromInput(' 2222 '), 2222);
  });

  it('liefert bei leerer Eingabe undefined', () => {
    assert.equal(portFromInput(null), undefined);
    assert.equal(portFromInput(undefined), undefined);
    assert.equal(portFromInput(''), undefined);
    assert.equal(portFromInput('  '), undefined);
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
    assert.deepEqual(targetInfo(targets, { kind: 'ssh', alias: 'fhem', path: '/opt/fhem' }), { target: '~/p/fhem', shared: true });
    assert.deepEqual(targetInfo(targets, { kind: 'smb', host: 'NAS', share: 'filme' }), { target: '~/p/filme', shared: false });
    assert.equal(targetInfo(targets, { kind: 'ssh', alias: 'fhem' }), null);
    assert.equal(targetInfo(undefined, { kind: 'ssh', alias: 'fhem' }), null);
  });

  it('das Kontextmenü bietet »Ziel ändern…« genau bei canSetTarget', () => {
    const calls = [];
    const run = (key, opts) => calls.push([key, opts]);
    const folderItems = targetMenuItems(mountTarget(host, '/opt/fhem'), run);
    const item = folderItems.find((i) => i.label === 'Ziel ändern…');
    assert.ok(item);
    item.onSelect();
    assert.deepEqual(calls, [['target', undefined]]);
    assert.ok(!targetMenuItems(mountTarget(server), run).some((i) => i.label === 'Ziel ändern…'));
    assert.ok(!targetMenuItems(mountTarget(host, '/'), run).some((i) => i.label === 'Ziel ändern…'));
    // Bei unvollständiger SSH-Konfiguration gesperrt wie Stern, Pin und Anker.
    assert.equal(targetMenuItems(mountTarget(host), run, { disabled: true }).find((i) => i.label === 'Ziel ändern…').disabled, true);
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
    assert.deepEqual(targetInfo(targets, { kind: 'ssh', alias: 'fhem' }), { target: '~/netz/x', shared: false, invalid: true });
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
