import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createFixtureHome } from './fixture-home.js';
import { endpointPath, readEndpoint } from '../server/endpoint.js';
import { request } from '../server/client.js';

const { home, procFile, busyFile, launchLog, keyringDir, mountRoot, binDir, runtimeDir, automountRoot, fstabFile } = createFixtureHome();

process.stdout.write(`Simulierter Mount: busyFile anlegen → Aushängen meldet »belegt«: ${busyFile}\n`);
process.stdout.write(`Gestartete Programme (wezterm, code, xdg-open) werden protokolliert: ${launchLog}\n`);
process.stdout.write(`systemctl und notify-send werden protokolliert: ${launchLog}\n`);
process.stdout.write(
  `Einhängen beim Login simulieren: HOME=${home} XDG_RUNTIME_DIR=${runtimeDir} PATH=${binDir}:$PATH SSM_PROC_MOUNTS=${procFile} SSM_CIFS_HELPER=${path.join(binDir, 'ssm-cifs')} SSM_CIFS_MOUNT_ROOT=${mountRoot} SSM_SMB_PROBE=0 SSM_AUTOMOUNT_HELPER=${path.join(binDir, 'ssm-automount')} SSM_AUTOMOUNT_ROOT=${automountRoot} SSM_AUTOMOUNT_TRIGGER=${path.join(binDir, 'ssm-automount-trigger')} SSM_FSTAB=${fstabFile} bin/hostdock --automount\n`
);
process.stdout.write('SMB in der Fixture:\n');
process.stdout.write('  nas.test   – Passwort »geheim«; Freigaben: Filme, Meine Fotos, Musik, admin$.\n');
process.stdout.write('  gast.test  – ohne Passwort (-U guest -N); gleiche Freigaben.\n');
process.stdout.write('  weg.test   – Server nicht erreichbar (mount error 113).\n');
process.stdout.write('SSH in der Fixture:\n');
process.stdout.write('  passwort   – erwartet Passwort »geheim« (password_stdin).\n');
process.stdout.write('  fehler     – Connection refused.\n');
process.stdout.write('  schluessel – Host-Key-Konflikt.\n');
process.stdout.write('  gh.test    – fremder Host in ~/.ssh/config (nach Host *), zum Übernehmen.\n');
process.stdout.write('  zwei1/zwei2 – ein Block mit zwei Aliasen in ~/.ssh/config (gesperrt).\n');
process.stdout.write('Einhängen bei Zugriff: Fake-Helfer; fstab-Hinweis mit Ziel ~/Server/web1 bei web1; Alias »fehler« bleibt unerreichbar.\n');
process.stdout.write(`Schlüsselbund-Verzeichnis (fake-keyring): ${keyringDir}\n`);

// Der Server öffnet Fenster selbst; in der Fixture schreibt ein Ersatz-Browser nur die Start-URL auf, die wir ausgeben.
const urlLog = path.join(home, 'start-urls.log');
const fakeBrowser = path.join(home, 'fixture-browser');
fs.writeFileSync(fakeBrowser, `#!/bin/sh\nfor a in "$@"; do case "$a" in --app=*) echo "\${a#--app=}" >> '${urlLog}';; esac; done\n`, { mode: 0o755 });

const child = spawn('node', [path.resolve('server/index.js')], {
  env: {
    ...process.env,
    HOME: home,
    HOSTDOCK_BROWSER: fakeBrowser,
    SSM_PROC_MOUNTS: procFile,
    SSM_CIFS_HELPER: path.join(binDir, 'ssm-cifs'),
    SSM_CIFS_MOUNT_ROOT: mountRoot,
    SSM_FAKE_MOUNT_ROOT: mountRoot,
    SSM_SMB_PROBE: '0',
    SSM_AUTOMOUNT_HELPER: path.join(binDir, 'ssm-automount'),
    SSM_AUTOMOUNT_ROOT: automountRoot,
    SSM_AUTOMOUNT_TRIGGER: path.join(binDir, 'ssm-automount-trigger'),
    SSM_FSTAB: fstabFile,
    PATH: `${binDir}:${process.env.PATH}`,
    SSM_IDLE_GRACE_MS: '600000',
    SSM_STARTUP_MS: '600000'
  },
  stdio: ['ignore', 'pipe', 'inherit']
});

let printed = 0;
function printNewUrls() {
  const urls = fs.existsSync(urlLog) ? fs.readFileSync(urlLog, 'utf8').split('\n').filter(Boolean) : [];
  for (const url of urls.slice(printed)) {
    process.stdout.write(`Start-URL (einmal gültig, 60 s): ${url}\n`);
  }
  printed = urls.length;
}

let stdoutBuf = '';
child.stdout.on('data', (d) => {
  process.stdout.write(d);
  stdoutBuf += d.toString();
  if (!stdoutBuf.includes('READY ')) return;
  stdoutBuf = '';
  const ep = readEndpoint(endpointPath(home));
  if (!ep) return;
  process.stdout.write(`Weitere Start-URL: HOME=${home} node server/client.js window\n`);
  request(ep, 'POST', '/api/window', { force: true }).catch((err) => process.stderr.write(`Fenster: ${err.message}\n`));
  setInterval(printNewUrls, 200).unref();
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
