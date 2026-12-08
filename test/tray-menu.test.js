import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildView, normalizeState } from '../server/state.js';
import { buildSmbHosts, buildSmbView } from '../server/smb.js';
import { buildTrayMenu } from '../server/trayMenu.js';

// Zwei Gruppen (Docker, Samba), »Ohne Gruppe« mit web1; SMB-Server nas mit Filme (eingehängt) und Musik.
function fixture({ codeOpen = 'replace', tray, noRemote = [], configOnly = [] } = {}) {
  const hosts = [{ alias: 'docker1' }, { alias: 'docker2' }, { alias: 'web1' }];
  const state = normalizeState({
    seeded: true,
    groups: ['Docker', 'Samba'],
    hostGroup: { docker1: 'Docker', docker2: 'Docker', 'smb:nas': 'Samba' },
    order: { Docker: ['docker1', 'docker2'] },
    smb: [{ host: 'nas' }],
    favorites: [
      { kind: 'ssh', alias: 'docker1', level: 1 },
      { kind: 'ssh', alias: 'docker1', path: '/srv', level: 1 },
      { kind: 'smb', host: 'nas', share: 'Musik', level: 1 },
      { kind: 'smb', host: 'nas', level: 1 },
      { kind: 'ssh', alias: 'weg', level: 1 }
    ],
    settings: { codeOpen },
    noRemote,
    configOnly
  });
  const sshMounted = [
    { alias: 'docker1', mountpoint: '/home/x/mnt/docker1' },
    { alias: 'docker1', mountpoint: '/home/x/mnt/docker1.opt', partial: true, remotePath: '/opt' }
  ];
  const smbMounted = [{ host: 'nas', share: 'Filme', mountpoint: '/run/ssm-cifs/mnt/1/nas/Filme' }];
  const view = buildView(hosts, state, sshMounted, buildSmbHosts(state.smb, smbMounted));
  const smbView = buildSmbView(state.smb, smbMounted, () => ['Filme', 'Musik']);
  return buildTrayMenu({
    groups: view.groups,
    favorites: state.favorites,
    persistent: state.persistent,
    smbServers: smbView.servers,
    codeOpen: view.settings.codeOpen,
    tray
  });
}

const keys = (row) => row.actions.map((a) => a.key);
const action = (row, key) => row.actions.find((a) => a.key === key);

describe('buildTrayMenu', () => {
  it('liefert ausgeblendete Abschnitte als leere Liste, groups bleibt', () => {
    const sec = (id, visible) => ({ kind: 'section', id, visible });
    const noPinned = fixture({ tray: [sec('mounted', true), sec('pinned', false), sec('all', true)] });
    assert.deepEqual(noPinned.pinned, []);
    assert.equal(noPinned.mounted.length, 3);
    assert.ok(noPinned.groups.length > 0);
    const noMounted = fixture({ tray: [sec('mounted', false), { kind: 'separator' }] });
    assert.deepEqual(noMounted.mounted, []);
    assert.ok(noMounted.pinned.length > 0);
  });

  it('listet Eingehängtes mit Code, Dateien und Aushängen', () => {
    const menu = fixture();
    assert.deepEqual(menu.mounted.map((r) => r.label), ['docker1', 'docker1: /opt', 'nas: /Filme']);
    for (const row of menu.mounted) {
      assert.deepEqual(keys(row), ['code', 'files', 'unmount']);
      assert.equal(row.status, 'mounted');
    }
    const opt = menu.mounted[1];
    assert.deepEqual(action(opt, 'code').request, {
      path: '/api/open',
      body: { alias: 'docker1', kind: 'code', mode: 'replace', path: '/opt' }
    });
    assert.deepEqual(action(opt, 'files').request, {
      path: '/api/open',
      body: { alias: 'docker1', kind: 'files', path: '/opt' }
    });
    assert.deepEqual(action(opt, 'unmount').request, { path: '/api/unmount', body: { alias: 'docker1', path: '/opt' } });
    const filme = menu.mounted[2];
    assert.deepEqual(action(filme, 'code').request, {
      path: '/api/smb/open',
      body: { host: 'nas', share: 'Filme', kind: 'code', mode: 'replace' }
    });
    assert.deepEqual(action(filme, 'unmount').request, { path: '/api/smb/unmount', body: { host: 'nas', share: 'Filme' } });
  });

  it('listet Pinned in gespeicherter Reihenfolge und lässt Unbekanntes weg', () => {
    const menu = fixture();
    assert.deepEqual(menu.pinned.map((r) => r.label), ['docker1', 'docker1: /srv', 'nas: /Musik', 'nas']);
    const [host, folder, share, server] = menu.pinned;
    assert.deepEqual(keys(host), ['terminal', 'remote', 'unmount']);
    assert.equal(host.status, 'mounted');
    assert.deepEqual(action(host, 'terminal').request, { path: '/api/open', body: { alias: 'docker1', kind: 'terminal' } });
    assert.deepEqual(action(host, 'remote').request, { path: '/api/open', body: { alias: 'docker1', kind: 'remote' } });
    assert.deepEqual(keys(folder), ['terminal', 'remote', 'mount']);
    assert.deepEqual(action(folder, 'terminal').request, {
      path: '/api/open',
      body: { alias: 'docker1', kind: 'terminal', path: '/srv' }
    });
    assert.deepEqual(action(folder, 'mount').request, { path: '/api/mount', body: { alias: 'docker1', path: '/srv' } });
    assert.deepEqual(keys(share), ['mount']);
    assert.equal(share.status, 'none');
    assert.deepEqual(action(share, 'mount').request, { path: '/api/smb/mount', body: { host: 'nas', share: 'Musik' } });
    assert.deepEqual(server.actions, [{ key: 'window' }]);
    assert.equal(server.status, 'partial');
  });

  it('gruppiert nur SSH-Hosts wie im Reiter »Alle«', () => {
    const menu = fixture();
    assert.deepEqual(
      menu.groups.map((g) => [g.name, g.rows.map((r) => r.label)]),
      [['Docker', ['docker1', 'docker2']], ['', ['web1']]]
    );
    const [docker1, docker2] = menu.groups[0].rows;
    assert.equal(docker1.status, 'mounted');
    assert.deepEqual(keys(docker1), ['terminal', 'remote', 'unmount']);
    assert.equal(docker2.status, 'none');
    assert.deepEqual(keys(docker2), ['terminal', 'remote', 'mount']);
  });

  it('lässt remote weg, wenn der Host es ausgeschaltet hat (Host und Ordner)', () => {
    const menu = fixture({ noRemote: ['docker1'] });
    const [host, folder] = menu.pinned;
    assert.deepEqual(keys(host), ['terminal', 'unmount']);
    assert.deepEqual(keys(folder), ['terminal', 'mount']);
    assert.deepEqual(keys(menu.groups[0].rows[0]), ['terminal', 'unmount']);
    assert.deepEqual(keys(menu.groups[0].rows[1]), ['terminal', 'remote', 'mount']);
  });

  it('zeigt Hosts mit »Nur Konfiguration« nirgends (#18)', () => {
    const menu = fixture({ configOnly: ['docker1'] });
    const rows = [...menu.mounted, ...menu.pinned, ...menu.groups.flatMap((g) => g.rows)];
    assert.ok(rows.length > 0);
    assert.ok(rows.every((r) => !r.label.startsWith('docker1')));
    assert.deepEqual(menu.groups[0].rows.map((r) => r.label), ['docker2']);
  });

  it('filtert gekennzeichnete Hosts auch aus übergebenen Gruppen (defensiv)', () => {
    const host = { alias: 'x', kind: 'ssh', configOnly: true, mounted: false, partial: false, mounts: [], favorites: [], pinnedPaths: [], persistentPaths: [] };
    const menu = buildTrayMenu({ groups: [{ name: 'G', hosts: [host] }], favorites: [], persistent: [], smbServers: [], codeOpen: 'replace' });
    assert.deepEqual(menu, { mounted: [], pinned: [], groups: [] });
  });

  it('vergibt eindeutige Zeilen-IDs je Abschnitt', () => {
    const menu = fixture();
    const ids = [...menu.mounted, ...menu.pinned, ...menu.groups.flatMap((g) => g.rows)].map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(menu.mounted[0].id, 'mounted:docker1');
    assert.equal(menu.groups[0].rows[0].id, 'all:docker1');
  });

  it('übernimmt den Code-Modus aus den Einstellungen', () => {
    const menu = fixture({ codeOpen: 'new' });
    const codeModes = menu.mounted.map((r) => action(r, 'code').request.body.mode);
    assert.deepEqual(codeModes, ['new', 'new', 'new']);
  });
});
