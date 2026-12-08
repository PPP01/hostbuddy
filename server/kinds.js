import { findHost } from './sshconfig.js';
import { findMount } from './mounts.js';
import { onAccessName } from './onAccess.js';
import { findShare } from './smb.js';
import { findSmbServer, updateSmbServer } from './state.js';
import { resolveStoredPassword, resolveSmbCreds } from './credentials.js';
import { makeCodedError } from './errors.js';
import { entryLabel } from './targets.js';

/** Die beiden Mount-Arten; entspricht `entry.kind`. */
export const KIND = Object.freeze({ SSH: 'ssh', SMB: 'smb' });

// Eine Beschreibung je Art. Jede Funktion delegiert an das Backend bzw. an credentials.js.
// Ganz-Host heißt bei SSH `path === undefined`. Aushängen braucht keine Konfiguration,
// daher bekommt `unmount` kein Ziel und arbeitet nur mit den Eingaben und /proc/mounts.

/**
 * Einhängen bei Zugriff (#15): ist der Automount nicht scharf, erst scharf schalten und den Link am Ziel legen, dann
 * zugreifen. Liefert einen Eintrag wie die Mount-Liste (Mountpunkt = Link).
 */
async function mountOnAccess(host, entry, mountTarget, onAccess) {
  const remotePath = entry.path ?? '/';
  const name = onAccessName({ alias: host.alias, path: entry.path });
  if (onAccess.state(name) === 'off') {
    await onAccess.arm({ name, alias: host.alias, remotePath, ...mountTarget.onAccess });
    onAccess.syncLink(mountTarget.path, name, true);
  }
  await onAccess.mountNow({ name, alias: host.alias });
  return { alias: host.alias, remotePath, mountpoint: mountTarget.path, partial: entry.path !== undefined, onAccess: true };
}

const ssh = {
  /** Zustandsänderungen an SSH-Einträgen brauchen die vollständig gelesene SSH-Konfiguration. */
  needsCompleteConfig: true,
  /** Host aus der SSH-Konfiguration oder null. */
  findTarget: (entry, { hosts }) => findHost(hosts, entry.alias) ?? null,
  /** Eintrag in kanonischer Schreibweise des Alias; der Pfad bleibt erhalten. */
  targetEntry: (host, entry) => ({
    kind: KIND.SSH,
    alias: host.alias,
    ...(entry.path === undefined ? {} : { path: entry.path })
  }),
  isMounted: (host, entry, { mounts }) => findMount(mounts.list(), host.alias, entry.path) !== undefined,
  /** Schlüssel des Passworts im Schlüsselbund (und seines Merkzeichens). */
  secretKey: (host) => host.alias,
  resolveCreds: (host, body, state, secrets) => resolveStoredPassword('ssh', host.alias, body, state, secrets),
  /** Nach einer Anmeldung gibt es bei SSH außer dem Passwort nichts zu merken. */
  loginUpdate: () => null,
  /** mountTarget: eigenes Ziel ({ path, shared, onAccess? }) oder undefined (#9); mit onAccess über den Automount (#15). */
  mount(host, entry, creds, { mounts, onAccess }, mountTarget) {
    if (mountTarget?.onAccess) return mountOnAccess(host, entry, mountTarget, onAccess);
    const opts = {
      ...(creds.password !== undefined ? { password: creds.password } : {}),
      ...(entry.path ? { path: entry.path } : {}),
      ...(mountTarget ? { target: mountTarget } : {})
    };
    return mounts.mount(host.alias, Object.keys(opts).length > 0 ? opts : undefined);
  },
  /**
   * Ein eingehängter Automount (#15) geht an den Helfer und wird danach pausiert (disarm), sonst hängte ihn der nächste
   * Zugriff gleich wieder ein; »Einhängen« (mountOnAccess) oder der Login-Dienst schalten ihn wieder scharf. Alles
   * andere geht an fusermount3.
   */
  async unmount(entry, { lazy }, { mounts, onAccess }) {
    const name = onAccessName(entry);
    if (onAccess.state(name) === 'mounted') {
      await onAccess.unmount(name, { lazy });
      await onAccess.disarm(name);
      return;
    }
    await mounts.unmount(entry.alias, { lazy, path: entry.path });
  },
  label: entryLabel,
  /** Teilmounts landen nicht im Verlauf; der Verlauf gehört dem Host. */
  recentEntry: (entry) => (entry.path === undefined ? { kind: KIND.SSH, alias: entry.alias } : null),
  unknownError: () => makeCodedError('UNKNOWN_HOST', 'Unbekannter Host.')
};

const smb = {
  needsCompleteConfig: false,
  /** Gemerkter SMB-Server oder null. */
  findTarget: (entry, { state }) => findSmbServer(state.smb ?? [], entry.host) ?? null,
  targetEntry: (server, entry) => (entry.share === undefined
    ? { kind: KIND.SMB, host: server.host }
    : { kind: KIND.SMB, host: server.host, share: entry.share }),
  isMounted: (server, entry, { smb: backend }) => findShare(backend.list(), server.host, entry.share) !== undefined,
  secretKey: (server) => server.host,
  resolveCreds: (server, body, state, secrets) => resolveSmbCreds(server, body, state, secrets),
  /** Nach einer Anmeldung Benutzer und Domain am Server merken, sofern der Body sie mitbringt; sonst null. */
  loginUpdate: (server, body, creds) => (body.user === undefined && body.domain === undefined
    ? null
    : (state) => updateSmbServer(state, server.host, { user: creds.user, domain: creds.domain })),
  mount: (server, entry, creds, { smb: backend }) =>
    backend.mount({ host: server.host, share: entry.share, user: creds.user, domain: creds.domain, password: creds.password }),
  unmount: (entry, { lazy }, { smb: backend }) => backend.unmount({ host: entry.host, share: entry.share, lazy }),
  label: entryLabel,
  recentEntry: (entry) => ({ kind: KIND.SMB, host: entry.host, share: entry.share }),
  unknownError: () => makeCodedError('UNKNOWN_SERVER', 'Unbekannter SMB-Server.')
};

export const MOUNT_KINDS = Object.freeze({ [KIND.SSH]: ssh, [KIND.SMB]: smb });
