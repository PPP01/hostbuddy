import { isValidHost, isValidPassword } from './smb.js';
import { ALIAS_RE } from './sshconfig.js';
import { makeCodedError } from './errors.js';
import { run as defaultRun } from './run.js';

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
  return kind === 'smb' ? `ssh-mounter: SMB ${host}` : `ssh-mounter: SSH ${host}`;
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

/** Attribut-Paare für secret-tool (application, kind, host). */
const attrs = (kind, host) => ['application', 'ssh-mounter', 'kind', kind, 'host', host.toLowerCase()];

/**
 * Schlüsselbund-Zugriff mit injizierbarem `run`.
 * Gibt { get, set, remove } zurück; alle Methoden sind async.
 */
export function createSecrets(deps = {}) {
  const runFn = deps.run ?? defaultRun;
  const ENV = { LC_ALL: 'C' };

  /**
   * Liest ein gespeichertes Passwort.
   * Rückgabe: Passwort-String, null (nicht gefunden), oder wirft.
   */
  async function get({ kind, host }) {
    const invalid = validate(kind, host);
    if (invalid) throw invalid;

    const res = await runFn(
      'secret-tool',
      ['lookup', ...attrs(kind, host)],
      { timeoutMs: 30000, env: ENV }
    );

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

    const label = entryLabel(kind, host);
    const res = await runFn(
      'secret-tool',
      ['store', `--label=${label}`, ...attrs(kind, host)],
      { input: password, timeoutMs: 30000, env: ENV }
    );

    if (res.code === 0) return;
    throw mapRunError(res);
  }

  /**
   * Löscht einen gespeicherten Schlüsselbund-Eintrag.
   */
  async function remove({ kind, host }) {
    const invalid = validate(kind, host);
    if (invalid) throw invalid;

    const res = await runFn(
      'secret-tool',
      ['clear', ...attrs(kind, host)],
      { timeoutMs: 5000, env: ENV }
    );

    if (res.code === 0) return;
    throw mapRunError(res);
  }

  return { get, set, remove };
}
