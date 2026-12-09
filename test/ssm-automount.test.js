import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { q } from '../scripts/fixture-bin.js';

const HELPER = path.resolve('system/ssm-automount');
const { uid, gid, username: user } = os.userInfo();

/** Unit-Name nach den Regeln von `systemd-escape --path` (nur ASCII nötig). */
function unitName(p, suffix) {
  const parts = p.replace(/^\/+|\/+$/g, '').split('/');
  const escaped = parts.map((c) => [...Buffer.from(c)].map((b, i) => {
    const ch = String.fromCharCode(b);
    if (/[A-Za-z0-9:_]/.test(ch) || (ch === '.' && i > 0)) return ch;
    return `\\x${b.toString(16).padStart(2, '0')}`;
  }).join(''));
  return `${escaped.join('-')}.${suffix}`;
}

/** Legt einen echten Unix-Socket an und liefert eine Funktion zum Schließen. */
function listen(file) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(file, () => resolve(() => new Promise((r) => server.close(r))));
  });
}

/** Erzeugt ein temporäres Verzeichnis mit gefälschten Programmen. */
function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ssm-automount-test-'));
  const bin = path.join(tmp, 'bin');
  const run = path.join(tmp, 'run');
  const agentDir = path.join(run, 'user', String(uid));
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  fs.chmodSync(run, 0o755);

  const calls = path.join(tmp, 'calls.log');
  // Jede Fälschung hängt »<name> <args>« an calls.log an (für die Reihenfolge)
  // und schreibt die Argumente des letzten Aufrufs zeilenweise nach <name>.args.
  const head = (name) => [
    '#!/usr/bin/env bash',
    `TMP=${q(tmp)}`,
    `printf '%s\\n' "${name} $*" >> ${q(calls)}`,
    `printf '%s\\n' "$@" > "$TMP/${name}.args"`
  ];

  // findmnt: gibt die Dateisystemtypen aus tmp/findmnt.out aus (eine Zeile je
  // Mount am Pfad), mit -t gefiltert; ohne Treffer Exit 1 wie das echte findmnt.
  const findmnt = [
    ...head('findmnt'),
    'type=""',
    'for ((i=1; i<=$#; i++)); do',
    '  if [ "${!i}" = "-t" ]; then j=$((i+1)); type="${!j}"; fi',
    'done',
    '[ -f "$TMP/findmnt.out" ] || exit 1',
    'if [ -n "$type" ]; then',
    '  grep -x -- "$type" "$TMP/findmnt.out" || exit 1',
    'else',
    '  [ -s "$TMP/findmnt.out" ] || exit 1',
    '  cat "$TMP/findmnt.out"',
    'fi',
    ''
  ].join('\n');

  // systemctl: »stop« entfernt die Mounts (tmp/findmnt.out), außer tmp/stop.fails
  // existiert – dann Exit 1 und die Mounts bleiben.
  const systemctl = [
    ...head('systemctl'),
    'if [ "$1" = "stop" ]; then',
    '  if [ -f "$TMP/stop.fails" ]; then',
    '    echo "Job failed" >&2',
    '    exit 1',
    '  fi',
    '  rm -f "$TMP/findmnt.out"',
    'fi',
    'exit 0',
    ''
  ].join('\n');

  // systemd-escape: --path --suffix=<s> <pfad> nach den Regeln von systemd.
  const systemdEscape = [
    ...head('systemd-escape'),
    'export LC_ALL=C',
    'suffix=""; p=""',
    'for a in "$@"; do',
    '  case "$a" in',
    '    --path) ;;',
    '    --suffix=*) suffix="${a#--suffix=}" ;;',
    '    *) p="$a" ;;',
    '  esac',
    'done',
    'p="${p#/}"; p="${p%/}"',
    'out=""; first=1',
    'for ((i=0; i<${#p}; i++)); do',
    '  c="${p:i:1}"',
    '  if [ "$c" = "/" ]; then out+="-"; first=1; continue; fi',
    '  if [[ "$c" =~ [A-Za-z0-9:_] ]] || { [ "$c" = "." ] && [ $first -eq 0 ]; }; then',
    '    out+="$c"',
    '  else',
    '    printf -v h \'\\\\x%02x\' "\'$c"',
    '    out+="$h"',
    '  fi',
    '  first=0',
    'done',
    'echo "$out.$suffix"',
    ''
  ].join('\n');

  // systemd-mount: Exit aus tmp/systemd-mount.exit oder 0.
  const systemdMount = [
    ...head('systemd-mount'),
    'if [ -f "$TMP/systemd-mount.exit" ]; then',
    '  echo "Failed to start transient automount unit: Unit already exists." >&2',
    '  exit "$(cat "$TMP/systemd-mount.exit")"',
    'fi',
    'exit 0',
    ''
  ].join('\n');

  // umount: mit tmp/umount.busy »target is busy« und Exit 32, mit tmp/umount.fails ein anderer Fehler (Exit 1).
  const umount = [
    ...head('umount'),
    'if [ -f "$TMP/umount.busy" ]; then',
    '  mp=""; for a in "$@"; do mp="$a"; done',
    '  echo "umount: $mp: target is busy." >&2',
    '  exit 32',
    'fi',
    'if [ -f "$TMP/umount.fails" ]; then',
    '  echo "umount: kaputt" >&2',
    '  exit 1',
    'fi',
    'rm -f "$TMP/findmnt.out"',
    'exit 0',
    ''
  ].join('\n');

  for (const [name, text] of [
    ['findmnt', findmnt], ['systemctl', systemctl], ['systemd-escape', systemdEscape],
    ['systemd-mount', systemdMount], ['umount', umount]
  ]) {
    fs.writeFileSync(path.join(bin, name), text, { mode: 0o755 });
  }

  const closers = [];

  async function cleanup() {
    for (const close of closers) await close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  function runHelper(args, { stdin = '', env = {} } = {}) {
    const result = spawnSync(HELPER, args, {
      input: stdin,
      env: {
        SSM_AUTOMOUNT_TEST_DIR: tmp,
        PATH: `${bin}:${process.env.PATH}`,
        LANG: 'de_DE.UTF-8',
        ...env
      },
      encoding: 'utf8',
      timeout: 10000
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  function mp(name) {
    return path.join(run, user, name);
  }

  function readFile(name) {
    const p = path.join(tmp, name);
    if (!fs.existsSync(p)) return null;
    return fs.readFileSync(p, 'utf8');
  }

  /** Aufrufe als Liste »<name> <args>«. */
  function callLog() {
    return (readFile('calls.log') ?? '').split('\n').filter(Boolean);
  }

  function resetLogs() {
    for (const f of fs.readdirSync(tmp)) {
      if (f === 'calls.log' || f.endsWith('.args')) fs.unlinkSync(path.join(tmp, f));
    }
  }

  function setMounts(...types) {
    fs.writeFileSync(path.join(tmp, 'findmnt.out'), types.map((t) => `${t}\n`).join(''));
  }

  async function socket(name, dir = agentDir) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    closers.push(await listen(file));
    return file;
  }

  return { tmp, run, agentDir, cleanup, runHelper, mp, readFile, callLog, resetLogs, setMounts, socket };
}

const FIXED = `uid=${uid},gid=${gid},allow_other,default_permissions,nosuid,nodev,reconnect,`
  + 'ServerAliveInterval=15,ServerAliveCountMax=3,ConnectTimeout=10,BatchMode=yes';
const SSH_COMMAND = `ssh_command=setpriv --reuid=${uid} --regid=${gid} --init-groups -- ssh`;

describe('ssm-automount', () => {
  let t;
  beforeEach(() => { t = setup(); });
  afterEach(async () => { await t.cleanup(); });

  const arm = (overrides = {}) => {
    const a = { name: 'ha-1a2b', alias: 'homeassistant', path: '/homeassistant', agent: '-', idle: '600', follow: '-', ...overrides };
    return ['arm', a.name, a.alias, a.path, a.agent, a.idle, a.follow];
  };

  it('arm ruft systemd-mount mit den festen Optionen und legt den Baum an', () => {
    const r = t.runHelper(arm());
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);

    const mp = t.mp('ha-1a2b');
    assert.equal(t.readFile('systemd-mount.args'), [
      '--automount=yes',
      '--timeout-idle-sec=600',
      '--property=TimeoutSec=30s',
      '--collect',
      '-t', 'fuse.sshfs',
      '-o', `${FIXED},${SSH_COMMAND}`,
      'homeassistant:/homeassistant/',
      mp
    ].join('\n') + '\n');

    assert.equal(fs.statSync(t.run).mode & 0o777, 0o755);
    assert.equal(fs.statSync(mp).mode & 0o777, 0o755);
    const userDir = fs.statSync(path.join(t.run, user));
    assert.equal(userDir.mode & 0o777, 0o750, 'nur Eigentümer und Gruppe kommen hinein');
    assert.equal(userDir.gid, gid);
  });

  it('stellt einen Benutzerordner älterer Versionen (0755) auf 0750 um', () => {
    const userDir = path.join(t.run, user);
    for (const args of [arm(), ['unmount', 'ha-1a2b'], ['disarm', 'ha-1a2b']]) {
      fs.mkdirSync(userDir, { recursive: true });
      fs.chmodSync(userDir, 0o755);
      if (args[0] === 'unmount') t.setMounts('autofs', 'fuse.sshfs');
      const r = t.runHelper(args);
      assert.equal(r.status, 0, `${args[0]}: ${r.stderr}`);
      assert.equal(fs.statSync(userDir).mode & 0o777, 0o750, args[0]);
    }
  });

  it('arm hängt an einen Pfad mit »/« am Ende keinen zweiten an', () => {
    const r = t.runHelper(arm({ path: '/' }));
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.match(t.readFile('systemd-mount.args'), /^homeassistant:\/$/m);
  });

  it('arm übergibt einen gültigen Agent-Socket als IdentityAgent', async () => {
    const sock = await t.socket('agent');
    const r = t.runHelper(arm({ agent: sock }));
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    const args = t.readFile('systemd-mount.args');
    assert.ok(args.includes(`\n${FIXED},${SSH_COMMAND} -o IdentityAgent=${sock}\n`), args);
  });

  it('arm ergänzt follow_symlinks nur mit »follow«', () => {
    let r = t.runHelper(arm({ follow: 'follow' }));
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.ok(t.readFile('systemd-mount.args').includes(`\n${FIXED},follow_symlinks,${SSH_COMMAND}\n`));

    r = t.runHelper(arm({ follow: '-' }));
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.doesNotMatch(t.readFile('systemd-mount.args'), /follow_symlinks/);
  });

  it('arm ist wiederholbar und räumt vorher die eigenen Units ab', () => {
    const mp = t.mp('ha-1a2b');
    const units = `${unitName(mp, 'automount')} ${unitName(mp, 'mount')}`;

    let r = t.runHelper(arm());
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);

    // Zweiter Lauf: Automount ist scharf (autofs), aber nichts eingehängt
    t.setMounts('autofs');
    t.resetLogs();
    r = t.runHelper(arm());
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);

    const log = t.callLog();
    const stop = log.indexOf(`systemctl stop ${units}`);
    const reset = log.indexOf(`systemctl reset-failed ${units}`);
    const mount = log.findIndex((l) => l.startsWith('systemd-mount '));
    assert.ok(stop >= 0 && reset > stop && mount > reset, log.join('\n'));
  });

  it('arm lässt einen eingehängten Mount in Ruhe (Exit 5)', () => {
    t.setMounts('autofs', 'fuse.sshfs');
    const r = t.runHelper(arm());
    assert.equal(r.status, 5);
    assert.match(r.stderr, /belegt/);
    assert.equal(t.callLog().filter((l) => l.startsWith('systemctl ') || l.startsWith('systemd-mount ')).length, 0);
  });

  it('arm meldet einen Fehler von systemd-mount mit Exit 4', () => {
    fs.writeFileSync(path.join(t.tmp, 'systemd-mount.exit'), '1');
    const r = t.runHelper(arm());
    assert.equal(r.status, 4);
    assert.match(r.stderr, /Unit already exists/);
  });

  it('arm verweigert ungültige Argumente ohne systemd-mount', async () => {
    const valid = await t.socket('agent');
    const commaSock = await t.socket('s,ssh_command=x');
    const spaceSock = await t.socket('s x');
    const otherUser = await t.socket('s', path.join(t.run, 'user', String(uid + 1)));
    const link = path.join(t.agentDir, 'link');
    fs.symlinkSync(valid, link);

    const cases = [
      arm({ name: '../x' }),
      arm({ name: 'a/b' }),
      arm({ name: '-x' }),
      arm({ name: 'A' }),
      arm({ name: 'a'.repeat(65) }),
      arm({ alias: '-oProxyCommand=x' }),
      arm({ alias: 'a b' }),
      arm({ alias: '' }),
      arm({ path: 'rel' }),
      arm({ path: '/a,b' }),
      arm({ path: '/a/../b' }),
      arm({ path: '/..' }),
      arm({ path: '/a\\b' }),
      arm({ path: '/a\nb' }),
      arm({ path: '/a\tb' }),
      arm({ agent: '/tmp/x' }),
      arm({ agent: `/run/user/${uid + 1}/s` }),
      arm({ agent: otherUser }),
      arm({ agent: commaSock }),
      arm({ agent: spaceSock }),
      arm({ agent: `${t.agentDir}/../s` }),
      arm({ agent: `${t.agentDir}/./agent` }),
      arm({ agent: `${t.agentDir}//agent` }),
      arm({ agent: link }),
      arm({ agent: path.join(t.agentDir, 'fehlt') }),
      arm({ agent: '' }),
      arm({ idle: '59' }),
      arm({ idle: '86401' }),
      arm({ idle: 'abc' }),
      arm({ idle: '0600' }),
      arm({ follow: 'yes' }),
      arm({ follow: 'follow,suid' }),
      arm().slice(0, 6),
      [...arm(), 'extra']
    ];
    for (const args of cases) {
      t.resetLogs();
      const r = t.runHelper(args);
      assert.equal(r.status, 2, `Erwartet Exit 2 für: ${JSON.stringify(args)} – stderr: ${r.stderr}`);
      assert.equal(t.readFile('systemd-mount.args'), null, `systemd-mount aufgerufen für: ${JSON.stringify(args)}`);
      assert.equal(t.readFile('systemctl.args'), null, `systemctl aufgerufen für: ${JSON.stringify(args)}`);
    }
    // Die Grenzwerte selbst sind gültig
    for (const idle of ['60', '86400']) {
      const r = t.runHelper(arm({ idle }));
      assert.equal(r.status, 0, `Leerlauf ${idle}: ${r.stderr}`);
    }
    // Ein Name mit genau 64 Zeichen ist gültig
    const r = t.runHelper(arm({ name: 'a'.repeat(64) }));
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  });

  it('verweigert ohne SUDO_UID, mit UID 0 und mit unpassendem SUDO_USER', () => {
    let r = t.runHelper(arm(), { env: { SUDO_UID: 'abc' } });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /nur über sudo/);

    r = t.runHelper(arm(), { env: { SUDO_UID: '0' } });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /nur über sudo/);

    r = t.runHelper(arm(), { env: { SUDO_USER: `${user}x` } });
    assert.equal(r.status, 3);
    assert.equal(t.readFile('systemd-mount.args'), null);
  });

  it('verweigert einen Symlink im Baum', () => {
    const elsewhere = path.join(t.tmp, 'woanders');
    fs.mkdirSync(elsewhere, { mode: 0o755 });
    fs.symlinkSync(elsewhere, path.join(t.run, user));
    const r = t.runHelper(arm());
    assert.equal(r.status, 3);
    assert.equal(t.readFile('systemd-mount.args'), null);
  });

  it('disarm stoppt die eigenen Units und entfernt den Ordner', () => {
    assert.equal(t.runHelper(arm()).status, 0);
    t.setMounts('autofs');
    t.resetLogs();

    const mp = t.mp('ha-1a2b');
    const units = `${unitName(mp, 'automount')} ${unitName(mp, 'mount')}`;
    const r = t.runHelper(['disarm', 'ha-1a2b']);
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.ok(t.callLog().includes(`systemctl stop ${units}`), t.callLog().join('\n'));
    assert.ok(t.callLog().includes(`systemctl reset-failed ${units}`));
    assert.equal(fs.existsSync(mp), false);
  });

  it('disarm gelingt auch, wenn nichts scharf war', () => {
    const r = t.runHelper(['disarm', 'ha-1a2b']);
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  });

  it('disarm meldet »belegt«, wenn der Mount nicht weichen will', () => {
    assert.equal(t.runHelper(arm()).status, 0);
    t.setMounts('autofs', 'fuse.sshfs');
    fs.writeFileSync(path.join(t.tmp, 'stop.fails'), '');
    const r = t.runHelper(['disarm', 'ha-1a2b']);
    assert.equal(r.status, 5);
    assert.match(r.stderr, /belegt/);
    assert.equal(fs.existsSync(t.mp('ha-1a2b')), true);
  });

  it('disarm meldet Exit 4, wenn der Automount sich nicht stoppen lässt', () => {
    assert.equal(t.runHelper(arm()).status, 0);
    t.setMounts('autofs');
    fs.writeFileSync(path.join(t.tmp, 'stop.fails'), '');
    const r = t.runHelper(['disarm', 'ha-1a2b']);
    assert.equal(r.status, 4);
    assert.match(r.stderr, /Automount lässt sich nicht stoppen/);
    assert.equal(fs.existsSync(t.mp('ha-1a2b')), true);
  });

  it('disarm und unmount erreichen nur Units unter dem eigenen Baum', () => {
    for (const args of [
      ['disarm', '../x'], ['disarm', 'a/b'], ['disarm', '-x'], ['disarm'], ['disarm', 'a', 'b'],
      ['unmount', '../x'], ['unmount', '-x'], ['unmount'], ['unmount', 'a', '--sonst'], ['unmount', 'a', '--lazy', 'b']
    ]) {
      t.resetLogs();
      const r = t.runHelper(args);
      assert.equal(r.status, 2, `Erwartet Exit 2 für: ${args.join(' ')}`);
      assert.equal(t.callLog().length, 0, `Aufrufe für ${args.join(' ')}: ${t.callLog().join('\n')}`);
    }

    // Ein Name, der wie eine fremde Unit aussieht, bleibt ein Ordner im Baum
    t.resetLogs();
    const r = t.runHelper(['disarm', 'home-patric-x.mount']);
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    const prefix = unitName(path.join(t.run, user, 'x'), 'mount').replace(/x\.mount$/, '');
    const units = t.callLog().filter((l) => l.startsWith('systemctl ')).flatMap((l) => l.split(' ').slice(2));
    assert.ok(units.length > 0);
    for (const unit of units) assert.ok(unit.startsWith(prefix), `fremde Unit: ${unit}`);
  });

  it('unmount ohne eingehängten Mount tut nichts', () => {
    t.setMounts('autofs');
    const r = t.runHelper(['unmount', 'ha-1a2b']);
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.equal(t.readFile('umount.args'), null);
  });

  it('unmount hängt nur fuse.sshfs aus, auf Wunsch verzögert', () => {
    assert.equal(t.runHelper(arm()).status, 0);
    const mp = t.mp('ha-1a2b');

    t.setMounts('autofs', 'fuse.sshfs');
    t.resetLogs();
    let r = t.runHelper(['unmount', 'ha-1a2b']);
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.equal(t.readFile('umount.args'), `-c\n-t\nfuse.sshfs\n${mp}\n`);
    // Der Automount bleibt: kein systemctl
    assert.equal(t.readFile('systemctl.args'), null);

    t.setMounts('autofs', 'fuse.sshfs');
    t.resetLogs();
    r = t.runHelper(['unmount', 'ha-1a2b', '--lazy']);
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.equal(t.readFile('umount.args'), `-c\n-l\n-t\nfuse.sshfs\n${mp}\n`);
    assert.equal(t.readFile('systemctl.args'), null);
  });

  it('unmount meldet »belegt« mit Exit 5', () => {
    assert.equal(t.runHelper(arm()).status, 0);
    t.setMounts('autofs', 'fuse.sshfs');
    fs.writeFileSync(path.join(t.tmp, 'umount.busy'), '');
    const r = t.runHelper(['unmount', 'ha-1a2b']);
    assert.equal(r.status, 5);
    assert.match(r.stderr, /belegt/);
  });

  it('unmount meldet Exit 4 bei einem anderen umount-Fehler und gibt dessen Text aus', () => {
    assert.equal(t.runHelper(arm()).status, 0);
    t.setMounts('autofs', 'fuse.sshfs');
    fs.writeFileSync(path.join(t.tmp, 'umount.fails'), '');
    const r = t.runHelper(['unmount', 'ha-1a2b']);
    assert.equal(r.status, 4);
    assert.match(r.stderr, /umount: kaputt/);
    assert.doesNotMatch(r.stderr, /belegt/);
  });

  it('--probe liest drei Zeilen und --version gibt die Version aus', () => {
    let r = t.runHelper(['--probe'], { stdin: 'a\nb\nc\n' });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.match(r.stdout, /probe ok/);

    r = t.runHelper(['--probe'], { stdin: 'a\nb\n' });
    assert.equal(r.status, 2);

    r = t.runHelper(['--probe'], { stdin: 'a\nb\nc\nX' });
    assert.equal(r.status, 2);

    r = t.runHelper(['--version']);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /ssm-automount 1/);

    r = t.runHelper(['frobnicate']);
    assert.equal(r.status, 2);
  });
});
