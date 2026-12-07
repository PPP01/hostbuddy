import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NEW_GROUP, groupPayload } from '../ui/src/lib/hostForm.js';

describe('groupPayload', () => {
  it('ohne Gruppe sendet group leer', () => {
    assert.deepEqual(groupPayload('', ''), { group: '' });
  });

  it('bestehende Gruppe ignoriert den Namen des Textfelds', () => {
    assert.deepEqual(groupPayload('Docker', 'x'), { group: 'Docker' });
  });

  it('neue Gruppe sendet den getrimmten Namen', () => {
    assert.deepEqual(groupPayload(NEW_GROUP, '  Labor '), { newGroup: 'Labor' });
  });
});
