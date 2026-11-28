import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFakeBinaries } from './fixture-bin.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ssh-mounter-fixture-'));
const sshDir = path.join(home, '.ssh');
fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 });

fs.writeFileSync(path.join(sshDir, 'id_ed25519'), 'PRIVATE KEY FIXTURE\n', { mode: 0o600 });
fs.writeFileSync(path.join(sshDir, 'id_ed25519.pub'), 'ssh-ed25519 AAAA fixture\n', { mode: 0o644 });

fs.writeFileSync(
  path.join(sshDir, 'winscp.config'),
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
    'Include ~/.ssh/winscp.config',
    'Host *',
    '    ServerAliveInterval 15'
  ].join('\n') + '\n',
  { mode: 0o600 }
);

const procFile = path.join(home, 'proc-mounts');
const busyFile = path.join(home, 'busy');
const launchLog = path.join(home, 'launch.log');
const keyringDir = path.join(home, 'fake-keyring');
const mountRoot = path.join(home, 'cifs-mnt');
const binDir = path.join(home, 'fake-bin');

fs.writeFileSync(procFile, '', { mode: 0o600 });
fs.mkdirSync(keyringDir, { recursive: true });
fs.mkdirSync(mountRoot, { recursive: true });
const runtimeDir = path.join(home, 'run');
fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });

createFakeBinaries(binDir, { procFile, busyFile, launchLog, keyringDir, mountRoot });

process.stdout.write(`Simulierter Mount: busyFile anlegen → Aushängen meldet »belegt«: ${busyFile}\n`);
process.stdout.write(`Gestartete Programme (wezterm, code, xdg-open) werden protokolliert: ${launchLog}\n`);
process.stdout.write(`systemctl und notify-send werden protokolliert: ${launchLog}\n`);
process.stdout.write(
  `Einhängen beim Login simulieren: HOME=${home} XDG_RUNTIME_DIR=${runtimeDir} PATH=${binDir}:$PATH SSM_PROC_MOUNTS=${procFile} SSM_CIFS_HELPER=${path.join(binDir, 'ssm-cifs')} SSM_CIFS_MOUNT_ROOT=${mountRoot} SSM_SMB_PROBE=0 bin/ssh-mounter --automount\n`
);
process.stdout.write('SMB in der Fixture:\n');
process.stdout.write('  nas.test   – Passwort »geheim«; Freigaben: Filme, Meine Fotos, Musik, admin$.\n');
process.stdout.write('  gast.test  – ohne Passwort (-U guest -N); gleiche Freigaben.\n');
process.stdout.write('  weg.test   – Server nicht erreichbar (mount error 113).\n');
process.stdout.write('SSH in der Fixture:\n');
process.stdout.write('  passwort   – erwartet Passwort »geheim« (password_stdin).\n');
process.stdout.write('  fehler     – Connection refused.\n');
process.stdout.write('  schluessel – Host-Key-Konflikt.\n');
process.stdout.write(`Schlüsselbund-Verzeichnis (fake-keyring): ${keyringDir}\n`);

const child = spawn('node', [path.resolve('server/index.js')], {
  env: {
    ...process.env,
    HOME: home,
    SSM_PROC_MOUNTS: procFile,
    SSM_CIFS_HELPER: path.join(binDir, 'ssm-cifs'),
    SSM_CIFS_MOUNT_ROOT: mountRoot,
    SSM_FAKE_MOUNT_ROOT: mountRoot,
    SSM_SMB_PROBE: '0',
    PATH: `${binDir}:${process.env.PATH}`,
    SSM_IDLE_GRACE_MS: '600000',
    SSM_STARTUP_MS: '600000'
  },
  stdio: ['ignore', 'inherit', 'inherit']
});

function cleanup() {
  try {
    child.kill('SIGTERM');
  } catch {}
  fs.rmSync(home, { recursive: true, force: true });
}

process.on('SIGINT', () => {
  cleanup();
  process.exit(0);
});
process.on('SIGTERM', () => {
  cleanup();
  process.exit(0);
});

child.on('exit', (code) => {
  fs.rmSync(home, { recursive: true, force: true });
  process.exit(code ?? 0);
});
