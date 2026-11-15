/**
 * Maskiert einen String für eine POSIX-Shell: in einfache Anführungszeichen,
 * enthaltene einfache Anführungszeichen werden zu '\''.
 */
export function shellQuote(s) {
  return `'${String(s).replaceAll("'", "'\\''")}'`;
}
