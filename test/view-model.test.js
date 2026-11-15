import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIONS,
  CODE_MODES,
  DEFAULT_SETTINGS,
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
  mountedHosts,
  orderedCodeModes,
  pathActions,
  resolveTheme,
  sameAlias
} from '../ui/src/lib/viewModel.js';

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
    assert.deepEqual(hostActions({ mounted: true }), ['code', 'files', 'remote', 'terminal', 'unmount']);
    assert.deepEqual(hostActions({ mounted: false }), ['remote', 'terminal', 'mount']);
  });

  it('pathActions', () => {
    assert.deepEqual(pathActions({ mounted: true }), ['code', 'files', 'remote', 'terminal']);
    assert.deepEqual(pathActions({ mounted: false }), ['remote', 'terminal']);
  });

  it('ACTIONS', () => {
    assert.deepEqual(Object.keys(ACTIONS), ['code', 'files', 'remote', 'terminal', 'unmount', 'mount']);
    assert.equal(ACTIONS.unmount.icon, '⏏');
    assert.equal(ACTIONS.mount.title, 'Einhängen');
    assert.deepEqual(ACTIONS.terminal, { icon: '>_', label: 'Terminal', title: 'Terminal öffnen' });
  });

  it('DEFAULT_SETTINGS hat genau die vier Schlüssel', () => {
    assert.deepEqual(DEFAULT_SETTINGS, { view: 'columns', buttons: 'both', theme: 'system', codeOpen: 'replace' });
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
