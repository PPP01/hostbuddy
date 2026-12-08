import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ancestorsOf, completionQuery, completeName, joinRel, visibleDirs } from '../ui/src/lib/pathComplete.js';

describe('completionQuery', () => {
  it('trennt Elternordner und angefangenen Namen, relativ zum Home', () => {
    assert.deepEqual(completionQuery('proj', '/home/p'), { parent: '', partial: 'proj' });
    assert.deepEqual(completionQuery('projekte/ho', '/home/p'), { parent: 'projekte', partial: 'ho' });
    assert.deepEqual(completionQuery('projekte/', '/home/p'), { parent: 'projekte', partial: '' });
    assert.deepEqual(completionQuery('/home/p/projekte/ho', '/home/p'), { parent: 'projekte', partial: 'ho' });
    assert.deepEqual(completionQuery('~/a/b/', '/home/p'), { parent: 'a/b', partial: '' });
    assert.deepEqual(completionQuery('', '/home/p'), { parent: '', partial: '' });
  });
});

describe('completeName', () => {
  const names = ['homeassistant', 'homepage', 'Hugo', '.hidden', 'web'];

  it('ein Treffer: der ganze Name', () => {
    assert.deepEqual(completeName('w', names), { candidates: ['web'], common: 'web' });
  });

  it('mehrere Treffer: gemeinsamer Anfang und alle Kandidaten (Schreibweise zählt wie in der Shell)', () => {
    assert.deepEqual(completeName('h', names), { candidates: ['homeassistant', 'homepage'], common: 'home' });
    assert.deepEqual(completeName('', ['a', 'b']), { candidates: ['a', 'b'], common: '' });
  });

  it('versteckte nur, wenn der Name mit Punkt beginnt', () => {
    assert.deepEqual(completeName('', ['.x', 'y']).candidates, ['y']);
    assert.deepEqual(completeName('.', names), { candidates: ['.hidden'], common: '.hidden' });
  });

  it('kein Treffer', () => {
    assert.deepEqual(completeName('zz', names), { candidates: [], common: 'zz' });
  });
});

describe('joinRel und visibleDirs', () => {
  it('joinRel hängt an den Elternordner an', () => {
    assert.equal(joinRel('', 'a'), 'a');
    assert.equal(joinRel('a/b', 'c'), 'a/b/c');
  });

  it('visibleDirs blendet versteckte Ordner aus, außer auf dem eingetragenen Pfad', () => {
    assert.deepEqual(visibleDirs([{ name: '.c' }, { name: 'a' }]), [{ name: 'a' }]);
    assert.deepEqual(visibleDirs([{ name: '.c' }, { name: '.d' }], '', '.c/x'), [{ name: '.c' }]);
    assert.deepEqual(visibleDirs([{ name: '.x' }], '.c', '.c/.x'), [{ name: '.x' }]);
  });

  it('ancestorsOf: Ordner vom Home bis zum Pfad, zum Aufklappen der Auswahl', () => {
    assert.deepEqual(ancestorsOf(''), ['']);
    assert.deepEqual(ancestorsOf('tmp'), ['', 'tmp']);
    assert.deepEqual(ancestorsOf('a/b/c'), ['', 'a', 'a/b', 'a/b/c']);
  });
});
