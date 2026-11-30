import { makeCodedError, redactSecret } from './errors.js';

/**
 * Wertet das Ergebnis von run() für alle Werkzeuge gleich aus.
 * Liefert null bei Erfolg (Exit 0 ohne spawnError, ohne Zeitüberschreitung), sonst einen Error mit .code:
 * TIMEOUT (timedOut oder Exit 124), NOT_INSTALLED (Programm fehlt) oder MOUNT_FAILED mit der bereinigten
 * Ausgabe (stderr, sonst stdout, sonst spawnError, sonst fallback).
 * Werkzeugspezifische Regeln (Anmeldung, Host-Schlüssel, Helfer-Exitcodes …) prüft der Aufrufer nachher, mit dem
 * Ergebnis von runFailure.
 */
export function runFailure(res, { tool, missingHint, secret, fallback, timeoutMessage }) {
  if (res.timedOut || res.code === 124) return makeCodedError('TIMEOUT', timeoutMessage);
  if (res.spawnError === 'ENOENT') {
    return makeCodedError('NOT_INSTALLED', `${tool} nicht gefunden – ${missingHint}.`);
  }
  if (res.code === 0 && !res.spawnError) return null;
  const raw = (res.stderr ?? '').trim() ? res.stderr : (res.stdout ?? '');
  // Erst schwärzen, dann trimmen: ein Geheimnis mit Randleerzeichen darf nicht durchs Trimmen unkenntlich werden.
  return makeCodedError('MOUNT_FAILED', redactSecret(raw, secret).trim() || res.spawnError || fallback);
}
