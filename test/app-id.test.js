import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { APP_ID, APP_NAME, LEGACY_ID, configDir, cacheDir, startFilePath, statePath, unitPrefix } from '../server/appId.js';
import { endpointPath } from '../server/endpoint.js';

describe('server/appId.js', () => {
  it('nennt neuen und alten Namen', () => {
    assert.equal(APP_ID, 'hostdock');
    assert.equal(APP_NAME, 'HostDock');
    assert.equal(LEGACY_ID, 'ssh-mounter');
  });

  it('leitet Konfigurations-, Cache- und Zustandspfade ab', () => {
    assert.equal(configDir('/h'), '/h/.config/hostdock');
    assert.equal(cacheDir('/h'), '/h/.cache/hostdock');
    assert.equal(cacheDir('/h', LEGACY_ID), '/h/.cache/ssh-mounter');
    assert.equal(statePath('/h'), '/h/.config/hostdock/state.json');
    assert.equal(startFilePath('/h'), '/h/.cache/hostdock/start.html');
    assert.equal(unitPrefix(), 'hostdock-automount');
    assert.equal(unitPrefix(LEGACY_ID), 'ssh-mounter-automount');
  });

  it('legt endpoint.json in den Cache des jeweiligen Namens', () => {
    assert.equal(endpointPath('/h'), '/h/.cache/hostdock/endpoint.json');
    assert.equal(endpointPath('/h', LEGACY_ID), '/h/.cache/ssh-mounter/endpoint.json');
  });
});
