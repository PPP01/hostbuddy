import fs from 'node:fs';
import path from 'node:path';
import { createMounts } from './mounts.js';
import { procMountsReader, readSystemProcMounts } from './procmounts.js';
import { run as defaultRun } from './run.js';
import { createSmb, defaultProbe, DEFAULT_CIFS_HELPER } from './smb.js';

export { DEFAULT_CIFS_HELPER };

/**
 * Baut beide Mount-Backends (SSH und SMB) aus Umgebung und Home-Verzeichnis.
 * Die Variablen SSM_CIFS_MOUNT_ROOT, SSM_CIFS_HELPER und SSM_SMB_PROBE werden nur hier gelesen; /proc/mounts liest
 * ohne Angabe von readProcMounts der Standard-Reader bzw. die Datei aus SSM_PROC_MOUNTS.
 */
// Echter Pfad oder der Pfad selbst, wenn er (noch) nicht existiert.
function realpathSyncOr(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

export function createBackends({
  home,
  env = process.env,
  uid = process.getuid(),
  run = defaultRun,
  readProcMounts = procMountsReader(env) ?? readSystemProcMounts,
  // Eigene SMB-Ziele (#9): () => Map »host/share« (klein) → absoluter Linkpfad.
  linkTargets,
  // Basisverzeichnis (#8): () => absoluter Pfad, bei jedem Zugriff gelesen; Standard ~/mnt.
  mountBase = () => path.join(home, 'mnt'),
  // Alte Basisverzeichnisse eines offenen Umzugs (#8): () => absolute Pfade.
  ownBases
}) {
  // Echter Pfad: der Kernel trägt Mountpunkte mit aufgelösten Symlinks in /proc/mounts ein.
  const mountsBase = () => realpathSyncOr(mountBase());
  const mountRoot = env.SSM_CIFS_MOUNT_ROOT || `/run/ssm-cifs/mnt/${uid}`;
  // Auch alte Verzeichnisse als echter Pfad, sonst erkennt isOwnFolder bei verlinktem Home deren Ordner nicht.
  const realOwnBases = ownBases && (() => ownBases().map(realpathSyncOr));
  const mounts = createMounts({ base: mountsBase, ownBases: realOwnBases, home, uid, readProcMounts, run });
  const smb = createSmb({
    base: mountsBase,
    mountRoot,
    readProcMounts,
    helper: env.SSM_CIFS_HELPER || DEFAULT_CIFS_HELPER,
    run,
    probe: env.SSM_SMB_PROBE === '0' ? async () => true : defaultProbe,
    linkTargets
  });
  return { mounts, smb, mountsBase, mountRoot };
}
