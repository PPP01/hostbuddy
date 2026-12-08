import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { KIND, KIND_TABLE, accessMarkOf, kindOf, labelParts, mountTarget, openSlots, statusIconOf, statusText } from '../ui/src/lib/mountTarget.js';
import { canSetTarget, mountedItems, rowTarget, smbShareHost } from '../ui/src/lib/viewModel.js';
import { buildSmbHosts } from '../server/smb.js';

// Ein SMB-Server, wie ihn der Server in die Ansicht legt.
const [nasServer] = buildSmbHosts([{ host: 'nas', user: 'max', domain: '' }], [{ host: 'nas', share: 'Filme' }]);
const nasData = {
  host: 'nas',
  user: 'max',
  favorites: ['Filme'],
  persistentShares: ['Filme'],
  shares: [
    { name: 'Filme', mounted: true, mountpoint: '/m/nas-Filme', linkPath: '~/mnt/nas-Filme' },
    { name: 'Musik', mounted: true, mountpoint: '/m/nas-Musik' },
    { name: 'Zeug', mounted: false }
  ]
};

describe('KIND und kindOf', () => {
  it('KIND benennt die vier Arten und ist eingefroren', () => {
    assert.deepEqual(KIND, { SSH: 'ssh', SSH_FOLDER: 'ssh-folder', SMB_SHARE: 'smb', SMB_SERVER: 'smb-server' });
    assert.equal(Object.isFrozen(KIND), true);
    assert.deepEqual(Object.keys(KIND_TABLE).sort(), Object.values(KIND).sort());
  });

  it('kindOf: fehlendes kind ist SSH, sonst die Art des Eintrags', () => {
    assert.equal(kindOf({ alias: 'web' }), KIND.SSH);
    assert.equal(kindOf(undefined), KIND.SSH);
    assert.equal(kindOf({ kind: 'ssh', alias: 'web' }), KIND.SSH);
    assert.equal(kindOf({ kind: 'ssh-folder' }), KIND.SSH_FOLDER);
    assert.equal(kindOf(smbShareHost(nasData, 'Filme')), KIND.SMB_SHARE);
    assert.equal(kindOf(nasServer), KIND.SMB_SERVER);
  });
});

describe('actions je Art', () => {
  it('SSH-Host', () => {
    assert.deepEqual(mountTarget({ mounted: true }).actions, ['code', 'files', 'remote', 'terminal', 'unmount', 'password']);
    assert.deepEqual(mountTarget({ mounted: false }).actions, ['remote', 'terminal', 'mount', 'password']);
    assert.deepEqual(mountTarget({ alias: 'a', mounted: true }).actions, ['code', 'files', 'remote', 'terminal', 'unmount', 'password']);
  });

  it('Ordner eines SSH-Hosts: Einhängen/Aushängen, Dateien/Code nach Abdeckung', () => {
    const host = { alias: 'fhem', mounted: false, mounts: [{ path: '/opt/fhem', mountpoint: '/m/x' }] };
    assert.deepEqual(mountTarget({ alias: 'fhem', mounted: false }, '/opt/fhem').actions, ['remote', 'terminal', 'mount']);
    assert.deepEqual(mountTarget(host, '/opt/fhem').actions, ['code', 'files', 'remote', 'terminal', 'unmount']);
    assert.deepEqual(mountTarget(host, '/opt/fhem/conf').actions, ['code', 'files', 'remote', 'terminal', 'mount']);
    assert.deepEqual(mountTarget({ alias: 'fhem', mounted: true }, '/etc').actions, ['code', 'files', 'remote', 'terminal', 'mount']);
    assert.deepEqual(
      KIND_TABLE[KIND.SSH_FOLDER].actions({ mounted: false, covered: false }),
      ['remote', 'terminal', 'mount']
    );
  });

  it('SMB-Freigabe', () => {
    assert.deepEqual(mountTarget(smbShareHost(nasData, 'Filme')).actions, ['code', 'files', 'unmount']);
    assert.deepEqual(mountTarget(smbShareHost(nasData, 'Zeug')).actions, ['mount']);
    assert.deepEqual(mountTarget({ kind: 'smb', mounted: false }).actions, ['mount']);
    assert.deepEqual(mountTarget({ kind: 'smb', mounted: true }).actions, ['code', 'files', 'unmount']);
  });

  it('SMB-Server', () => {
    assert.deepEqual(mountTarget(nasServer).actions, ['password']);
    assert.deepEqual(mountTarget({ kind: 'smb-server' }).actions, ['password']);
  });
});

describe('label: eine Regel je Art', () => {
  it('SSH-Host: alias', () => {
    assert.equal(mountTarget({ alias: 'web' }).label, 'web');
    assert.equal(KIND_TABLE[KIND.SSH].label({ alias: 'web' }), 'web');
  });

  it('Teilmount: <alias>: <pfad>, auch für die Zeile in »Eingehängt«', () => {
    assert.equal(mountTarget({ alias: 'fhem' }, '/opt/a').label, 'fhem: /opt/a');
    const fhem = { alias: 'fhem', mounted: false, mounts: [{ path: '/opt/a', mountpoint: '/m/fhem.opt-a' }], persistentPaths: [] };
    const [row] = mountedItems([{ name: '', hosts: [fhem] }], []);
    assert.equal(rowTarget(row).label, 'fhem: /opt/a');
  });

  it('SMB-Freigabe: <server>: /<freigabe>', () => {
    assert.equal(mountTarget(smbShareHost(nasData, 'Filme')).label, 'nas: /Filme');
    assert.equal(KIND_TABLE[KIND.SMB_SHARE].label({ kind: 'smb', host: 'nas', share: 'Meine Fotos' }), 'nas: /Meine Fotos');
  });

  it('SMB-Server: host', () => {
    assert.equal(mountTarget(nasServer).label, 'nas');
  });
});

describe('Zustand, Ort und Fähigkeiten', () => {
  const fhem = {
    kind: 'ssh',
    alias: 'Fhem',
    hostName: 'fhem.local',
    user: 'pi',
    mounted: false,
    mounts: [{ path: '/opt/fhem', mountpoint: '/m/fhem.opt-fhem' }],
    persistentPaths: ['/opt/fhem'],
    favorites: ['/opt/fhem', '/srv'],
    pinnedPaths: ['/opt/fhem'],
    pinned: true,
    persistent: false
  };

  it('key, alias, path und endpoint', () => {
    const host = mountTarget(fhem);
    assert.equal(host.key, 'fhem');
    assert.equal(host.alias, 'Fhem');
    assert.equal(host.path, undefined);
    assert.equal(host.endpoint, 'pi@fhem.local');
    const folder = mountTarget(fhem, '/opt/fhem');
    assert.equal(folder.kind, KIND.SSH_FOLDER);
    assert.equal(folder.key, 'fhem:/opt/fhem');
    assert.equal(folder.alias, 'Fhem');
    assert.equal(folder.path, '/opt/fhem');
    assert.equal(folder.endpoint, 'pi@fhem.local');
    // Freigaben: key ohne Groß-/Kleinschreibung (ersetzt smbShareKey).
    assert.equal(mountTarget(smbShareHost({ host: 'NAS.local', shares: [] }, 'Meine Fotos')).key, 'nas.local/meine fotos');
    // Server: endpoint wie bisher smbEndpoint – user@host bzw. host.
    assert.equal(mountTarget(nasServer).endpoint, 'max@nas');
    const [anon] = buildSmbHosts([{ host: 'nas', user: '', domain: '' }], []);
    assert.equal(mountTarget(anon).endpoint, 'nas');
    assert.equal(mountTarget(anon).key, 'smb:nas');
  });

  it('mounted, covered, persistent und favorite', () => {
    const folder = mountTarget(fhem, '/opt/fhem');
    assert.deepEqual([folder.mounted, folder.covered, folder.persistent, folder.favorite], [true, false, true, true]);
    const sub = mountTarget(fhem, '/opt/fhem/conf');
    assert.deepEqual([sub.mounted, sub.covered, sub.persistent, sub.favorite], [false, true, false, false]);
    const host = mountTarget(fhem);
    assert.deepEqual([host.mounted, host.covered, host.persistent, host.favorite], [false, false, false, false]);
    const share = mountTarget(smbShareHost(nasData, 'Filme'));
    assert.deepEqual([share.mounted, share.covered, share.persistent, share.favorite], [true, true, true, true]);
    const server = mountTarget(nasServer);
    assert.deepEqual([server.mounted, server.persistent, server.favorite], [true, false, false]);
  });

  it('mountLocation: linkPath ?? mountpoint, nur wenn eingehängt', () => {
    assert.equal(mountTarget(smbShareHost(nasData, 'Filme')).mountLocation, '~/mnt/nas-Filme');
    assert.equal(mountTarget(smbShareHost(nasData, 'Musik')).mountLocation, '/m/nas-Musik');
    assert.equal(mountTarget(smbShareHost(nasData, 'Zeug')).mountLocation, undefined);
    assert.equal(mountTarget({ alias: 'web', mounted: true, mountpoint: '/m/web' }).mountLocation, '/m/web');
    assert.equal(mountTarget({ alias: 'web', mounted: false }).mountLocation, undefined);
    assert.equal(mountTarget(fhem, '/opt/fhem').mountLocation, '/m/fhem.opt-fhem');
    assert.equal(mountTarget(fhem, '/opt/fhem/conf').mountLocation, undefined);
    assert.equal(mountTarget(nasServer).mountLocation, undefined);
  });

  it('icon, canFavorite, canPin und canPersist je Art', () => {
    const caps = (t) => [t.kind, t.icon, t.canFavorite, t.canPin, t.canPersist];
    assert.deepEqual(caps(mountTarget(fhem)), ['ssh', 'host', false, true, true]);
    assert.deepEqual(caps(mountTarget(fhem, '/opt/fhem')), ['ssh-folder', 'folder', true, true, true]);
    assert.deepEqual(caps(mountTarget(smbShareHost(nasData, 'Filme'))), ['smb', 'smb', true, true, true]);
    assert.deepEqual(caps(mountTarget(nasServer)), ['smb-server', 'smb', false, true, false]);
  });

  it('favorite, pinned, canFavorite, canPin je Art', () => {
    const host = { alias: 'fhem', pinned: true, favorites: ['/a', '/b'], pinnedPaths: ['/a'], mounts: [] };
    const pick = (t) => [t.favorite, t.pinned, t.canFavorite, t.canPin];
    assert.deepEqual(pick(mountTarget(host)), [false, true, false, true]);
    assert.deepEqual(pick(mountTarget(host, '/a')), [true, true, true, true]);
    assert.deepEqual(pick(mountTarget(host, '/b')), [true, false, true, true]);
    assert.deepEqual(pick(mountTarget(host, '/')), [false, false, false, false]);
    const nas = { host: 'nas', shares: [], favorites: ['Filme'], pinnedShares: [] };
    assert.deepEqual(pick(mountTarget(smbShareHost(nas, 'Filme'))), [true, false, true, true]);
    assert.deepEqual(pick(mountTarget({ kind: 'smb-server', alias: 'smb:nas', host: 'nas', pinned: true })), [false, true, false, true]);
  });

  it('needsCompleteConfig: Stern und Anker von SSH-Zielen brauchen die vollständige SSH-Konfiguration', () => {
    assert.equal(mountTarget(fhem).needsCompleteConfig, true);
    assert.equal(mountTarget(fhem, '/opt/fhem').needsCompleteConfig, true);
    assert.equal(mountTarget(fhem, '/').needsCompleteConfig, true);
    assert.equal(mountTarget(smbShareHost(nasData, 'Filme')).needsCompleteConfig, false);
    assert.equal(mountTarget(nasServer).needsCompleteConfig, false);
  });

  it('Teilmount-Zeile aus »Eingehängt« ist derselbe Ordner wie im Baum', () => {
    const [, row] = mountedItems([{ name: '', hosts: [{ ...fhem, mounted: true, mountpoint: '/m/fhem' }] }], []);
    const t = rowTarget(row);
    assert.equal(t.kind, KIND.SSH_FOLDER);
    assert.equal(t.key, 'fhem:/opt/fhem');
    assert.equal(t.path, '/opt/fhem');
    assert.equal(t.mounted, true);
    assert.equal(t.persistent, true);
    assert.equal(t.favorite, true);
    assert.equal(t.pinned, true);
    assert.equal(t.mountLocation, '/m/fhem.opt-fhem');
    assert.deepEqual(t.actions, mountTarget(fhem, '/opt/fhem').actions);
  });
});

describe('»/« ist ein Ordner mit dem Zustand des ganzen Hosts (Ruling 19, Review-Focus 3)', () => {
  it('mountTarget(h, "/"): Ordner-Ziel, Zustand und Ort vom Host, weder Stern noch Pin', () => {
    const host = {
      kind: 'ssh',
      alias: 'fhem',
      mounted: true,
      mountpoint: '/m/fhem',
      persistent: true,
      pinned: true,
      favorites: [],
      pinnedPaths: [],
      mounts: [{ path: '/opt/fhem', mountpoint: '/m/fhem.opt-fhem' }],
      persistentPaths: ['/opt/fhem']
    };
    const root = mountTarget(host, '/');
    assert.equal(root.kind, KIND.SSH_FOLDER);
    assert.equal(root.path, '/');
    assert.equal(root.key, 'fhem:/');
    assert.equal(root.alias, 'fhem');
    assert.deepEqual([root.mounted, root.covered, root.persistent, root.favorite, root.pinned], [true, true, true, false, false]);
    assert.equal(root.mountLocation, '/m/fhem');
    assert.deepEqual(root.actions, ['code', 'files', 'remote', 'terminal', 'unmount']);
    assert.deepEqual([root.canFavorite, root.canPin, root.canPersist], [false, false, true]);
    const idle = mountTarget({ alias: 'fhem', mounted: false, favorites: [] }, '/');
    assert.deepEqual([idle.mounted, idle.covered, idle.persistent, idle.favorite], [false, false, false, false]);
    assert.equal(idle.mountLocation, undefined);
    assert.deepEqual(idle.actions, ['remote', 'terminal', 'mount']);
  });

  it('toggle: Ein- oder Aushängen, wo die Art es kennt', () => {
    const fhem = { alias: 'fhem', mounted: false, mounts: [{ path: '/opt/fhem', mountpoint: '/m/x' }] };
    assert.equal(mountTarget(fhem).toggle, 'mount');
    assert.equal(mountTarget({ ...fhem, mounted: true }).toggle, 'unmount');
    assert.equal(mountTarget(fhem, '/opt/fhem').toggle, 'unmount');
    assert.equal(mountTarget(fhem, '/opt/fhem/conf').toggle, 'mount');
    assert.equal(mountTarget(fhem, '/').toggle, 'mount');
    assert.equal(mountTarget(smbShareHost(nasData, 'Filme')).toggle, 'unmount');
    assert.equal(mountTarget(nasServer).toggle, undefined);
  });
});

describe('partial, server, parent', () => {
  it('SSH-Host: halb nur ohne Ganz-Mount, aber mit Teilmount', () => {
    assert.equal(mountTarget({ alias: 'fhem', mounts: [{ path: '/opt/fhem' }] }).partial, true);
    assert.equal(mountTarget({ alias: 'fhem', mounted: true, mounts: [{ path: '/opt/fhem' }] }).partial, false);
    assert.equal(mountTarget({ alias: 'fhem' }).partial, false);
  });

  it('SMB-Server: halb, sobald eine Freigabe eingehängt ist', () => {
    assert.equal(mountTarget({ ...nasServer, mounted: true, mountedCount: 1 }).partial, true);
    assert.equal(mountTarget({ ...nasServer, mounted: false, mountedCount: 0 }).partial, false);
  });

  it('Ordner und Freigaben sind nie halb, auch nicht »/«', () => {
    const fhem = { alias: 'fhem', mounts: [{ path: '/opt/fhem' }] };
    assert.equal(mountTarget(fhem, '/').partial, false);
    assert.equal(mountTarget(fhem, '/opt/fhem').partial, false);
    assert.equal(mountTarget(smbShareHost(nasData, 'Filme')).partial, false);
  });

  it('server: gemeinsamer Schlüssel je Server-Familie', () => {
    assert.equal(mountTarget({ alias: 'FHEM' }).server, 'fhem');
    assert.equal(mountTarget({ alias: 'FHEM' }, '/opt/a').server, 'fhem');
    assert.equal(mountTarget(smbShareHost({ ...nasData, host: 'NAS' }, 'Filme')).server, 'smb:nas');
    assert.equal(mountTarget(nasServer).server, 'smb:nas');
  });

  it('parent und subPath nur bei Ordner und Freigabe; label setzt sich daraus zusammen', () => {
    const folder = mountTarget({ alias: 'fhem' }, '/opt/fhem');
    assert.deepEqual(folder.parent, { alias: 'fhem', label: 'fhem' });
    assert.equal(folder.subPath, '/opt/fhem');
    assert.equal(folder.label, `${folder.parent.label}: ${folder.subPath}`);
    const share = mountTarget(smbShareHost({ ...nasData, host: 'NAS.test' }, 'Filme'));
    assert.deepEqual(share.parent, { alias: 'smb:nas.test', label: 'NAS.test' });
    assert.equal(share.subPath, '/Filme');
    assert.equal(share.label, `${share.parent.label}: ${share.subPath}`);
    assert.equal(mountTarget({ alias: 'fhem' }).parent, undefined);
    assert.equal(mountTarget(nasServer).parent, undefined);
  });
});

describe('openSlots: feste Aktionsplätze je Ziel', () => {
  it('SSH-Host nicht eingehängt: code und files gesperrt, remote und terminal offen', () => {
    assert.deepEqual(openSlots(mountTarget({ alias: 'web', mounted: false })), [
      { key: 'code', disabled: true },
      { key: 'files', disabled: true },
      { key: 'remote', disabled: false },
      { key: 'terminal', disabled: false }
    ]);
  });

  it('SSH-Host eingehängt: alle vier offen', () => {
    assert.deepEqual(openSlots(mountTarget({ alias: 'web', mounted: true })), [
      { key: 'code', disabled: false },
      { key: 'files', disabled: false },
      { key: 'remote', disabled: false },
      { key: 'terminal', disabled: false }
    ]);
  });

  it('SSH-Ordner: code und files offen, wenn der Host ihn abdeckt', () => {
    const covered = mountTarget({ alias: 'fhem', mounted: true }, '/opt/fhem');
    assert.deepEqual(openSlots(covered).map((s) => s.disabled), [false, false, false, false]);
  });

  it('SSH-Ordner: code und files gesperrt ohne eigenen Mount und ohne Abdeckung', () => {
    const idle = mountTarget({ alias: 'fhem', mounted: false, mounts: [{ path: '/opt/fhem', mountpoint: '/m/x' }] }, '/etc');
    assert.deepEqual(openSlots(idle).map((s) => [s.key, s.disabled]), [
      ['code', true],
      ['files', true],
      ['remote', false],
      ['terminal', false]
    ]);
  });

  it('SMB-Freigabe nicht eingehängt: nur code und files, gesperrt', () => {
    assert.deepEqual(openSlots(mountTarget(smbShareHost(nasData, 'Zeug'))), [
      { key: 'code', disabled: true },
      { key: 'files', disabled: true }
    ]);
  });

  it('SMB-Freigabe eingehängt: code und files offen', () => {
    assert.deepEqual(openSlots(mountTarget(smbShareHost(nasData, 'Filme'))), [
      { key: 'code', disabled: false },
      { key: 'files', disabled: false }
    ]);
  });

  it('SMB-Server: keine Plätze', () => {
    assert.deepEqual(openSlots(mountTarget(nasServer)), []);
  });

  it('ändert target.actions nicht', () => {
    const target = mountTarget({ alias: 'web', mounted: false });
    openSlots(target);
    assert.deepEqual(target.actions, ['remote', 'terminal', 'mount', 'password']);
  });
});

describe('remote je Host abschaltbar', () => {
  it('Host und Ordner ohne remote-Aktion bei remote: false', () => {
    const host = { alias: 'web1', remote: false, mounted: true };
    assert.equal(mountTarget(host).remote, false);
    assert.equal(mountTarget(host, '/srv').remote, false);
    assert.equal(mountTarget(host).actions.includes('remote'), false);
    assert.equal(mountTarget(host, '/srv').actions.includes('remote'), false);
    assert.equal(mountTarget({ ...host, mounted: false }).actions.includes('remote'), false);
    assert.equal(mountTarget({ alias: 'web1' }).actions.includes('remote'), true);
    assert.equal(mountTarget({ alias: 'web1' }).remote, true);
  });

  it('openSlots behält den remote-Platz, aber deaktiviert', () => {
    const slots = openSlots(mountTarget({ alias: 'web1', remote: false }));
    assert.deepEqual(slots.map((s) => s.key), ['code', 'files', 'remote', 'terminal']);
    assert.equal(slots.find((s) => s.key === 'remote').disabled, true);
    assert.equal(slots.find((s) => s.key === 'terminal').disabled, false);
    assert.equal(openSlots(mountTarget({ alias: 'web1' })).find((s) => s.key === 'remote').disabled, false);
  });
});

describe('Nur-Konfiguration-Host', () => {
  const host = { alias: 'gh', configOnly: true, mounted: false, mounts: [], favorites: [], pinnedPaths: [], persistentPaths: [] };

  it('hat keine Aktionen, kein Pin, keinen Stern, keinen Anker und kein Ziel', () => {
    const target = mountTarget(host);
    assert.equal(target.configOnly, true);
    assert.deepEqual(target.actions, []);
    assert.equal(target.toggle, undefined);
    assert.equal(target.canPin, false);
    assert.equal(target.canFavorite, false);
    assert.equal(target.canPersist, false);
    assert.equal(canSetTarget(target), false);
  });

  it('ein Ordnerpfad ändert nichts: es bleibt der Host', () => {
    const target = mountTarget(host, '/srv');
    assert.equal(target.kind, KIND.SSH);
    assert.equal(target.path, undefined);
    assert.deepEqual(target.actions, []);
  });

  it('openSlots ist leer; normale Hosts sind nicht gekennzeichnet', () => {
    assert.deepEqual(openSlots(mountTarget(host)), []);
    assert.equal(mountTarget({ alias: 'web' }).configOnly, false);
    assert.equal(openSlots(mountTarget({ alias: 'web' })).length, 4);
  });
});

describe('labelParts: Name und gedämpfter Teil (Seitenleiste, Eingehängt-Leiste, Überblick)', () => {
  it('SSH-Ordner: Server und Pfad', () => {
    assert.deepEqual(labelParts(mountTarget({ alias: 'ha' }, '/opt/fhem')), { name: 'ha', sub: '/opt/fhem' });
  });

  it('SSH-Host ohne Pfad: nur der Name', () => {
    assert.deepEqual(labelParts(mountTarget({ alias: 'ha', mounted: true })), { name: 'ha', sub: '' });
  });

  it('SMB-Freigabe: Server und Freigabe ohne führenden Schrägstrich', () => {
    assert.deepEqual(labelParts(mountTarget(smbShareHost(nasData, 'Filme'))), { name: 'nas', sub: 'Filme' });
  });

  it('SMB-Server ohne Freigabe: nur der Name', () => {
    assert.deepEqual(labelParts(mountTarget(nasServer)), { name: 'nas', sub: '' });
  });

  it('»/« bleibt als Pfad stehen', () => {
    assert.deepEqual(labelParts(mountTarget({ alias: 'ha' }, '/')), { name: 'ha', sub: '/' });
  });
});

describe('statusText und statusIconOf (#24)', () => {
  it('Symbol und Beschriftung je Art', () => {
    const sshHost = mountTarget({ alias: 'web', mounted: true });
    assert.deepEqual(statusIconOf(sshHost), { icon: 'host', state: 'mounted', label: 'SSH-Server: Eingehängt' });
    const folder = mountTarget({ alias: 'web', mounted: false }, '/etc');
    assert.deepEqual(statusIconOf(folder), { icon: 'folder', state: 'unmounted', label: 'Ordner: Nicht eingehängt' });
    const share = mountTarget(smbShareHost(nasData, 'Filme'));
    // »Filme« wird beim Login eingehängt: Anker statt Ordner, die Detailseite behält den Ordner.
    assert.deepEqual(statusIconOf(share), { icon: 'login', state: 'mounted', outline: true, label: 'Freigabe: Eingehängt · Wird beim Login eingehängt' });
    assert.equal(statusIconOf(share, { markIcon: false }).icon, 'folder');
    const server = mountTarget(nasServer);
    assert.equal(statusIconOf(server).icon, 'smb');
    assert.match(statusIconOf(server).label, /^SMB-Server: /);
  });

  it('drei Zustände, partial hat Vorrang', () => {
    assert.equal(statusIconOf({ kind: KIND.SSH, mounted: false, partial: false }).state, 'unmounted');
    assert.equal(statusIconOf({ kind: KIND.SSH, mounted: true, partial: false }).state, 'mounted');
    assert.equal(statusIconOf({ kind: KIND.SSH, mounted: false, partial: true }).state, 'partial');
    assert.equal(statusIconOf({ kind: KIND.SSH, mounted: true, partial: true }).state, 'partial');
    assert.equal(statusText({ mounted: true, partial: true }), 'Teilweise eingehängt');
    assert.equal(statusText({ mounted: true }), 'Eingehängt');
    assert.equal(statusText({ mounted: false }), 'Nicht eingehängt');
    assert.equal(statusIconOf({ kind: KIND.SMB_SERVER, partial: true }).label, 'SMB-Server: Teilweise eingehängt');
  });

  it('Einhängen bei Zugriff: Blitz statt Art-Symbol, außer auf Wunsch (Detailseite); Beschriftung ergänzt es', () => {
    assert.equal(statusIconOf({ kind: KIND.SSH_FOLDER, onAccess: true }).icon, 'onAccess');
    assert.equal(statusIconOf({ kind: KIND.SSH, onAccess: true, mounted: true }).icon, 'onAccess');
    assert.equal(statusIconOf({ kind: KIND.SSH_FOLDER, onAccess: true }, { markIcon: false }).icon, 'folder');
    assert.equal(statusIconOf({ kind: KIND.SSH, onAccess: true }, { markIcon: false }).icon, 'host');
    assert.equal(statusIconOf({ kind: KIND.SSH_FOLDER }).icon, 'folder');
    // Ein vorgegebenes Art-Symbol (Kacheln) gilt nur ohne Blitz.
    assert.equal(statusIconOf({ kind: KIND.SSH, onAccess: true }, { kindIcon: 'host' }).icon, 'onAccess');
    assert.equal(statusIconOf({ kind: KIND.SMB_SHARE }, { kindIcon: 'smb' }).icon, 'smb');
    assert.equal(statusIconOf({ kind: KIND.SSH_FOLDER, onAccess: true, waiting: true }).label, 'Ordner: Wartet auf Zugriff');
    assert.equal(statusIconOf({ kind: KIND.SSH, onAccess: true, mounted: true }).label, 'SSH-Server: Eingehängt · Einhängen bei Zugriff');
    assert.equal(statusIconOf({ kind: KIND.SSH_FOLDER, onAccess: true }).label, 'Ordner: Nicht eingehängt · Einhängen bei Zugriff pausiert');
  });

  it('Beim Login einhängen: Anker statt Art-Symbol, außer auf Wunsch (Detailseite); Beschriftung ergänzt es', () => {
    // ⏻ ist eine offene Form: gefüllt wird es zum Klecks, daher eingehängt nur grüner Umriss (outline).
    assert.deepEqual(statusIconOf({ kind: KIND.SSH_FOLDER, persistent: true, mounted: true }), {
      icon: 'login', state: 'mounted', outline: true, label: 'Ordner: Eingehängt · Wird beim Login eingehängt'
    });
    assert.equal(statusIconOf({ kind: KIND.SSH, persistent: true, mounted: true }, { markIcon: false }).outline, undefined);
    assert.equal(statusIconOf({ kind: KIND.SSH, onAccess: true, mounted: true }).outline, undefined);
    assert.equal(statusIconOf({ kind: KIND.SSH, persistent: true }).icon, 'login');
    assert.equal(statusIconOf({ kind: KIND.SSH, persistent: true }, { markIcon: false }).icon, 'host');
    // Auch vor einem vorgegebenen Art-Symbol (Kacheln: Freigabe als SMB).
    assert.equal(statusIconOf({ kind: KIND.SMB_SHARE, persistent: true }, { kindIcon: 'smb' }).icon, 'login');
    assert.equal(statusIconOf({ kind: KIND.SMB_SHARE, persistent: true }, { kindIcon: 'smb', markIcon: false }).icon, 'smb');
  });

  it('accessMarkOf: Kennzeichen wie der Anker, pausiert ohne scharf und ohne Mount', () => {
    assert.equal(accessMarkOf({ kind: KIND.SSH }), null);
    assert.equal(accessMarkOf({ kind: KIND.SSH, onAccess: true, configOnly: true }), null);
    const active = { paused: false, text: 'bei Zugriff', title: 'Wird bei Zugriff eingehängt' };
    assert.deepEqual(accessMarkOf({ kind: KIND.SSH, onAccess: true, waiting: true }), active);
    assert.deepEqual(accessMarkOf({ kind: KIND.SSH, onAccess: true, mounted: true }), active);
    assert.deepEqual(accessMarkOf({ kind: KIND.SSH_FOLDER, onAccess: true }), {
      paused: true, text: 'bei Zugriff pausiert', title: 'Einhängen bei Zugriff pausiert – »Einhängen« oder die nächste Anmeldung schaltet es wieder scharf'
    });
  });

  it('Wartet auf Zugriff: eigener Zustand mit Vorrang nach partial und mounted', () => {
    assert.deepEqual(statusIconOf({ kind: KIND.SSH, waiting: true }), { icon: 'host', state: 'waiting', label: 'SSH-Server: Wartet auf Zugriff' });
    assert.deepEqual(statusIconOf({ kind: KIND.SSH_FOLDER, waiting: true }), { icon: 'folder', state: 'waiting', label: 'Ordner: Wartet auf Zugriff' });
    assert.equal(statusIconOf({ kind: KIND.SSH, waiting: true, mounted: true }).state, 'mounted');
    assert.equal(statusIconOf({ kind: KIND.SSH, waiting: true, partial: true }).state, 'partial');
    assert.equal(statusIconOf({ kind: KIND.SSH, waiting: false }).state, 'unmounted');
    assert.equal(statusText({ waiting: true }), 'Wartet auf Zugriff');
    assert.equal(statusText({ waiting: true, mounted: true }), 'Eingehängt');
  });

  it('mountTarget: waiting und onAccess für Host und Ordner', () => {
    const host = { alias: 'web', onAccess: true, waiting: true, onAccessPaths: ['/srv'], waitingPaths: ['/srv', '/etc'] };
    const whole = mountTarget(host);
    assert.equal(whole.waiting, true);
    assert.equal(whole.onAccess, true);
    const srv = mountTarget(host, '/srv');
    assert.equal(srv.waiting, true);
    assert.equal(srv.onAccess, true);
    const etc = mountTarget(host, '/etc');
    assert.equal(etc.waiting, true);
    assert.equal(etc.onAccess, false);
    const none = mountTarget(host, '/var');
    assert.equal(none.waiting, false);
    assert.equal(none.onAccess, false);
    // »/« meint den ganzen Host.
    assert.equal(mountTarget(host, '/').waiting, true);
    assert.equal(mountTarget({ alias: 'web' }).waiting, false);
    assert.equal(mountTarget({ alias: 'web' }).onAccess, false);
    assert.equal(statusIconOf(srv).label, 'Ordner: Wartet auf Zugriff');
  });

  it('Nur-Konfiguration hat kein Art-Symbol', () => {
    assert.equal(statusIconOf(mountTarget({ alias: 'x', configOnly: true })), null);
  });
});
