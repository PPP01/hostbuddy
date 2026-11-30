import { run as defaultRun } from './run.js';
import { shellQuote } from './shell.js';
import { normalizeRemotePath } from './paths.js';

export const MAX_ENTRIES = 500;

// -n: Standardeingabe von /dev/null, damit ssh nie auf Eingaben wartet.
const SSH_OPTIONS = ['-n', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'StrictHostKeyChecking=accept-new'];
const BUFFER_LIMIT_CODE = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
// Steuerzeichen (C0, DEL, C1) und das Ersatzzeichen für nicht als UTF-8 lesbare Bytes.
const BAD_NAME_RE = /[\p{Cc}�/\\]/u;

function makeRemoteError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

// Skript für eine POSIX-/BusyBox-ash-Shell: wechselt in den Ordner $1 (Exit-Code 3, wenn das scheitert) und
// gibt alle Unterordner NUL-getrennt aus. Der Pfad kommt als Positionsparameter und steht nie im Skripttext;
// das Skript enthält kein einfaches Anführungszeichen, damit die einzige Maskierungsebene unten genügt.
export const LIST_SCRIPT =
  'cd -- "$1" 2>/dev/null || exit 3; for d in * .[!.]* ..?*; do [ -d "$d" ] && printf "%s\\0" "$d"; done; exit 0';

/**
 * Befehlszeile für ssh: ein Argument, das jede Login-Shell des Servers gleich liest (nur eine
 * Maskierungsebene je Wert, keine verschachtelte Maskierung).
 */
export function buildRemoteCommand(remotePath) {
  return `sh -c ${shellQuote(LIST_SCRIPT)} sh ${shellQuote(remotePath)}`;
}

function classifyFailure(res) {
  if (res.timedOut) {
    return makeRemoteError('TIMEOUT', 'Zeitüberschreitung: Der Server hat nicht rechtzeitig geantwortet.');
  }
  if (res.code === 3) {
    return makeRemoteError('NOT_FOUND', 'Ordner nicht gefunden oder keine Berechtigung');
  }
  const stderr = res.stderr ?? '';
  if (stderr.includes('REMOTE HOST IDENTIFICATION HAS CHANGED') || stderr.includes('Host key verification failed')) {
    return makeRemoteError(
      'HOSTKEY',
      'Der Hostschlüssel des Servers hat sich geändert oder ist nicht bestätigt. Verbindung abgelehnt.'
    );
  }
  if (stderr.includes('Permission denied')) {
    return makeRemoteError('DENIED', 'Zugriff verweigert (Permission denied).');
  }
  if (res.code === 255 && !res.spawnError) {
    return makeRemoteError('UNREACHABLE', 'Server nicht erreichbar.');
  }
  return makeRemoteError('SSH_FAILED', stderr.trim() || 'SSH-Aufruf fehlgeschlagen.');
}

function sortByName(names) {
  const cmp = (a, b) => a.localeCompare(b, 'de');
  const visible = names.filter((n) => !n.startsWith('.')).sort(cmp);
  const hidden = names.filter((n) => n.startsWith('.')).sort(cmp);
  return [...visible, ...hidden];
}

/**
 * Erzeugt die Fernzugriffs-Schicht: listet pro Aufruf eine Ordnerebene per SSH auf.
 */
export function createRemote({ run = defaultRun, timeoutMs = 10000 } = {}) {
  // Ende der Warteschlange je Alias (Kleinschreibung); Einträge verschwinden, sobald nichts mehr wartet.
  const tails = new Map();

  async function listOnce(alias, parent) {
    const res = await run('ssh', [...SSH_OPTIONS, '--', alias, buildRemoteCommand(parent)], { timeoutMs });
    let bufferHit = false;
    if (res.spawnError === BUFFER_LIMIT_CODE && !res.timedOut) {
      bufferHit = true;
    } else if (res.code !== 0 || res.spawnError || res.timedOut) {
      throw classifyFailure(res);
    }

    const parts = (res.stdout ?? '').split('\0');
    // Das letzte Stück ist leer (Ausgabe endet mit NUL) oder, bei der Puffergrenze, ein möglicherweise
    // abgeschnittener Name und fällt weg. Bei der Puffergrenze ist die Auswahl damit eine Teilmenge in der
    // Reihenfolge des entfernten Systems, nicht die ersten 500 der vollständig sortierten Liste – bewusst so.
    parts.pop();
    const names = [...new Set(parts.filter((n) => n !== '' && n !== '.' && n !== '..' && !BAD_NAME_RE.test(n)))];

    const sorted = sortByName(names);
    const truncated = bufferHit || sorted.length > MAX_ENTRIES;
    const dirs = sorted.slice(0, MAX_ENTRIES).map((name) => ({
      name,
      path: parent === '/' ? `/${name}` : `${parent}/${name}`
    }));
    return { path: parent, dirs, truncated };
  }

  function listDirs(alias, remotePath) {
    const normalized = normalizeRemotePath(remotePath);
    if (normalized === null) {
      return Promise.reject(makeRemoteError('INVALID_PATH', 'Ungültiger Pfad.'));
    }
    const parent = normalized === '' ? '/' : normalized;
    const key = String(alias).toLowerCase();
    const previous = tails.get(key) ?? Promise.resolve();
    const job = previous.then(async () => {
      try {
        return await listOnce(alias, parent);
      } finally {
        // Räumt auf, bevor der Aufrufer das Ergebnis sieht; nur das Ende der Warteschlange wird entfernt.
        if (tails.get(key) === tail) tails.delete(key);
      }
    });
    const tail = job.then(
      () => {},
      () => {}
    );
    tails.set(key, tail);
    return job;
  }

  return { listDirs, _pendingCount: () => tails.size };
}
