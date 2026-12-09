// Baut ein Fixture-HOME (SSH-Konfiguration, gefälschte Systemwerkzeuge) für manuelle Tests und das
// Prüfskript der GNOME-Erweiterung. Kann auch als Programm laufen: gibt die Umgebung als JSON aus.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFakeBinaries } from './fixture-bin.js';

/**
 * Legt ein temporäres HOME an. Liefert Pfade und `env` (Umgebung für den Server: PATH mit Fakes, umgeleitete
 * Mount-Tabelle, CIFS-Helfer).
 */
export function createFixtureHome(baseDir = os.tmpdir()) {
  const home = fs.mkdtempSync(path.join(baseDir, 'hostbuddy-fixture-'));
  const sshDir = path.join(home, '.ssh');
  fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 });

  fs.writeFileSync(path.join(sshDir, 'id_ed25519'), 'PRIVATE KEY FIXTURE\n', { mode: 0o600 });
  fs.writeFileSync(path.join(sshDir, 'id_ed25519.pub'), 'ssh-ed25519 AAAA fixture\n', { mode: 0o644 });

  fs.writeFileSync(
    path.join(sshDir, 'hostbuddy.config'),
    [
      '# ── Home ──',
      'Host ha',
      '    HostName 192.168.1.20',
      '    User homeassistant',
      '# ── Docker ──',
      'Host docker1',
      '    HostName 192.168.1.30',
      '    User patric',
      'Host docker2',
      '    HostName 192.168.1.31',
      '    Port 2222',
      '# ── Online ──',
      'Host web1',
      '    HostName example.invalid',
      '# ── Test ──',
      'Host fehler',
      '    HostName 192.0.2.1',
      '    User test',
      'Host schluessel',
      '    HostName 192.0.2.2',
      '    User test',
      'Host passwort',
      '    HostName 192.0.2.3',
      '    User test'
    ].join('\n') + '\n',
    { mode: 0o600 }
  );

  fs.writeFileSync(
    path.join(sshDir, 'config'),
    [
      'Include ~/.ssh/hostbuddy.config',
      'Host *',
      '    ServerAliveInterval 15',
      'Host gh.test',
      '    User git',
      '    IdentityFile ~/.ssh/id_ed25519',
      '    IdentitiesOnly yes',
      'Host zwei1 zwei2',
      '    HostName 192.0.2.9'
    ].join('\n') + '\n',
    { mode: 0o600 }
  );

  const procFile = path.join(home, 'proc-mounts');
  const busyFile = path.join(home, 'busy');
  const launchLog = path.join(home, 'launch.log');
  const keyringDir = path.join(home, 'fake-keyring');
  const mountRoot = path.join(home, 'cifs-mnt');
  const binDir = path.join(home, 'fake-bin');
  const runtimeDir = path.join(home, 'run');
  // Einhängen bei Zugriff (#15): Baum des Fake-Helfers und eine fstab-Testdatei.
  const automountRoot = path.join(home, 'automount');
  const fstabFile = path.join(home, 'fstab');

  fs.writeFileSync(procFile, '', { mode: 0o600 });
  fs.mkdirSync(keyringDir, { recursive: true });
  fs.mkdirSync(mountRoot, { recursive: true });
  fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(automountRoot, { recursive: true });
  // Ziel ~/Server/web1 (in der Oberfläche als Ziel von web1 eintragen) trifft den fstab-Hinweis; der Rest ist Kommentar.
  fs.writeFileSync(
    fstabFile,
    [
      '# /etc/fstab (Fixture)',
      '# UUID=0000-0000 / ext4 defaults 0 1',
      `web1:/ ${path.join(home, 'Server', 'web1')} fuse.sshfs noauto,x-systemd.automount,_netdev 0 0`
    ].join('\n') + '\n'
  );

  createFakeBinaries(binDir, { procFile, busyFile, launchLog, keyringDir, mountRoot, automountRoot, automountUser: os.userInfo().username });

  const env = {
    HOME: home,
    SSM_PROC_MOUNTS: procFile,
    SSM_CIFS_HELPER: path.join(binDir, 'ssm-cifs'),
    SSM_CIFS_MOUNT_ROOT: mountRoot,
    SSM_FAKE_MOUNT_ROOT: mountRoot,
    SSM_SMB_PROBE: '0',
    SSM_AUTOMOUNT_HELPER: path.join(binDir, 'ssm-automount'),
    SSM_AUTOMOUNT_ROOT: automountRoot,
    SSM_AUTOMOUNT_TRIGGER: path.join(binDir, 'ssm-automount-trigger'),
    SSM_FSTAB: fstabFile,
    PATH: `${binDir}:${process.env.PATH}`
  };
  return { home, procFile, busyFile, launchLog, keyringDir, mountRoot, binDir, runtimeDir, automountRoot, fstabFile, env };
}

function isDirectRun() {
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1] ?? '')).href;
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  process.stdout.write(`${JSON.stringify(createFixtureHome(process.argv[2]))}\n`);
}
