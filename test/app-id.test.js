import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { APP_ID, APP_NAME, LEGACY_IDS, configDir, cacheDir, hostFilePath, startFilePath, statePath, unitPrefix } from '../server/appId.js';
import { endpointPath } from '../server/endpoint.js';

describe('server/appId.js', () => {
  it('nennt neuen und alte Namen', () => {
    assert.equal(APP_ID, 'hostbuddy');
    assert.equal(APP_NAME, 'HostBuddy');
    assert.deepEqual(LEGACY_IDS, ['hostdock', 'ssh-mounter']);
  });

  it('leitet Konfigurations-, Cache- und Zustandspfade ab', () => {
    assert.equal(configDir('/h'), '/h/.config/hostbuddy');
    assert.equal(cacheDir('/h'), '/h/.cache/hostbuddy');
    assert.equal(cacheDir('/h', LEGACY_IDS[0]), '/h/.cache/hostdock');
    assert.equal(statePath('/h'), '/h/.config/hostbuddy/state.json');
    assert.equal(startFilePath('/h'), '/h/.cache/hostbuddy/start.html');
    assert.equal(unitPrefix(), 'hostbuddy-automount');
    assert.equal(unitPrefix(LEGACY_IDS[0]), 'hostdock-automount');
  });

  it('leitet den Pfad der eigenen SSH-Datei ab', () => {
    assert.equal(hostFilePath('/h'), '/h/.ssh/hostbuddy.config');
    assert.equal(hostFilePath('/h', 'hostdock'), '/h/.ssh/hostdock.config');
  });

  it('legt endpoint.json in den Cache des jeweiligen Namens', () => {
    assert.equal(endpointPath('/h'), '/h/.cache/hostbuddy/endpoint.json');
    assert.equal(endpointPath('/h', LEGACY_IDS[0]), '/h/.cache/hostdock/endpoint.json');
  });
});
