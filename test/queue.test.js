import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createKeyedQueue } from '../server/queue.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('Aufträge je Schlüssel laufen nacheinander', async () => {
  const q = createKeyedQueue();
  const log = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const a = q.enqueue('k', async () => {
    log.push('a-start');
    await gate;
    log.push('a-end');
  });
  const b = q.enqueue('k', async () => {
    log.push('b');
  });
  await tick();
  assert.deepEqual(log, ['a-start']);
  release();
  await Promise.all([a, b]);
  assert.deepEqual(log, ['a-start', 'a-end', 'b']);
});

test('verschiedene Schlüssel laufen parallel', async () => {
  const q = createKeyedQueue();
  const log = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const a = q.enqueue('x', async () => {
    await gate;
    log.push('x');
  });
  const b = q.enqueue('y', async () => {
    log.push('y');
  });
  await b;
  assert.deepEqual(log, ['y']);
  release();
  await a;
  assert.deepEqual(log, ['y', 'x']);
});

test('Schreibweise des Schlüssels spielt keine Rolle', async () => {
  const q = createKeyedQueue();
  const log = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const a = q.enqueue('A', async () => {
    await gate;
    log.push('A');
  });
  const b = q.enqueue('a', async () => {
    log.push('a');
  });
  await tick();
  assert.deepEqual(log, []);
  assert.equal(q.size(), 1);
  release();
  await Promise.all([a, b]);
  assert.deepEqual(log, ['A', 'a']);
});

test('ein Fehler blockiert Folgeaufträge nicht und wird durchgereicht', async () => {
  const q = createKeyedQueue();
  const a = q.enqueue('k', async () => {
    throw new Error('kaputt');
  });
  const b = q.enqueue('k', async () => 42);
  await assert.rejects(a, /kaputt/);
  assert.equal(await b, 42);
});

test('size() ist nach Abschluss 0, auch nach Fehlern', async () => {
  const q = createKeyedQueue();
  assert.equal(q.size(), 0);
  const a = q.enqueue('k', async () => 1);
  const b = q.enqueue('k', async () => {
    throw new Error('x');
  });
  const c = q.enqueue('j', async () => 3);
  assert.equal(q.size(), 2);
  await a;
  await assert.rejects(b);
  await c;
  assert.equal(q.size(), 0);
});

test('der Eintrag ist entfernt, bevor der Aufrufer das Ergebnis sieht', async () => {
  const q = createKeyedQueue();
  await q.enqueue('k', async () => 1);
  assert.equal(q.size(), 0);
  await assert.rejects(q.enqueue('k', async () => { throw new Error('x'); }));
  assert.equal(q.size(), 0);
});
