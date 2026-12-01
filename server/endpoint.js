import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { APP_ID, cacheDir } from './appId.js';

/** Version der Schnittstelle zwischen Server, Startprogramm und GNOME-Erweiterung. */
export const PROTOCOL = 1;

const KEY_RE = /^[0-9a-f]{64}$/;

export function endpointPath(home, id = APP_ID) {
  return path.join(cacheDir(home, id), 'endpoint.json');
}

/**
 * Schreibt die Endpunktdatei (Port, Client-Schlüssel, PID) atomar mit Modus 0600; sie ist nie halb sichtbar.
 */
export function writeEndpoint(file, { pid, port, startedAt, key }) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const data = JSON.stringify({ protocol: PROTOCOL, pid, port, startedAt, key });
  try {
    fs.writeFileSync(tmp, data, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Liest die Endpunktdatei; fehlende, kaputte oder falsch typisierte Dateien ergeben null. */
export function readEndpoint(file) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const { protocol, pid, port, startedAt, key } = data;
  if (!Number.isInteger(protocol) || !Number.isInteger(pid) || pid <= 0) return null;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  if (typeof startedAt !== 'number' || typeof key !== 'string' || !KEY_RE.test(key)) return null;
  return { protocol, pid, port, startedAt, key };
}

/** Entfernt die Endpunktdatei, aber nur, wenn sie noch zum Prozess `pid` gehört. */
export function removeEndpoint(file, pid) {
  const current = readEndpoint(file);
  if (current && current.pid !== pid) return;
  fs.rmSync(file, { force: true });
}
