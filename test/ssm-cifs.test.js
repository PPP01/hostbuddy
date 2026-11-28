import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HELPER = path.resolve('system/ssm-cifs');
const uid = String(process.getuid());
const gid = String(process.getgid());

// Einfach-Anfuehrungszeichen fuer Bash
const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;

/** Erzeugt ein temporaeres Verzeichnis mit gefaelschten Programmen. */
function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ssm-cifs-test-'));
  const bin = path.join(tmp, 'bin');
  const run = path.join(tmp, 'run');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(run, { mode: 0o755, recursive: true });

  // Gefaelschtes findmnt:
  // - Ohne -t und Pfad == Baum-Wurzel: prueft tmp/rootmounted.
  // - Ohne -t (mount-Pruefung): prueft tmp/mounted, gibt $mp aus.
  // - Mit -t (umount-Pruefung, -o FSTYPE): prueft tmp/mounted, gibt tmp/findmnt.out oder »cifs« aus.
  // - Mit -o VFS-OPTIONS,FS-OPTIONS: gibt tmp/findmnt.opts oder Standard-Optionen aus.
  // -C wird akzeptiert und ignoriert (keine Pfadkanonisierung).
  // Protokolliert Argumente nach tmp/findmnt.args.
  const findmnt = [
    '#!/usr/bin/env bash',
    `MOUNTED=${q(path.join(tmp, 'mounted'))}`,
    `ROOT_MOUNTED=${q(path.join(tmp, 'rootmounted'))}`,
    `OUT_FILE=${q(path.join(tmp, 'findmnt.out'))}`,
    `OPTS_FILE=${q(path.join(tmp, 'findmnt.opts'))}`,
    `ARGS=${q(path.join(tmp, 'findmnt.args'))}`,
    'printf "%s\\n" "$@" > "$ARGS"',
    'mp=""',
    'has_t=0',
    'has_vfs_opts=0',
    'for ((i=1; i<=$#; i++)); do',
    '  if [ "${!i}" = "-M" ]; then',
    '    j=$((i+1))',
    '    mp="${!j}"',
    '  fi',
    '  if [ "${!i}" = "-t" ]; then has_t=1; fi',
    '  if [ "${!i}" = "-o" ]; then',
    '    j=$((i+1))',
    '    case "${!j}" in VFS-OPTIONS*) has_vfs_opts=1 ;; esac',
    '  fi',
    'done',
    '# Ohne -t und mit dem Baum-Wurzelpfad: Wurzel-Mountpunkt-Pruefung',
    `tree_root=${q(path.join(tmp, 'run'))}`,
    'if [ "$mp" = "$tree_root" ] && [ "$has_t" = "0" ] && [ "$has_vfs_opts" = "0" ]; then',
    '  if [ -e "$ROOT_MOUNTED" ]; then',
    '    echo "$mp"',
    '    exit 0',
    '  fi',
    '  exit 1',
    'fi',
    '# VFS-OPTIONS-Pruefung (Verteidigung in der Tiefe nach mount)',
    '# Ausgabe mit -r: zwei Spalten durch Leerzeichen getrennt.',
    'if [ "$has_vfs_opts" = "1" ]; then',
    '  if [ -f "$OPTS_FILE" ]; then',
    '    cat "$OPTS_FILE"',
    '    exit 0',
    '  fi',
    '  echo "rw,nosuid,nodev,relatime forceuid,uid=1000,gid=1000,file_mode=0600,dir_mode=0700"',
    '  exit 0',
    'fi',
    '# Standard: Mountpunkt-Pruefung',
    'if [ -e "$MOUNTED" ]; then',
    '  if [ "$has_t" = "1" ]; then',
    '    # Mit -t: FSTYPE-Ausgabe (fuer umount-Pruefung)',
    '    if [ -f "$OUT_FILE" ]; then',
    '      cat "$OUT_FILE"',
    '    else',
    '      echo "cifs"',
    '    fi',
    '  else',
    '    # Ohne -t: TARGET-Ausgabe (fuer mount-Pruefung)',
    '    echo "$mp"',
    '  fi',
    '  exit 0',
    'fi',
    'exit 1',
    ''
  ].join('\n');

  // Gefaelschtes mount: Argumente und komplette Umgebung protokollieren.
  // Passwort von PASSWD_FD nach tmp/pw.seen. Exit aus tmp/mount.exit oder 0.
  // Bei Erfolg: chmod 0700 auf den Mountpunkt (simuliert dir_mode=0700) und
  // tmp/mounted anlegen, damit findmnt den Mount erkennt.
  const mount = [
    '#!/usr/bin/env bash',
    `ARGS=${q(path.join(tmp, 'mount.args'))}`,
    `PW_SEEN=${q(path.join(tmp, 'pw.seen'))}`,
    `ENV_FILE=${q(path.join(tmp, 'mount.env'))}`,
    `EXIT_FILE=${q(path.join(tmp, 'mount.exit'))}`,
    `MOUNTED_MARKER=${q(path.join(tmp, 'mounted'))}`,
    'printf "%s\\n" "$@" > "$ARGS"',
    '# Komplette Umgebung und alle Argumente protokollieren',
    'env > "$ENV_FILE"',
    'printf "\\n--- ARGS ---\\n" >> "$ENV_FILE"',
    'printf "%s\\n" "$@" >> "$ENV_FILE"',
    'if [ -n "${PASSWD_FD:-}" ]; then',
    '  cat <&"$PASSWD_FD" > "$PW_SEEN"',
    'fi',
    'if [ -f "$EXIT_FILE" ]; then',
    '  rc=$(cat "$EXIT_FILE")',
    '  if [ "$rc" != "0" ]; then',
    '    echo "mount error(13): Permission denied" >&2',
    '    exit "$rc"',
    '  fi',
    'fi',
    '# Erfolg: Mountpunkt auf 0700 setzen (simuliert dir_mode) und als eingehaengt markieren',
    'mp_arg="$4"',
    'if [ -d "$mp_arg" ]; then',
    '  chmod 0700 "$mp_arg"',
    'fi',
    ': > "$MOUNTED_MARKER"',
    'exit 0',
    ''
  ].join('\n');

  // Gefaelschtes umount: Argumente nach tmp/umount.args, Exit aus tmp/umount.exit oder 0.
  const umount = [
    '#!/usr/bin/env bash',
    `ARGS=${q(path.join(tmp, 'umount.args'))}`,
    `EXIT_FILE=${q(path.join(tmp, 'umount.exit'))}`,
    'printf "%s\\n" "$@" > "$ARGS"',
    'if [ -f "$EXIT_FILE" ]; then',
    '  rc=$(cat "$EXIT_FILE")',
    '  if [ "$rc" != "0" ]; then',
    '    mp=""',
    '    for a in "$@"; do mp="$a"; done',
    '    echo "umount: $mp: target is busy." >&2',
    '    exit "$rc"',
    '  fi',
    'fi',
    'exit 0',
    ''
  ].join('\n');

  // Gefaelschtes timeout: Verwirft -k <n> <m>, fuehrt den Rest aus.
  // Schreibt <m> nach tmp/timeout.args.
  // Protokolliert komplette Umgebung und Argumente nach tmp/timeout.env.
  const timeout = [
    '#!/usr/bin/env bash',
    `TOUT_ARGS=${q(path.join(tmp, 'timeout.args'))}`,
    `TOUT_ENV=${q(path.join(tmp, 'timeout.env'))}`,
    '# Komplette Umgebung und alle Argumente protokollieren',
    'env > "$TOUT_ENV"',
    'printf "\\n--- ARGS ---\\n" >> "$TOUT_ENV"',
    'printf "%s\\n" "$@" >> "$TOUT_ENV"',
    'shift  # -k',
    'shift  # <n>',
    'secs="$1"; shift  # <m>',
    'printf "%s" "$secs" > "$TOUT_ARGS"',
    'exec "$@"',
    ''
  ].join('\n');

  for (const [name, text] of [['findmnt', findmnt], ['mount', mount], ['umount', umount], ['timeout', timeout]]) {
    const file = path.join(bin, name);
    fs.writeFileSync(file, text, { mode: 0o755 });
  }

  function cleanup() {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  function runHelper(args, stdin = '', envExtra = {}) {
    const result = spawnSync(HELPER, args, {
      input: stdin,
      env: {
        SUDO_UID: uid,
        SUDO_GID: gid,
        SSM_CIFS_TEST_DIR: tmp,
        PATH: `${bin}:${process.env.PATH}`,
        LANG: 'de_DE.UTF-8',
        ...envExtra
      },
      encoding: 'utf8',
      timeout: 10000
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  function mp(host, share) {
    return path.join(run, 'mnt', uid, host, share);
  }

  function readFile(name) {
    const p = path.join(tmp, name);
    if (!fs.existsSync(p)) return null;
    return fs.readFileSync(p, 'utf8');
  }

  return { tmp, bin, run, cleanup, runHelper, mp, readFile };
}

describe('ssm-cifs', () => {
  let t;
  beforeEach(() => { t = setup(); });
  afterEach(() => { t.cleanup(); });

  it('verweigert ohne SUDO_UID, mit nicht-numerischer und mit UID 0', () => {
    // Ohne SUDO_UID
    let r = t.runHelper(['mount', 'nas', 'daten'], 'u\nd\np\n', { SUDO_UID: '' });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /nur über sudo/);

    // Nicht-numerische UID
    r = t.runHelper(['mount', 'nas', 'daten'], 'u\nd\np\n', { SUDO_UID: 'abc' });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /nur über sudo/);

    // UID 0
    r = t.runHelper(['mount', 'nas', 'daten'], 'u\nd\np\n', { SUDO_UID: '0' });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /nur über sudo/);
  });

  it('verweigert ungültige Argumente ohne Seiteneffekt', () => {
    const cases = [
      ['mount', 'nas', '../x'],
      ['mount', 'nas', 'a,b'],
      ['mount', 'nas;rm', 'a'],
      ['mount', 'nas', '-a'],
      ['mount', 'nas', 'a', 'extra'],
      ['umount', 'nas'],
      ['umount', 'nas', 'a', '--sonst'],
      ['frobnicate']
    ];
    for (const args of cases) {
      const r = t.runHelper(args, 'u\nd\np\n');
      assert.equal(r.status, 2, `Erwartet Exit 2 für: ${args.join(' ')}`);
      assert.equal(t.readFile('mount.args'), null, `mount.args darf nicht existieren für: ${args.join(' ')}`);
      // Kein Ordner unter tmp/run
      const mntDir = path.join(t.run, 'mnt');
      assert.equal(fs.existsSync(mntDir), false, `mnt-Ordner darf nicht existieren für: ${args.join(' ')}`);
    }
  });

  it('verweigert unvollständiges oder überlanges stdin', () => {
    const cases = [
      // Zwei Zeilen (dritte fehlt)
      'patric\nWG\n',
      // Vier Zeilen (eine zu viel)
      'patric\nWG\ngeheim\nmehr\n',
      // Dritte Zeile ohne abschliessenden Zeilenumbruch
      'patric\nWG\ngeheim',
      // Vierte Zeile ohne Zeilenumbruch (muss trotzdem abgelehnt werden)
      'patric\nWG\ngeheim\nX',
      // Passwort ueber 254 Byte
      'patric\n\n' + 'x'.repeat(255) + '\n',
      // Benutzer mit Komma
      'a,b\nWG\ngeheim\n',
      // Benutzer mit Gleichheitszeichen
      'a=b\nWG\ngeheim\n',
      // Benutzer mit fuehrendem Leerzeichen
      ' a\nWG\ngeheim\n',
      // Passwort gesetzt, Benutzer leer
      '\nWG\ngeheim\n'
    ];
    for (const stdin of cases) {
      const r = t.runHelper(['mount', 'nas', 'daten'], stdin);
      assert.equal(r.status, 2, `Erwartet Exit 2 für stdin: ${JSON.stringify(stdin)}`);
      assert.equal(t.readFile('mount.args'), null, `mount.args darf nicht existieren für stdin: ${JSON.stringify(stdin)}`);
    }
  });

  it('hängt mit PASSWD_FD ein, legt den Baum an und reicht LC_ALL=C durch', () => {
    const r = t.runHelper(['mount', 'nas', 'Meine Fotos'], 'patric\nWG\ngeheim\n');
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);

    const mp = t.mp('nas', 'Meine Fotos');

    // mount.args pruefen
    const mountArgs = t.readFile('mount.args');
    assert.ok(mountArgs !== null, 'mount.args muss existieren');
    const expectedArgs = [
      '-t', 'cifs',
      `//nas/Meine Fotos`, mp,
      '-o', `username=patric,domain=WG,uid=${uid},gid=${gid},forceuid,forcegid,file_mode=0600,dir_mode=0700,nounix,soft,nosuid,nodev,iocharset=utf8`
    ].join('\n') + '\n';
    assert.equal(mountArgs, expectedArgs);

    // pw.seen pruefen
    const pwSeen = t.readFile('pw.seen');
    assert.equal(pwSeen, 'geheim');

    // mount.env: PASSWD_FD=3 und LC_ALL=C muessen in der Umgebung stehen
    const mountEnv = t.readFile('mount.env');
    assert.match(mountEnv, /^PASSWD_FD=3$/m);
    assert.match(mountEnv, /^LC_ALL=C$/m);

    // Passwort darf nirgends in der Umgebung oder den Argumenten vorkommen (nur in pw.seen)
    assert.doesNotMatch(mountEnv, /geheim/);

    // Auch in timeout.env darf das Passwort nicht auftauchen
    const timeoutEnv = t.readFile('timeout.env');
    assert.doesNotMatch(timeoutEnv, /geheim/);

    // timeout.args pruefen
    const timeoutArgs = t.readFile('timeout.args');
    assert.equal(timeoutArgs, '18');

    // Mountpunkt existiert als Verzeichnis
    assert.equal(fs.statSync(mp).isDirectory(), true);
  });

  it('legt den Baum mit Modus 0755 an', () => {
    const r = t.runHelper(['mount', 'nas', 'daten'], 'patric\nWG\ngeheim\n');
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);

    // Elternkomponenten muessen 0755 haben
    for (const dir of [
      t.run,
      path.join(t.run, 'mnt'),
      path.join(t.run, 'mnt', uid),
      path.join(t.run, 'mnt', uid, 'nas')
    ]) {
      const mode = fs.statSync(dir).mode & 0o777;
      assert.equal(mode, 0o755, `Modus von ${dir} ist ${mode.toString(8)}, erwartet 755`);
    }

    // Mountpunkt hat 0700 nach dem (simulierten) Mount (dir_mode=0700)
    const mpMode = fs.statSync(t.mp('nas', 'daten')).mode & 0o777;
    assert.equal(mpMode, 0o700, `Mountpunkt hat Modus ${mpMode.toString(8)}, erwartet 700 (dir_mode)`);
  });

  it('lässt die Domain weg, wenn leer', () => {
    const r = t.runHelper(['mount', 'nas', 'daten'], 'patric\n\ngeheim\n');
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);

    const mountArgs = t.readFile('mount.args');
    // Optionsstring ohne domain=
    assert.doesNotMatch(mountArgs, /domain=/);
    // Beginnt mit username=patric,uid=
    assert.match(mountArgs, /username=patric,uid=/);
  });

  it('hängt ohne Passwort als Gast ein', () => {
    const r = t.runHelper(['mount', 'nas', 'daten'], '\n\n\n');
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);

    const mountArgs = t.readFile('mount.args');
    // Optionsstring beginnt mit guest,username=guest,
    assert.match(mountArgs, /guest,username=guest,/);

    // mount.env ohne PASSWD_FD (darf leer oder nicht gesetzt sein)
    const mountEnv = t.readFile('mount.env');
    assert.doesNotMatch(mountEnv, /^PASSWD_FD=\d/m);

    // pw.seen existiert nicht
    assert.equal(t.readFile('pw.seen'), null);
  });

  it('reicht stderr und Exit-Code von mount durch und räumt den Mountpunkt auf', () => {
    // mount.exit = 32
    fs.writeFileSync(path.join(t.tmp, 'mount.exit'), '32');
    const r = t.runHelper(['mount', 'nas', 'daten'], 'patric\nWG\ngeheim\n');
    assert.equal(r.status, 32);
    assert.match(r.stderr, /mount error\(13\)/);
    // Mountpunkt existiert danach nicht mehr
    assert.equal(fs.existsSync(t.mp('nas', 'daten')), false);
  });

  it('verweigert Symlink im Baum und belegten Mountpunkt', () => {
    // (a) Host-Ordner als Symlink
    fs.mkdirSync(path.join(t.run, 'mnt'), { mode: 0o755 });
    const uidDir = path.join(t.run, 'mnt', uid);
    fs.mkdirSync(uidDir, { mode: 0o755 });
    const realTarget = path.join(t.tmp, 'real-target');
    fs.mkdirSync(realTarget, { recursive: true });
    fs.symlinkSync(realTarget, path.join(uidDir, 'nas'));

    let r = t.runHelper(['mount', 'nas', 'daten'], 'patric\nWG\ngeheim\n');
    assert.equal(r.status, 3);
    assert.equal(t.readFile('mount.args'), null);

    // Aufraeumen fuer (b)
    fs.rmSync(path.join(uidDir, 'nas'));
    fs.rmSync(realTarget, { recursive: true });

    // (b) Mountpunkt bereits belegt (findmnt meldet Erfolg)
    fs.writeFileSync(path.join(t.tmp, 'mounted'), '');
    r = t.runHelper(['mount', 'nas', 'daten'], 'patric\nWG\ngeheim\n');
    assert.equal(r.status, 3);
  });

  it('verweigert Einhängen, wenn die Wurzel ein Mountpunkt ist', () => {
    fs.writeFileSync(path.join(t.tmp, 'rootmounted'), '');
    const r = t.runHelper(['mount', 'nas', 'daten'], 'patric\nWG\ngeheim\n');
    assert.equal(r.status, 3);
    assert.equal(t.readFile('mount.args'), null);
  });

  it('hängt nur bestätigte CIFS-Mounts aus', () => {
    const mp = t.mp('nas', 'daten');

    // Ohne tmp/mounted: umount verweigert
    let r = t.runHelper(['umount', 'nas', 'daten']);
    assert.equal(r.status, 3);
    assert.equal(t.readFile('umount.args'), null);

    // Mit tmp/mounted und vorhandenem Mountpunkt (alle Komponenten mit 0755)
    for (const dir of [
      path.join(t.run, 'mnt'),
      path.join(t.run, 'mnt', uid),
      path.join(t.run, 'mnt', uid, 'nas'),
      mp
    ]) {
      fs.mkdirSync(dir, { mode: 0o755 });
    }
    fs.writeFileSync(path.join(t.tmp, 'mounted'), '');

    r = t.runHelper(['umount', 'nas', 'daten']);
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);

    // umount.args pruefen
    const umountArgs = t.readFile('umount.args');
    assert.ok(umountArgs !== null);
    assert.equal(umountArgs, `-c\n-t\ncifs\n${mp}\n`);

    // findmnt.args pruefen
    const findmntArgs = t.readFile('findmnt.args');
    assert.ok(findmntArgs !== null);
    assert.match(findmntArgs, /-M/);
    assert.match(findmntArgs, new RegExp(mp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(findmntArgs, /-t/);
    assert.match(findmntArgs, /cifs/);

    // timeout.args pruefen
    assert.equal(t.readFile('timeout.args'), '8');

    // Mountpunkt und Host-Ordner sind entfernt
    assert.equal(fs.existsSync(mp), false);
    assert.equal(fs.existsSync(path.join(t.run, 'mnt', uid, 'nas')), false);

    // Mit --lazy – Baum mit 0755 neu anlegen
    for (const dir of [
      path.join(t.run, 'mnt'),
      path.join(t.run, 'mnt', uid),
      path.join(t.run, 'mnt', uid, 'nas'),
      t.mp('nas', 'daten2')
    ]) {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o755 });
    }
    // Alte Dateien loeschen, damit neue geschrieben werden
    for (const f of ['umount.args', 'timeout.args', 'findmnt.args']) {
      const fp = path.join(t.tmp, f);
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
    }

    r = t.runHelper(['umount', 'nas', 'daten2', '--lazy']);
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    const lazyArgs = t.readFile('umount.args');
    assert.match(lazyArgs, /-c\n-l\n-t\ncifs\n/);
  });

  it('verweigert umount, wenn der Dateisystemtyp nicht cifs ist', () => {
    const mp = t.mp('nas', 'daten');
    for (const dir of [
      path.join(t.run, 'mnt'),
      path.join(t.run, 'mnt', uid),
      path.join(t.run, 'mnt', uid, 'nas'),
      mp
    ]) {
      fs.mkdirSync(dir, { mode: 0o755 });
    }
    fs.writeFileSync(path.join(t.tmp, 'mounted'), '');
    // findmnt liefert einen anderen Dateisystemtyp
    fs.writeFileSync(path.join(t.tmp, 'findmnt.out'), 'fuse.sshfs\n');

    const r = t.runHelper(['umount', 'nas', 'daten']);
    assert.equal(r.status, 3);
    assert.equal(t.readFile('umount.args'), null);
  });

  it('reicht busy durch', () => {
    const mp = t.mp('nas', 'daten');
    for (const dir of [
      path.join(t.run, 'mnt'),
      path.join(t.run, 'mnt', uid),
      path.join(t.run, 'mnt', uid, 'nas'),
      mp
    ]) {
      fs.mkdirSync(dir, { mode: 0o755 });
    }
    fs.writeFileSync(path.join(t.tmp, 'mounted'), '');
    fs.writeFileSync(path.join(t.tmp, 'umount.exit'), '32');

    const r = t.runHelper(['umount', 'nas', 'daten']);
    assert.equal(r.status, 32);
    assert.match(r.stderr, /target is busy/);
  });

  it('--probe liest drei Zeilen und --version gibt die Version aus', () => {
    // --probe mit drei Zeilen
    let r = t.runHelper(['--probe'], 'a\nb\nc\n');
    assert.equal(r.status, 0);
    assert.match(r.stdout, /probe ok/);

    // --probe mit zwei Zeilen
    r = t.runHelper(['--probe'], 'a\nb\n');
    assert.equal(r.status, 2);

    // --probe mit vierter Zeile ohne Zeilenumbruch
    r = t.runHelper(['--probe'], 'a\nb\nc\nX');
    assert.equal(r.status, 2);

    // --version
    r = t.runHelper(['--version']);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /ssm-cifs 1/);
  });

  it('hängt mit Modus 0700 am Mountpunkt aus (simuliert dir_mode)', () => {
    // mount erzeugt den Baum und setzt den Mountpunkt auf 0700
    const r = t.runHelper(['mount', 'nas', 'daten'], 'patric\nWG\ngeheim\n');
    assert.equal(r.status, 0, `mount stderr: ${r.stderr}`);

    const mp = t.mp('nas', 'daten');
    // Fake-mount hat den Mountpunkt auf 0700 gesetzt und mounted-Marker geschrieben
    assert.equal(fs.statSync(mp).mode & 0o777, 0o700);
    assert.ok(fs.existsSync(path.join(t.tmp, 'mounted')));

    // Alte Dateien loeschen, damit neue geschrieben werden
    for (const f of ['mount.args', 'mount.env', 'timeout.args', 'findmnt.args']) {
      const fp = path.join(t.tmp, f);
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
    }

    // umount muss trotz 0700 am Mountpunkt gelingen
    const u = t.runHelper(['umount', 'nas', 'daten']);
    assert.equal(u.status, 0, `umount stderr: ${u.stderr}`);
    assert.equal(fs.existsSync(mp), false);
  });

  it('verweigert Anführungszeichen in Benutzer und Domain', () => {
    // Doppeltes Anführungszeichen im Benutzer
    let r = t.runHelper(['mount', 'nas', 'daten'], 'a"b\nWG\ngeheim\n');
    assert.equal(r.status, 2, 'Benutzer a"b muss abgelehnt werden');
    assert.equal(t.readFile('mount.args'), null);

    // Einfaches Anführungszeichen im Benutzer
    r = t.runHelper(['mount', 'nas', 'daten'], "a'b\nWG\ngeheim\n");
    assert.equal(r.status, 2, "Benutzer a'b muss abgelehnt werden");
    assert.equal(t.readFile('mount.args'), null);

    // Doppeltes Anführungszeichen in der Domain
    r = t.runHelper(['mount', 'nas', 'daten'], 'patric\nW"G\ngeheim\n');
    assert.equal(r.status, 2, 'Domain W"G muss abgelehnt werden');
    assert.equal(t.readFile('mount.args'), null);

    // Einfaches Anführungszeichen in der Domain
    r = t.runHelper(['mount', 'nas', 'daten'], "patric\nW'G\ngeheim\n");
    assert.equal(r.status, 2, "Domain W'G muss abgelehnt werden");
    assert.equal(t.readFile('mount.args'), null);
  });

  it('verweigert verbotene Zeichen in der Domain', () => {
    // Semikolon, @, %, Komma, Gleichheitszeichen, führendes Leerzeichen, Tab
    const cases = [
      ['patric\na;b\ngeheim\n', 'Semikolon'],
      ['patric\na@b\ngeheim\n', '@'],
      ['patric\na%b\ngeheim\n', '%'],
      ['patric\na,b\ngeheim\n', 'Komma'],
      ['patric\na=b\ngeheim\n', '='],
      ['patric\n b\ngeheim\n', 'führendes Leerzeichen'],
      ['patric\na\tb\ngeheim\n', 'Tab (Steuerzeichen)']
    ];
    for (const [stdin, label] of cases) {
      const r = t.runHelper(['mount', 'nas', 'daten'], stdin);
      assert.equal(r.status, 2, `Domain mit ${label} muss abgelehnt werden`);
      assert.equal(t.readFile('mount.args'), null, `mount.args darf nicht existieren (${label})`);
    }
  });

  it('verweigert Mount, wenn nosuid/nodev/forceuid in den Optionen fehlen', () => {
    // findmnt.opts ohne nosuid → Helfer muss sofort wieder aushängen
    fs.writeFileSync(path.join(t.tmp, 'findmnt.opts'), 'rw,nodev,relatime forceuid,uid=1000');
    const r = t.runHelper(['mount', 'nas', 'daten'], 'patric\nWG\ngeheim\n');
    assert.equal(r.status, 3, `stderr: ${r.stderr}`);
    assert.match(r.stderr, /Mount-Optionen/);

    // umount.args muss -c, -l und -t cifs enthalten
    const umountArgs = t.readFile('umount.args');
    assert.ok(umountArgs !== null, 'umount.args muss existieren');
    assert.match(umountArgs, /-c/);
    assert.match(umountArgs, /-l/);
    assert.match(umountArgs, /-t\ncifs/);

    // Mountpunkt muss entfernt sein
    assert.equal(fs.existsSync(t.mp('nas', 'daten')), false);
  });

  it('erkennt noforceuid und username=nosuid als ungenügend', () => {
    // noforceuid enthält »forceuid« als Teilzeichenkette, und username=nosuid
    // enthält »nosuid«; beides darf die Prüfung nicht bestehen.
    fs.writeFileSync(
      path.join(t.tmp, 'findmnt.opts'),
      'rw,nodev,relatime username=nosuid,domain=WG,noforceuid,uid=1000'
    );
    const r = t.runHelper(['mount', 'nas', 'daten'], 'patric\nWG\ngeheim\n');
    assert.equal(r.status, 3, `stderr: ${r.stderr}`);
    assert.match(r.stderr, /Mount-Optionen/);

    const umountArgs = t.readFile('umount.args');
    assert.ok(umountArgs !== null, 'umount.args muss existieren');
    assert.match(umountArgs, /-c/);
    assert.match(umountArgs, /-l/);
    assert.match(umountArgs, /-t\ncifs/);
    assert.equal(fs.existsSync(t.mp('nas', 'daten')), false);
  });

  it('hängt Freigaben mit Nicht-ASCII-Namen ein und aus', () => {
    // Einhängen mit Umlaut im Freigabenamen
    const r = t.runHelper(['mount', 'nas', 'Müll'], 'patric\nWG\ngeheim\n');
    assert.equal(r.status, 0, `mount stderr: ${r.stderr}`);

    const mp = t.mp('nas', 'Müll');
    assert.match(mp, /Müll/);

    // mount.args muss den Umlaut im UNC-Pfad enthalten
    const mountArgs = t.readFile('mount.args');
    assert.match(mountArgs, /\/\/nas\/Müll/);

    // Alte Dateien loeschen, damit neue geschrieben werden
    for (const f of ['mount.args', 'mount.env', 'timeout.args', 'findmnt.args']) {
      const fp = path.join(t.tmp, f);
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
    }

    // Aushängen muss trotz Nicht-ASCII gelingen (FSTYPE-Vergleich statt TARGET)
    const u = t.runHelper(['umount', 'nas', 'Müll']);
    assert.equal(u.status, 0, `umount stderr: ${u.stderr}`);
    assert.equal(fs.existsSync(mp), false);
  });
});
