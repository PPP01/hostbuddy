import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { makeTempHome } from './helpers.js';
import { browserArgs, createBrowser, pickBrowser } from '../server/browser.js';

describe('pickBrowser', () => {
  it('nimmt SSH_MOUNTER_BROWSER, wenn vorhanden, sonst nichts', () => {
    assert.equal(pickBrowser({ SSH_MOUNTER_BROWSER: 'foo' }, (c) => c === 'foo'), 'foo');
    assert.equal(pickBrowser({ SSH_MOUNTER_BROWSER: 'foo' }, () => false), null);
  });

  it('bevorzugt microsoft-edge vor brave-browser', () => {
    assert.equal(pickBrowser({}, () => true), 'microsoft-edge');
    assert.equal(pickBrowser({}, (c) => c === 'brave-browser'), 'brave-browser');
    assert.equal(pickBrowser({}, () => false), null);
  });
});

describe('browserArgs', () => {
  it('startet die App mit eigenem Profil', () => {
    assert.deepEqual(browserArgs('file:///x/start-1.html', '/p'), [
      '--app=file:///x/start-1.html',
      '--user-data-dir=/p',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-mode'
    ]);
  });
});

describe('createBrowser', () => {
  it('startet den Browser abgekoppelt', async () => {
    const calls = [];
    const spawn = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      const child = new EventEmitter();
      child.unref = () => { calls.push('unref'); };
      setImmediate(() => child.emit('spawn'));
      return child;
    };
    const browser = createBrowser({ env: {}, profileDir: '/p', spawn, commandExists: (c) => c === 'brave-browser' });
    await browser.open('file:///s.html');
    assert.equal(calls[0].cmd, 'brave-browser');
    assert.equal(calls[0].args[0], '--app=file:///s.html');
    assert.equal(calls[0].opts.detached, true);
    assert.equal(calls[0].opts.stdio, 'ignore');
    assert.ok(calls.includes('unref'));
  });

  it('meldet einen fehlenden Browser', async () => {
    const browser = createBrowser({ env: {}, profileDir: '/p', spawn: () => assert.fail('kein Start'), commandExists: () => false });
    await assert.rejects(browser.open('file:///s.html'), /Kein unterstützter Browser gefunden \(microsoft-edge oder brave-browser\)\./);
  });

  it('beendet nur Browser-Hauptprozesse mit dem ssh-mounter-Profil', () => {
    const { home: procRoot, cleanup } = makeTempHome();
    try {
      const proc = (pid, args) => {
        fs.mkdirSync(path.join(procRoot, String(pid)));
        fs.writeFileSync(path.join(procRoot, String(pid), 'cmdline'), `${args.join('\0')}\0`);
      };
      proc(123, ['edge', '--user-data-dir=/p', '--app=x']);
      proc(124, ['edge', '--type=renderer', '--user-data-dir=/p']);
      proc(125, ['edge', '--user-data-dir=/anders']);
      proc(126, ['edge', '--user-data-dir=/p/unter']);
      fs.mkdirSync(path.join(procRoot, 'self'));
      const killed = [];
      const browser = createBrowser({
        env: {},
        profileDir: '/p',
        procRoot,
        kill: (pid, sig) => killed.push([pid, sig])
      });
      browser.killAll();
      assert.deepEqual(killed, [[123, 'SIGTERM']]);
    } finally {
      cleanup();
    }
  });
});
