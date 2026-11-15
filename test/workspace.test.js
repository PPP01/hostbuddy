import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { createWorkspace } from '../server/workspace.js';

function setup(opts = {}) {
  const { home, cleanup } = makeTempHome();
  const file = path.join(home, 'cache', 'ssh-mounter.code-workspace');
  const calls = [];
  const launcher = {
    async openWorkspace(f) {
      if (opts.fail) throw new Error('Start fehlgeschlagen');
      calls.push(['workspace', f]);
    },
    async openInNewCodeWindow(folder) {
      if (opts.fail) throw new Error('Start fehlgeschlagen');
      calls.push(['new', folder]);
    }
  };
  const ws = createWorkspace({ file, launcher });
  return { home, file, calls, ws, cleanup, launcher };
}

const paths = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).folders.map((f) => f.path);

test('replace ersetzt den Inhalt und öffnet jedes Mal', async () => {
  const t = setup();
  try {
    await t.ws.open('/a', 'replace');
    await t.ws.open('/b', 'replace');
    assert.deepEqual(paths(t.file), ['/b']);
    assert.deepEqual(t.calls, [['workspace', t.file], ['workspace', t.file]]);
    const raw = fs.readFileSync(t.file, 'utf8');
    assert.equal(raw, JSON.stringify({ folders: [{ path: '/b' }] }, null, 2) + '\n');
  } finally { t.cleanup(); }
});

test('add hängt an, ohne Doppelte', async () => {
  const t = setup();
  try {
    await t.ws.open('/a', 'replace');
    await t.ws.open('/b', 'add');
    await t.ws.open('/b', 'add');
    assert.deepEqual(paths(t.file), ['/a', '/b']);
  } finally { t.cleanup(); }
});

test('add bei kaputter oder fehlender Datei startet mit leerer Liste', async () => {
  for (const content of [null, 'nicht json', '{"folders":"x"}', '{"folders":[1,{"path":2}]}']) {
    const t = setup();
    try {
      await t.ws.open('/first', 'replace');
      if (content === null) fs.rmSync(t.file);
      else fs.writeFileSync(t.file, content);
      await t.ws.open('/neu', 'add');
      assert.deepEqual(paths(t.file), ['/neu']);
    } finally { t.cleanup(); }
  }
});

test('new öffnet nur ein neues Fenster und lässt die Datei unberührt', async () => {
  const t = setup();
  try {
    await t.ws.open('/a', 'replace');
    const before = fs.readFileSync(t.file, 'utf8');
    await t.ws.open('/b', 'new');
    assert.equal(fs.readFileSync(t.file, 'utf8'), before);
    assert.deepEqual(t.calls[1], ['new', '/b']);
  } finally { t.cleanup(); }
});

test('ungültiger Modus: INVALID, nichts gestartet', async () => {
  const t = setup();
  try {
    await assert.rejects(t.ws.open('/a', 'x'), { code: 'INVALID' });
    assert.deepEqual(t.calls, []);
    assert.equal(t.ws.hasOpened(), false);
    assert.equal(fs.existsSync(t.file), false);
  } finally { t.cleanup(); }
});

test('gleichzeitige Aufrufe verlieren keinen Eintrag', async () => {
  const t = setup();
  try {
    await t.ws.open('/start', 'replace');
    await Promise.all([t.ws.open('/a', 'add'), t.ws.open('/b', 'add')]);
    assert.deepEqual(paths(t.file), ['/start', '/a', '/b']);
  } finally { t.cleanup(); }
});

test('Dateimodus 0600 und keine temporären Reste', async () => {
  const t = setup();
  try {
    await t.ws.open('/a', 'replace');
    await t.ws.open('/b', 'add');
    assert.equal(fs.statSync(t.file).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(path.dirname(t.file)), ['ssh-mounter.code-workspace']);
  } finally { t.cleanup(); }
});

test('hasOpened erst nach erfolgreichem Start', async () => {
  const bad = setup({ fail: true });
  try {
    assert.equal(bad.ws.hasOpened(), false);
    await assert.rejects(bad.ws.open('/a', 'replace'), /Start fehlgeschlagen/);
    assert.equal(bad.ws.hasOpened(), false);
  } finally { bad.cleanup(); }
  const t = setup();
  try {
    assert.equal(t.ws.hasOpened(), false);
    await t.ws.open('/a', 'replace');
    assert.equal(t.ws.hasOpened(), true);
  } finally { t.cleanup(); }
});

test('Fehler eines Aufrufs blockiert spätere nicht', async () => {
  const t = setup();
  try {
    const first = t.ws.open('/a', 'bogus');
    const second = t.ws.open('/b', 'replace');
    await assert.rejects(first, { code: 'INVALID' });
    await second;
    assert.deepEqual(paths(t.file), ['/b']);
  } finally { t.cleanup(); }
});

test('erster Aufruf mit add oder new wirkt wie replace, der zweite folgt dem Modus', async () => {
  for (const mode of ['add', 'new']) {
    const t = setup();
    try {
      fs.mkdirSync(path.dirname(t.file), { recursive: true });
      fs.writeFileSync(t.file, JSON.stringify({ folders: [{ path: '/alt' }] }));
      await t.ws.open('/a', mode);
      assert.deepEqual(paths(t.file), ['/a']);
      assert.deepEqual(t.calls, [['workspace', t.file]]);
      await t.ws.open('/b', mode);
      if (mode === 'add') {
        assert.deepEqual(paths(t.file), ['/a', '/b']);
        assert.equal(t.calls[1][0], 'workspace');
      } else {
        assert.deepEqual(paths(t.file), ['/a']);
        assert.deepEqual(t.calls[1], ['new', '/b']);
      }
    } finally { t.cleanup(); }
  }
});

test('zwei gleichzeitige add auf frischem Objekt: beide Ordner in Reihenfolge', async () => {
  const t = setup();
  try {
    await Promise.all([t.ws.open('/a', 'add'), t.ws.open('/b', 'add')]);
    assert.deepEqual(paths(t.file), ['/a', '/b']);
    assert.deepEqual(t.calls, [['workspace', t.file], ['workspace', t.file]]);
  } finally { t.cleanup(); }
});

test('nach fehlgeschlagenem Start erzwingt der nächste Aufruf weiter replace', async () => {
  const { home, cleanup } = makeTempHome();
  const file = path.join(home, 'cache', 'ws.code-workspace');
  let first = true;
  const launcher = {
    async openWorkspace() {
      if (first) { first = false; throw new Error('Start fehlgeschlagen'); }
    },
    async openInNewCodeWindow() {}
  };
  const ws = createWorkspace({ file, launcher });
  try {
    await assert.rejects(ws.open('/a', 'replace'), /Start fehlgeschlagen/);
    assert.equal(ws.hasOpened(), false);
    await ws.open('/b', 'add');
    assert.deepEqual(paths(file), ['/b']);
    assert.equal(ws.hasOpened(), true);
  } finally { cleanup(); }
});
