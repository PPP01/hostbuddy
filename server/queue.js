/**
 * Warteschlange je Schlüssel: Aufträge mit gleichem Schlüssel laufen nacheinander, verschiedene Schlüssel
 * parallel. Die Schreibweise des Schlüssels spielt keine Rolle. Ein Fehler blockiert Folgeaufträge nicht;
 * der Eintrag verschwindet, sobald nichts mehr wartet.
 */
export function createKeyedQueue() {
  // Ende der Warteschlange je Schlüssel (Kleinschreibung)
  const tails = new Map();

  function enqueue(key, fn) {
    const k = String(key).toLowerCase();
    const previous = tails.get(k) ?? Promise.resolve();
    const job = previous.then(async () => {
      try {
        return await fn();
      } finally {
        // Räumt auf, bevor der Aufrufer das Ergebnis sieht; nur das Ende der Warteschlange wird entfernt.
        if (tails.get(k) === tail) tails.delete(k);
      }
    });
    const tail = job.then(
      () => {},
      () => {}
    );
    tails.set(k, tail);
    return job;
  }

  return { enqueue, size: () => tails.size };
}
