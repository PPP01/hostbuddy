// Gemeinsame Fehlerhilfen für alle Servermodule.

/** Erzeugt einen Error mit .code-Eigenschaft. */
export function makeCodedError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/** Ersetzt alle Vorkommen von `secret` in `text` durch '***'; bei leerem/fehlendem secret gibt text unverändert zurück. */
export function redactSecret(text, secret) {
  if (!secret) return text;
  return text.split(secret).join('***');
}
