import { makeCodedError } from './errors.js';
import { runFailure } from './runFailure.js';

// Gemeinsamer Ablauf für Einhängen und Aushängen aller Mount-Arten (SSH, SMB). Was je Art variiert – Mountpunkt,
// Befehl, Fehlerregeln, Aufräumen –, liefert der Aufrufer im spec-Objekt.

/** Gemeinsamer Timeout fürs Aushängen. */
const UNMOUNT_TIMEOUT_MS = 15000;

/** Gemeinsame BUSY-Erkennung fürs Aushängen (umount, fusermount3 und Kernel-Meldung). */
const BUSY_RE = /target is busy|device or resource busy|\bbusy\b/i;

/** MOUNT_FAILED für einen Mountpunkt, den ein fremder Eintrag aus /proc/mounts belegt. */
export function occupiedError(mountpoint, { fstype, source }) {
  return makeCodedError('MOUNT_FAILED', `Mountpunkt ${mountpoint} wird bereits von ${fstype} (${source}) belegt.`);
}

/** Erste Regel, die für das fehlgeschlagene Ergebnis einen Fehler liefert, sonst der allgemeine Fehler. */
function firstError(rules, res, failure) {
  for (const rule of rules ?? []) {
    const error = rule(res, failure);
    if (error) return error;
  }
  return failure;
}

/**
 * Hängt ein: Warteschlange → bereits eingehängt? → Mountpunkt → before → exec → bei Zeitüberschreitung erneut
 * nachsehen → Regeln der Art → runFailure → bei Erfolg Eintrag aus /proc/mounts.
 * spec: { queue, key, findMounted(), mountpoint(), before?(mountpoint), exec(mountpoint),
 *   rules?: Array<(res, failure) => Error|null>, failure: runFailure-Optionen, cleanup?(mountpoint) }.
 * Ein belegter Mountpunkt ist Sache der Art (mountpoint bzw. before), ebenso alle Eingaben von exec.
 * Die Regeln sehen nur fehlgeschlagene Ergebnisse, zusammen mit der allgemeinen Auswertung durch runFailure.
 * cleanup läuft bei jedem Fehler ab exec genau einmal; Fehler davor (mountpoint, before) räumen nichts auf.
 * Findet die Nachprüfung den Eintrag an einem anderen Mountpunkt, läuft cleanup für den eigenen ebenfalls.
 */
export function mountWith(spec) {
  return spec.queue.enqueue(spec.key, async () => {
    const existing = spec.findMounted();
    if (existing) return existing;

    const mountpoint = await spec.mountpoint();
    await spec.before?.(mountpoint);

    try {
      const res = await spec.exec(mountpoint);
      const failure = runFailure(res, spec.failure);
      // Nach Erfolg und nach Zeitüberschreitung zählt /proc/mounts: ein langsamer Mount kann doch noch stehen.
      if (!failure || failure.code === 'TIMEOUT') {
        const mounted = spec.findMounted();
        if (mounted) {
          // Steht der Eintrag woanders (ein anderer Prozess war schneller), bleibt der eigene Ordner nicht liegen.
          if (mounted.mountpoint !== mountpoint) await spec.cleanup?.(mountpoint);
          return mounted;
        }
      }
      if (failure) throw firstError(spec.rules, res, failure);
      throw makeCodedError('MOUNT_FAILED', `Mountpunkt ${mountpoint} erscheint nach dem Einhängen nicht in /proc/mounts.`);
    } catch (error) {
      await spec.cleanup?.(mountpoint);
      throw error;
    }
  });
}

/**
 * Hängt aus: Warteschlange → eingehängt? (sonst NOT_MOUNTED) → exec mit gemeinsamem Timeout → TIMEOUT → BUSY →
 * Regeln der Art → runFailure → after.
 * spec: { queue, key, findMounted(), notMountedMessage, exec(target, runOpts),
 *   rules?: Array<(res, failure) => Error|null>, failure: runFailure-Optionen, after?(target) }.
 * Ob träge ausgehängt wird (lazy), weiß nur exec der Art.
 */
export function unmountWith(spec) {
  return spec.queue.enqueue(spec.key, async () => {
    const target = spec.findMounted();
    if (!target) throw makeCodedError('NOT_MOUNTED', spec.notMountedMessage);

    const res = await spec.exec(target, { timeoutMs: UNMOUNT_TIMEOUT_MS, env: { LC_ALL: 'C' } });
    const failure = runFailure(res, spec.failure);
    if (failure?.code === 'TIMEOUT') throw failure;
    // BUSY nur bei fehlgeschlagenem Aushängen; die Meldung ist der Werkzeugtext.
    if (failure?.code === 'MOUNT_FAILED' && BUSY_RE.test(failure.message)) {
      throw makeCodedError('BUSY', failure.message);
    }
    if (failure) throw firstError(spec.rules, res, failure);

    await spec.after?.(target);
  });
}
