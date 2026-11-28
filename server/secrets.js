import { isValidHost, isValidPassword } from './smb.js';
import { ALIAS_RE } from './sshconfig.js';
import { run as defaultRun } from './run.js';

// Schlüsselbund-Zugriff über `secret-tool` (Paket libsecret-tools).
// Jede Operation bekommt genau die Attribute application/kind/host;
// das Passwort geht ausschließlich über stdin, nie über Argumente.

function makeSecretsError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/** Prüft kind und host; gibt einen Fehler oder null zurück. */
function validate(kind, host) {
  if (kind !== 'smb' && kind !== 'ssh') {
    return makeSecretsError('INVALID', 'Ungültiger Typ – erlaubt sind "smb" und "ssh".');
  }
  if (kind === 'smb' && !isValidHost(host)) {
    return makeSecretsError('INVALID', 'Ungültiger SMB-Host.');
  }
  if (kind === 'ssh' && (typeof host !== 'string' || !ALIAS_RE.test(host))) {
    return makeSecretsError('INVALID', 'Ungültiger SSH-Alias.');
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
    return makeSecretsError('NO_KEYRING', 'secret-tool nicht gefunden – Paket libsecret-tools installieren.');
  }
  if (res.timedOut) {
    return makeSecretsError('TIMEOUT', 'Zeitüberschreitung.');
  }
  return makeSecretsError('KEYRING_FAILED', 'Schlüsselbund-Fehler.');
}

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

    const hostLower = host.toLowerCase();
    const res = await runFn(
      'secret-tool',
      ['lookup', 'application', 'ssh-mounter', 'kind', kind, 'host', hostLower],
      { timeoutMs: 30000, env: ENV }
    );

    // Reihenfolge: ENOENT → TIMEOUT → Passwort / null / Fehler
    if (res.spawnError === 'ENOENT') {
      throw makeSecretsError('NO_KEYRING', 'secret-tool nicht gefunden – Paket libsecret-tools installieren.');
    }
    if (res.timedOut) {
      throw makeSecretsError('TIMEOUT', 'Zeitüberschreitung.');
    }
    if (res.code === 1 && !res.stderr) {
      // secret-tool gibt Exit 1 ohne stderr aus, wenn kein Eintrag gefunden wurde.
      return null;
    }
    if (res.code === 0) {
      // Genau ein abschließendes \r?\n entfernen, nie trim().
      return res.stdout.replace(/\r?\n$/, '');
    }
    // Exit 1 mit stderr, Exit 2 usw.
    throw makeSecretsError('KEYRING_FAILED', 'Schlüsselbund-Fehler.');
  }

  /**
   * Speichert ein Passwort; überschreibt einen vorhandenen Eintrag.
   * Das Passwort geht ohne abschließenden Zeilenumbruch auf stdin.
   */
  async function set({ kind, host, password }) {
    const invalid = validate(kind, host);
    if (invalid) throw invalid;
    if (!isValidPassword(password)) {
      throw makeSecretsError('INVALID', 'Ungültiges Passwort.');
    }

    const hostLower = host.toLowerCase();
    const label = entryLabel(kind, host);
    const res = await runFn(
      'secret-tool',
      ['store', `--label=${label}`, 'application', 'ssh-mounter', 'kind', kind, 'host', hostLower],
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

    const hostLower = host.toLowerCase();
    const res = await runFn(
      'secret-tool',
      ['clear', 'application', 'ssh-mounter', 'kind', kind, 'host', hostLower],
      { timeoutMs: 5000, env: ENV }
    );

    if (res.code === 0) return;
    throw mapRunError(res);
  }

  return { get, set, remove };
}
