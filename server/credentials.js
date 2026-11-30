import { makeCodedError } from './errors.js';
import { passwordKey, hasPasswordFlag } from './state.js';

/**
 * Löst ein gespeichertes Passwort auf: Body → Schlüsselbund → keins.
 * Wirft bei Schlüsselbund-Fehler AUTH_REQUIRED (mit keyringCode); die Route antwortet dann 401.
 */
export async function resolveStoredPassword(kind, key, body, state, secrets) {
  if (body.password !== undefined) {
    return { password: body.password, source: 'body' };
  }
  if (hasPasswordFlag(state, passwordKey(kind, key))) {
    let pw;
    try {
      pw = await secrets.get({ kind, host: key });
    } catch (cause) {
      const err = makeCodedError('AUTH_REQUIRED', 'Schlüsselbund nicht erreichbar.');
      err.keyringCode = typeof cause?.code === 'string' && cause.code ? cause.code : 'KEYRING_FAILED';
      throw err;
    }
    if (typeof pw === 'string' && pw !== '') {
      return { password: pw, source: 'keyring' };
    }
  }
  return { password: undefined, source: 'none' };
}

/**
 * Löst SMB-Zugangsdaten auf: Body-Passwort, Schlüsselbund oder Gast.
 */
export async function resolveSmbCreds(server, body, state, secrets) {
  const { password, source } = await resolveStoredPassword('smb', server.host, body, state, secrets);
  return { user: body.user ?? server.user, domain: body.domain ?? server.domain, password, source };
}
