import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTION_TIMEOUT_S,
  ACTION_UI,
  MENU_TIMEOUT_S,
  STATUS_DOT,
  isProfileCmdline,
  isServerCmdline,
  menuSections,
  parseEndpoint,
  reconnectDelay,
  responseFeedback
} from '../gnome-extension/ssh-mounter@patric/logic.js';

const KEY = 'c'.repeat(64);
const cmd = (...args) => `${args.join('\0')}\0`;

describe('Erweiterungslogik', () => {
  it('parseEndpoint prüft Felder und Protokoll', () => {
    const ok = { protocol: 1, pid: 5, port: 4711, startedAt: 1, key: KEY };
    assert.deepEqual(parseEndpoint(JSON.stringify(ok)), ok);
    assert.deepEqual(parseEndpoint(JSON.stringify({ ...ok, protocol: 2 })), { protocolMismatch: true });
    assert.equal(parseEndpoint('{kaputt'), null);
    assert.equal(parseEndpoint(JSON.stringify({ ...ok, port: '4711' })), null);
    assert.equal(parseEndpoint(JSON.stringify({ ...ok, key: 'x' })), null);
  });

  it('isServerCmdline erkennt genau unseren Server', () => {
    assert.equal(isServerCmdline(cmd('/usr/bin/node', '/repo/server/index.js'), '/repo/server/index.js'), true);
    assert.equal(isServerCmdline(cmd('/usr/bin/node', '/anders/server/index.js'), '/repo/server/index.js'), false);
    assert.equal(isServerCmdline(cmd('/repo/server/index.js'), '/repo/server/index.js'), false);
    assert.equal(isServerCmdline('', '/repo/server/index.js'), false);
  });

  it('isProfileCmdline erkennt nur Browser-Hauptprozesse mit dem Profil', () => {
    const p = '/home/x/.cache/ssh-mounter/profile';
    assert.equal(isProfileCmdline(cmd('msedge', `--user-data-dir=${p}`, '--app=x'), p), true);
    assert.equal(isProfileCmdline(cmd('msedge', '--type=renderer', `--user-data-dir=${p}`), p), false);
    assert.equal(isProfileCmdline(cmd('code', '/home/x/.cache/ssh-mounter/ssh-mounter.code-workspace'), p), false);
    assert.equal(isProfileCmdline(cmd('msedge', `--user-data-dir=${p}2`), p), false);
  });

  it('wartet bei Aktionen länger als der Server für Mounts braucht, beim Menü kurz', () => {
    // Der Server braucht für sshfs bis 15 s, für SMB bis 25 s; ein früherer Abbruch meldet Fehler trotz Erfolg.
    assert.ok(ACTION_TIMEOUT_S >= 40);
    assert.equal(MENU_TIMEOUT_S, 10);
  });

  it('reconnectDelay wächst auf 30 s', () => {
    assert.deepEqual([0, 1, 2, 3, 4, 5].map(reconnectDelay), [2, 5, 10, 30, 30, 30]);
  });

  it('menuSections baut Überschriften, Zeilen und Gruppen und lässt leere Abschnitte weg', () => {
    const row = (label) => ({ id: label, label, status: 'none', actions: [] });
    const model = { mounted: [], pinned: [row('a')], groups: [{ name: 'Docker', rows: [row('b')] }, { name: '', rows: [row('c')] }] };
    assert.deepEqual(menuSections(model), [
      { kind: 'header', text: 'Pinned' },
      { kind: 'row', row: row('a') },
      { kind: 'header', text: 'Alle Server' },
      { kind: 'group', name: 'Docker', rows: [row('b')] },
      { kind: 'group', name: 'Ohne Gruppe', rows: [row('c')] }
    ]);
    const full = menuSections({ mounted: [row('m')], pinned: [], groups: [] });
    assert.deepEqual(full, [{ kind: 'header', text: 'Eingehängt' }, { kind: 'row', row: row('m') }]);
    assert.deepEqual(menuSections({ mounted: [], pinned: [], groups: [] }), []);
  });

  it('ACTION_UI und STATUS_DOT decken alle Aktionen und Zustände ab', () => {
    assert.deepEqual(Object.keys(ACTION_UI).sort(), ['code', 'files', 'mount', 'remote', 'terminal', 'unmount', 'window']);
    assert.equal(ACTION_UI.terminal.label, 'Terminal');
    assert.equal(ACTION_UI.unmount.icon, 'media-eject-symbolic');
    assert.deepEqual(STATUS_DOT, { mounted: '●', partial: '◐', none: '○' });
  });

  it('responseFeedback ordnet Antworten ein', () => {
    assert.deepEqual(responseFeedback(200, { ok: true }), { kind: 'none' });
    assert.deepEqual(responseFeedback(200, { ok: true, note: 'Ersatzpfad' }), { kind: 'note', text: 'Ersatzpfad' });
    assert.deepEqual(responseFeedback(401, { error: 'Passwort nötig', code: 'AUTH_REQUIRED' }), { kind: 'auth', text: 'Passwort nötig' });
    assert.deepEqual(responseFeedback(401, { error: 'abgelehnt', code: 'AUTH_FAILED' }), { kind: 'auth', text: 'abgelehnt' });
    assert.deepEqual(responseFeedback(409, { error: 'belegt', code: 'BUSY' }), { kind: 'error', text: 'belegt' });
    assert.deepEqual(responseFeedback(500, {}), { kind: 'error', text: 'Unbekannter Fehler.' });
  });
});
