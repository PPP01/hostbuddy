import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMounts } from './mounts.js';
import { createOnAccess, DEFAULT_AUTOMOUNT_HELPER, DEFAULT_AUTOMOUNT_ROOT } from './onAccess.js';
import { procMountsReader, readSystemProcMounts } from './procmounts.js';
import { run as defaultRun } from './run.js';
import { createSmb, defaultProbe, DEFAULT_CIFS_HELPER } from './smb.js';

export { DEFAULT_AUTOMOUNT_HELPER, DEFAULT_CIFS_HELPER };

/**
 * Baut die Mount-Backends (SSH, SMB und Einhängen bei Zugriff) aus Umgebung und Home-Verzeichnis.
 * Die Variablen SSM_CIFS_MOUNT_ROOT, SSM_CIFS_HELPER, SSM_SMB_PROBE, SSM_AUTOMOUNT_HELPER, SSM_AUTOMOUNT_ROOT,
 * SSM_AUTOMOUNT_TRIGGER und SSM_FSTAB werden nur hier gelesen; /proc/mounts liest ohne Angabe von readProcMounts der
 * Standard-Reader bzw. die Datei aus SSM_PROC_MOUNTS.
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
  // Benutzername für den Baum des Automount-Helfers (<root>/<benutzer>/<name>), wie SUDO_USER im Helfer.
  user = os.userInfo().username,
  run = defaultRun,
  readProcMounts = procMountsReader(env) ?? readSystemProcMounts,
  // Eigene SMB-Ziele (#9): () => Map »host/share« (klein) → absoluter Linkpfad.
  linkTargets,
  // Ziele mit Einhängen bei Zugriff (#15): () => Map Name im Helferbaum → absoluter Linkpfad.
  links = () => new Map(),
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
  const fstabPath = env.SSM_FSTAB || '/etc/fstab';
  // Testnaht wie SSM_SMB_PROBE: ein Programm, das den Zugriff auf den Baumpfad simuliert (Fixture ohne Kernel-Automount).
  const trigger = env.SSM_AUTOMOUNT_TRIGGER;
  const onAccess = createOnAccess({
    helperPath: env.SSM_AUTOMOUNT_HELPER || DEFAULT_AUTOMOUNT_HELPER,
    root: env.SSM_AUTOMOUNT_ROOT || DEFAULT_AUTOMOUNT_ROOT,
    user,
    uid,
    runFn: run,
    readProcMounts,
    readFstab: () => fs.readFileSync(fstabPath, 'utf8'),
    triggerFn: trigger ? (p, opts) => run(trigger, [p], opts) : undefined,
    env
  });
  const mounts = createMounts({
    base: mountsBase,
    ownBases: realOwnBases,
    home,
    uid,
    readProcMounts,
    run,
    onAccessMounts: (procMountsText) => onAccess.mountedLinks(links(), procMountsText)
  });
  const smb = createSmb({
    base: mountsBase,
    mountRoot,
    readProcMounts,
    helper: env.SSM_CIFS_HELPER || DEFAULT_CIFS_HELPER,
    run,
    probe: env.SSM_SMB_PROBE === '0' ? async () => true : defaultProbe,
    linkTargets
  });
  return { mounts, smb, onAccess, mountsBase, mountRoot };
}
