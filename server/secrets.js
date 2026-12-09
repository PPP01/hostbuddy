import { isValidHost, isValidPassword } from './smb.js';
import { ALIAS_RE } from './sshconfig.js';
import { makeCodedError } from './errors.js';
import { run as defaultRun } from './run.js';
import { APP_ID, APP_NAME, LEGACY_IDS } from './appId.js';

// Schlüsselbund-Zugriff über `secret-tool` (Paket libsecret-tools).
// Jede Operation bekommt genau die Attribute application/kind/host;
// das Passwort geht ausschließlich über stdin, nie über Argumente.

/** Prüft kind und host; gibt einen Fehler oder null zurück. */
function validate(kind, host) {
  if (kind !== 'smb' && kind !== 'ssh') {
    return makeCodedError('INVALID', 'Ungültiger Typ – erlaubt sind »smb« und »ssh«.');
  }
  if (kind === 'smb' && !isValidHost(host)) {
    return makeCodedError('INVALID', 'Ungültiger SMB-Host.');
  }
  if (kind === 'ssh' && (typeof host !== 'string' || !ALIAS_RE.test(host))) {
    return makeCodedError('INVALID', 'Ungültiger SSH-Alias.');
  }
  return null;
}

/** Label für den Schlüsselbund-Eintrag; Originalschreibweise des Hosts bleibt erhalten. */
function entryLabel(kind, host) {
  return `${APP_NAME}: ${kind === 'smb' ? 'SMB' : 'SSH'} ${host}`;
}

/** Einheitliche Fehlerabbildung für set und remove (non-zero Exit). */
function mapRunError(res) {
  if (res.spawnError === 'ENOENT') {
    return makeCodedError('NO_KEYRING', 'secret-tool nicht gefunden – Paket libsecret-tools installieren.');
  }
  if (res.timedOut) {
    return makeCodedError('TIMEOUT', 'Zeitüberschreitung.');
  }
  return makeCodedError('KEYRING_FAILED', 'Schlüsselbund-Fehler.');
}

/** Attribut-Paare für secret-tool (application, kind, host); id aus LEGACY_IDS findet Einträge aus früheren Namen. */
const attrs = (kind, host, id = APP_ID) => ['application', id, 'kind', kind, 'host', host.toLowerCase()];

/**
 * Schlüsselbund-Zugriff mit injizierbarem `run`.
 * Gibt { get, set, remove } zurück; alle Methoden sind async.
 * Einträge früherer Namen (LEGACY_IDS, neuester zuerst) ziehen beim ersten Lesen auf den neuen Namen um.
 */
export function createSecrets(deps = {}) {
  const runFn = deps.run ?? defaultRun;
  const ENV = { LC_ALL: 'C' };

  /** Passwort unter dem Namen id; null, wenn es keinen Eintrag gibt; wirft bei Schlüsselbund-Fehlern. */
  async function lookup(kind, host, id) {
    const res = await runFn('secret-tool', ['lookup', ...attrs(kind, host, id)], { timeoutMs: 30000, env: ENV });
    if (res.code === 0) {
      // Genau ein abschließendes \r?\n entfernen, nie trim().
      return res.stdout.replace(/\r?\n$/, '');
    }
    if (res.code === 1 && !res.stderr) {
      // secret-tool gibt Exit 1 ohne stderr aus, wenn kein Eintrag gefunden wurde.
      return null;
    }
    // ENOENT, TIMEOUT, Exit 1 mit stderr, Exit 2 usw.
    throw mapRunError(res);
  }

  /** Speichert unter dem neuen Namen; liefert das run-Ergebnis. Das Passwort geht nur über stdin. */
  function store(kind, host, password) {
    return runFn(
      'secret-tool',
      ['store', `--label=${entryLabel(kind, host)}`, ...attrs(kind, host)],
      { input: password, timeoutMs: 30000, env: ENV }
    );
  }

  /** Entfernt die Einträge aller früheren Namen; Fehler sind egal (dann bleibt einer eben liegen). */
  async function clearLegacy(kind, host) {
    for (const id of LEGACY_IDS) {
      try {
        await runFn('secret-tool', ['clear', ...attrs(kind, host, id)], { timeoutMs: 5000, env: ENV });
      } catch {
        // ignoriert
      }
    }
  }

  /**
   * Liest ein gespeichertes Passwort.
   * Rückgabe: Passwort-String, null (nicht gefunden), oder wirft.
   */
  async function get({ kind, host }) {
    const invalid = validate(kind, host);
    if (invalid) throw invalid;

    const current = await lookup(kind, host, APP_ID);
    if (current !== null) return current;

    for (const id of LEGACY_IDS) {
      let legacy;
      try {
        legacy = await lookup(kind, host, id);
      } catch {
        continue; // gescheiterter Lookup unter einem alten Namen gilt als »nicht gefunden«
      }
      if (legacy === null) continue;
      try {
        if ((await store(kind, host, legacy)).code === 0) await clearLegacy(kind, host);
      } catch {
        // Umziehen gescheitert: das Passwort gilt trotzdem, die alten Einträge bleiben.
      }
      return legacy;
    }
    return null;
  }

  /**
   * Speichert ein Passwort; überschreibt einen vorhandenen Eintrag.
   * Das Passwort geht ohne abschließenden Zeilenumbruch auf stdin.
   */
  async function set({ kind, host, password }) {
    const invalid = validate(kind, host);
    if (invalid) throw invalid;
    if (!isValidPassword(password)) {
      throw makeCodedError('INVALID', 'Ungültiges Passwort.');
    }

    const res = await store(kind, host, password);
    if (res.code !== 0) throw mapRunError(res);
    await clearLegacy(kind, host);
  }

  /**
   * Löscht einen gespeicherten Schlüsselbund-Eintrag (auch einen des früheren Namens).
   */
  async function remove({ kind, host }) {
    const invalid = validate(kind, host);
    if (invalid) throw invalid;

    const res = await runFn(
      'secret-tool',
      ['clear', ...attrs(kind, host)],
      { timeoutMs: 5000, env: ENV }
    );

    if (res.code !== 0) throw mapRunError(res);
    await clearLegacy(kind, host);
  }

  return { get, set, remove };
}
