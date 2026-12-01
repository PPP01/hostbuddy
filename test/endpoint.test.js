import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempHome } from './helpers.js';
import { PROTOCOL, endpointPath, readEndpoint, removeEndpoint, writeEndpoint } from '../server/endpoint.js';

const KEY = 'a'.repeat(64);

describe('Endpunktdatei', () => {
  it('liegt im Cache-Ordner von ssh-mounter', () => {
    assert.equal(endpointPath('/home/x'), '/home/x/.cache/ssh-mounter/endpoint.json');
  });

  it('schreibt atomar mit Modus 0600 und Protokollnummer', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const file = endpointPath(home);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      writeEndpoint(file, { pid: 42, port: 4711, startedAt: 1000, key: KEY });
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { protocol: PROTOCOL, pid: 42, port: 4711, startedAt: 1000, key: KEY });
      assert.equal(PROTOCOL, 1);
      assert.deepEqual(readEndpoint(file), { protocol: 1, pid: 42, port: 4711, startedAt: 1000, key: KEY });
      assert.deepEqual(fs.readdirSync(path.dirname(file)), ['endpoint.json']);
    } finally {
      cleanup();
    }
  });

  it('liefert null für fehlende, kaputte oder falsch typisierte Dateien', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const file = path.join(home, 'endpoint.json');
      assert.equal(readEndpoint(file), null);
      fs.writeFileSync(file, '{kaputt');
      assert.equal(readEndpoint(file), null);
      fs.writeFileSync(file, JSON.stringify({ protocol: 1, pid: 1, port: '4711', startedAt: 1, key: KEY }));
      assert.equal(readEndpoint(file), null);
      fs.writeFileSync(file, JSON.stringify({ protocol: 1, pid: 1, port: 4711, startedAt: 1, key: 'kurz' }));
      assert.equal(readEndpoint(file), null);
    } finally {
      cleanup();
    }
  });

  it('entfernt die Datei nur für die eigene PID', () => {
    const { home, cleanup } = makeTempHome();
    try {
      const file = path.join(home, 'endpoint.json');
      writeEndpoint(file, { pid: 42, port: 4711, startedAt: 1, key: KEY });
      removeEndpoint(file, 43);
      assert.equal(fs.existsSync(file), true);
      removeEndpoint(file, 42);
      assert.equal(fs.existsSync(file), false);
      removeEndpoint(file, 42);
    } finally {
      cleanup();
    }
  });
});
