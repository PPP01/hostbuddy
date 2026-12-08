// Gemeinsame Fehlerhilfen für alle Servermodule.

/** Erzeugt einen Error mit .code-Eigenschaft. */
export function makeCodedError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * MOUNT_FAILED, den ein erneuter Versuch nicht behebt (Problem mit dem eigenen Ziel, #9): `permanent: true`,
 * damit der Automount sofort meldet statt bis zum Ablauf der Frist zu warten.
 */
export function makePermanentError(message) {
  return Object.assign(makeCodedError('MOUNT_FAILED', message), { permanent: true });
}

/** Ersetzt alle Vorkommen von `secret` in `text` durch '***'; bei leerem/fehlendem secret gibt text unverändert zurück. */
export function redactSecret(text, secret) {
  if (!secret) return text;
  return text.split(secret).join('***');
}
