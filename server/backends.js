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
export function createBackends({
  home,
  env = process.env,
  uid = process.getuid(),
  run = defaultRun,
  readProcMounts = procMountsReader(env) ?? readSystemProcMounts,
  // Eigene SMB-Ziele (#9): () => Map »host/share« (klein) → absoluter Linkpfad.
  linkTargets
}) {
  const mountsBase = path.join(home, 'mnt');
  const mounts = createMounts({ base: mountsBase, home, uid, readProcMounts, run });
  const smb = createSmb({
    base: mountsBase,
    mountRoot: env.SSM_CIFS_MOUNT_ROOT || `/run/ssm-cifs/mnt/${uid}`,
    readProcMounts,
    helper: env.SSM_CIFS_HELPER || DEFAULT_CIFS_HELPER,
    run,
    probe: env.SSM_SMB_PROBE === '0' ? async () => true : defaultProbe,
    linkTargets
  });
  return { mounts, smb, mountsBase };
}
