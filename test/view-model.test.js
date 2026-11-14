import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIONS,
  NARROW_QUERY,
  aliasKey,
  effectiveView,
  endpointLabel,
  findHostInGroups,
  hostActions,
  mountedHosts,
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
    assert.deepEqual(hostActions({ mounted: true }), ['code', 'files', 'remote', 'unmount']);
    assert.deepEqual(hostActions({ mounted: false }), ['remote', 'mount']);
  });

  it('ACTIONS', () => {
    assert.deepEqual(Object.keys(ACTIONS), ['code', 'files', 'remote', 'unmount', 'mount']);
    assert.equal(ACTIONS.unmount.icon, '⏏');
    assert.equal(ACTIONS.mount.title, 'Einhängen');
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
