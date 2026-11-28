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
  actionMenuItems,
  aliasKey,
  effectiveView,
  endpointLabel,
  findHostInGroups,
  folderMenuItems,
  hostActions,
  isFavoritePath,
  isKeyboardTriggered,
  loginErrorText,
  mountedHosts,
  needsLogin,
  orderedCodeModes,
  pathActions,
  resolveTheme,
  sameAlias,
  smbEndpoint,
  smbShareKey,
  smbAlias,
  parseSmbAlias,
  smbEntries,
  findEntry,
  isSmbServer,
  smbServerRows,
  smbBrowserOpenByDefault,
  smbPanelSections,
  mountedItems
} from '../ui/src/lib/viewModel.js';
import { buildSmbView } from '../server/smb.js';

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

  it('hostActions', () => {
    assert.deepEqual(hostActions({ mounted: true }), ['code', 'files', 'remote', 'terminal', 'unmount', 'password']);
    assert.deepEqual(hostActions({ mounted: false }), ['remote', 'terminal', 'mount', 'password']);
  });

  it('pathActions', () => {
    assert.deepEqual(pathActions({ mounted: true }), ['code', 'files', 'remote', 'terminal']);
    assert.deepEqual(pathActions({ mounted: false }), ['remote', 'terminal']);
  });

  it('ACTIONS', () => {
    assert.deepEqual(Object.keys(ACTIONS), ['code', 'files', 'remote', 'terminal', 'unmount', 'mount', 'password']);
    assert.equal(ACTIONS.unmount.icon, '⏏');
    assert.equal(ACTIONS.mount.title, 'Einhängen');
    assert.deepEqual(ACTIONS.terminal, { icon: '>_', label: 'Terminal', title: 'Terminal öffnen' });
    assert.equal(ACTIONS.password.label, 'Passwort…');
  });

  it('DEFAULT_SETTINGS hat genau die fünf Schlüssel', () => {
    assert.deepEqual(DEFAULT_SETTINGS, { view: 'columns', buttons: 'both', theme: 'system', codeOpen: 'replace', mountedView: 'compact' });
    assert.equal(DEFAULT_SETTINGS.mountedView, 'compact');
  });

  it('orderedCodeModes setzt den Standard nach vorn', () => {
    assert.deepEqual(CODE_MODES.map((m) => m.value), ['replace', 'add', 'new']);
    assert.deepEqual(orderedCodeModes('add').map((m) => m.value), ['add', 'replace', 'new']);
    assert.deepEqual(orderedCodeModes('new').map((m) => m.value), ['new', 'replace', 'add']);
    assert.deepEqual(orderedCodeModes('x'), CODE_MODES);
    assert.equal(CODE_MODES[0].label, 'Im ssh-mounter-Fenster ersetzen');
  });

  it('actionMenuItems beschriftet und ruft run mit dem Schlüssel', () => {
    const calls = [];
    const items = actionMenuItems(['code', 'terminal'], (k) => calls.push(k));
    assert.deepEqual(items.map((i) => i.label), ['Code', 'Terminal']);
    items[1].onSelect();
    assert.deepEqual(calls, ['terminal']);
  });

  it('isFavoritePath erkennt Favoriten exakt und toleriert fehlende Liste', () => {
    assert.equal(isFavoritePath({ favorites: ['/etc', '/srv'] }, '/srv'), true);
    assert.equal(isFavoritePath({ favorites: ['/etc', '/srv'] }, '/srv/app'), false);
    assert.equal(isFavoritePath({ favorites: [] }, '/srv'), false);
    assert.equal(isFavoritePath({}, '/srv'), false);
  });

  it('folderMenuItems hängt den Favoriteneintrag an', () => {
    const runs = [];
    let toggled = 0;
    const make = (host, isFavorite) =>
      folderMenuItems({
        host,
        path: '/srv',
        isFavorite,
        run: (k) => runs.push(k),
        toggleFavorite: () => toggled++
      });
    assert.deepEqual(make({ mounted: true }, false).map((i) => i.label), [
      'Code', 'Dateien', 'Remote', 'Terminal', '★ Als Favorit setzen'
    ]);
    const unmounted = make({ mounted: false }, true);
    assert.deepEqual(unmounted.map((i) => i.label), ['Remote', 'Terminal', '★ Als Favorit entfernen']);
    unmounted[0].onSelect();
    assert.deepEqual(runs, ['remote']);
    assert.equal(toggled, 0);
    unmounted[2].onSelect();
    assert.equal(toggled, 1);
  });

  it('mountedHosts', () => {
    const list = mountedHosts(groups);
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

  it('smbShareKey und smbEndpoint', () => {
    assert.equal(smbShareKey('NAS.local', 'Meine Fotos'), 'nas.local/meine fotos');
    assert.equal(smbEndpoint({ host: 'nas', user: 'max' }), 'max@nas');
    assert.equal(smbEndpoint({ host: 'nas' }), 'nas');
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
      kind: 'smb', alias: 'nas/Filme', host: 'nas', share: 'Filme', title: 'nas / Filme',
      hostName: 'nas', user: 'max', mounted: true, mountpoint: '/g/a', linkPath: undefined, favorites: []
    });
    assert.equal(entries[0].hosts[1].alias, 'nas/Musik');
    const anon = smbEntries([{ host: 'nas', user: '', shares: [{ name: 'A', mounted: false }] }]);
    assert.equal(anon[0].hosts[0].user, undefined);
  });

  it('hostActions, pathActions und endpointLabel kennen SMB', () => {
    const [{ hosts }] = smbEntries(smb);
    assert.deepEqual(hostActions(hosts[0]), ['code', 'files', 'unmount']);
    assert.deepEqual(hostActions(hosts[1]), ['mount']);
    assert.deepEqual(pathActions(hosts[0]), []);
    assert.equal(endpointLabel(hosts[0]), 'max@nas');
    const anon = smbEntries([{ host: 'nas', shares: [{ name: 'A' }] }]);
    assert.equal(endpointLabel(anon[0].hosts[0]), 'nas');
    assert.deepEqual(hostActions({ alias: 'a', mounted: true }), ['code', 'files', 'remote', 'terminal', 'unmount', 'password']);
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
  const server = { kind: 'smb-server', alias: 'smb:nas', host: 'nas', user: 'max', mounted: true, mountedCount: 1, favorites: ['Musik'] };
  const data = [{ host: 'nas', user: 'max', favorites: ['Musik'], shares: [{ name: 'Filme', mounted: true, mountpoint: '/m/Filme' }, { name: 'Musik', mounted: false }] }];

  it('isSmbServer und Aktionen', () => {
    assert.equal(isSmbServer(server), true);
    assert.equal(isSmbServer({ kind: 'smb' }), false);
    assert.equal(isSmbServer(undefined), false);
    assert.deepEqual(hostActions({ kind: 'smb-server' }), ['password']);
    assert.deepEqual(pathActions({ kind: 'smb-server' }), []);
    assert.deepEqual(hostActions({ kind: 'smb', mounted: false }), ['mount']);
    assert.equal(parseSmbAlias('smb:nas'), null);
  });

  it('smbServerRows ohne Browser: Favoriten und Eingehängte', () => {
    const rows = smbServerRows(server, data, { browserOpen: false });
    assert.deepEqual(rows.map((r) => [r.name, r.mounted, r.favorite]), [['Filme', true, false], ['Musik', false, true]]);
    assert.equal(rows[0].host.alias, 'nas/Filme');
    assert.equal(rows[0].host.kind, 'smb');
    assert.equal(rows[0].mountpoint, '/m/Filme');
  });

  it('smbServerRows mit Browser, Waisen-Favorit und Schreibweise', () => {
    const more = [{ host: 'nas', favorites: ['Musik'], shares: [{ name: 'Filme', mounted: true }, { name: 'Musik', mounted: false }, { name: 'Zeug', mounted: false }] }];
    assert.deepEqual(smbServerRows(server, more, { browserOpen: true }).map((r) => r.name), ['Filme', 'Musik', 'Zeug']);
    assert.equal(smbServerRows(server, more, { browserOpen: false }).some((r) => r.name === 'Zeug'), false);
    const weg = { ...server, favorites: ['Weg'] };
    const rows = smbServerRows(weg, [{ host: 'nas', favorites: ['Weg'], shares: [] }], { browserOpen: false });
    assert.deepEqual(rows.map((r) => [r.name, r.mounted, r.favorite]), [['Weg', false, true]]);
    const dup = smbServerRows({ ...server, favorites: ['filme'] }, data, { browserOpen: true });
    assert.equal(dup.filter((r) => r.name.toLowerCase() === 'filme').length, 1);
    assert.equal(dup.find((r) => r.name.toLowerCase() === 'filme').name, 'filme');
    assert.equal(dup.find((r) => r.name.toLowerCase() === 'filme').favorite, true);
  });

  it('smbServerRows ohne Serverdaten nutzt serverHost.favorites', () => {
    const rows = smbServerRows(server, [], { browserOpen: true });
    assert.deepEqual(rows.map((r) => [r.name, r.mounted, r.favorite]), [['Musik', false, true]]);
  });

  it('smbBrowserOpenByDefault', () => {
    assert.equal(smbBrowserOpenByDefault({ favorites: [], mountedCount: 0 }, []), true);
    assert.equal(smbBrowserOpenByDefault({ favorites: ['A'], mountedCount: 0 }, []), false);
    assert.equal(smbBrowserOpenByDefault({ favorites: [], mountedCount: 1 }, []), false);
  });

  it('mountedItems compact und single', () => {
    const g = [{ name: '', hosts: [{ alias: 'b', mounted: true }, { alias: 'a', mounted: false }, { ...server, mountedCount: 2 }, { ...server, alias: 'smb:leer', host: 'leer', mounted: false, mountedCount: 0 }] }];
    const compact = mountedItems(g, [], 'compact');
    assert.deepEqual(compact.map((h) => h.title ?? h.alias), ['b', 'nas · 2 eingehängt']);
    const smb2 = [{ host: 'nas', shares: [{ name: 'Filme', mounted: true }, { name: 'KVM', mounted: true }] }];
    const single = mountedItems(g, smb2, 'single');
    assert.deepEqual(single.map((h) => h.alias), ['b', 'nas/Filme', 'nas/KVM']);
    const two = [{ host: 'nas1', shares: [{ name: 'Filme', mounted: true }] }, { host: 'nas2', shares: [{ name: 'Filme', mounted: true }] }];
    assert.deepEqual(mountedItems([], two, 'single').map((h) => h.alias), ['nas1/Filme', 'nas2/Filme']);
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

  it('hostActions enthält password für SSH-Hosts und SMB-Server, nicht für Freigaben', () => {
    // SSH-Hosts: password wird angehängt
    assert.deepEqual(hostActions({ mounted: false }), ['remote', 'terminal', 'mount', 'password']);
    assert.deepEqual(hostActions({ mounted: true }), ['code', 'files', 'remote', 'terminal', 'unmount', 'password']);
    // SMB-Server: nur password
    assert.deepEqual(hostActions({ kind: 'smb-server' }), ['password']);
    // SMB-Freigaben: unverändert
    assert.deepEqual(hostActions({ kind: 'smb', mounted: false }), ['mount']);
    assert.deepEqual(hostActions({ kind: 'smb', mounted: true }), ['code', 'files', 'unmount']);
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
