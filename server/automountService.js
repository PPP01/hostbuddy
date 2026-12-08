import fs from 'node:fs';
import path from 'node:path';
import { CONTROL_CHARS_RE } from './paths.js';
import { APP_ID, APP_NAME, unitPrefix } from './appId.js';

const MAIN_UNIT = `${unitPrefix()}.service`;
const FAILED_UNIT = `${unitPrefix()}-failed.service`;
const TIMEOUT_MS = 10000;

// systemd expandiert %-Specifier und $VAR auch in Anführungszeichen; Steuerzeichen würden Zeilen einschleusen.
const quoteExec = (p) => {
  if (CONTROL_CHARS_RE.test(p)) throw new Error('Der Projektpfad enthält Steuerzeichen.');
  return `"${p.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%').replace(/\$/g, () => '$$')}"`;
};

/** Inhalt der beiden Unit-Dateien (Spec §5). */
export function unitTexts(rootDir) {
  const main = `[Unit]
Description=${APP_NAME}: dauerhafte Mounts einhängen
After=graphical-session.target
StartLimitIntervalSec=600
StartLimitBurst=20
OnFailure=${FAILED_UNIT}

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=${quoteExec(`${rootDir}/bin/${APP_ID}`)} --automount
TimeoutStartSec=180
Restart=on-failure
RestartSec=20

[Install]
WantedBy=graphical-session.target
`;
  const failed = `[Unit]
Description=${APP_NAME}: Hinweis bei fehlgeschlagenen dauerhaften Mounts

[Service]
Type=oneshot
ExecStart=/usr/bin/notify-send ${APP_NAME} "Nicht alle Einträge konnten beim Login eingehängt oder scharf geschaltet werden – Details: journalctl --user -u ${unitPrefix()}"
`;
  return { main, failed };
}

function writeIfDifferent(file, text) {
  let current = null;
  try {
    current = fs.readFileSync(file, 'utf8');
  } catch {
    // fehlt noch
  }
  if (current === text) return false;
  fs.writeFileSync(file, text, { encoding: 'utf8', mode: 0o644 });
  fs.chmodSync(file, 0o644);
  return true;
}

/** Hält die systemd-Benutzer-Units für dauerhafte Mounts abgeglichen; wirft nie. */
export function createAutomountService({ unitDir, rootDir, run }) {
  const fail = (reason) => ({ note: `Dienst für dauerhafte Mounts konnte nicht eingerichtet werden: ${reason}` });

  async function systemctl(...args) {
    const r = await run('systemctl', ['--user', ...args], { timeoutMs: TIMEOUT_MS, env: { LC_ALL: 'C' } });
    if (r.timedOut) return 'Zeitüberschreitung bei systemctl';
    if (r.spawnError === 'ENOENT') return 'systemctl nicht gefunden';
    if (r.spawnError) return `systemctl nicht ausführbar (${r.spawnError})`;
    if (r.code !== 0) return (r.stderr ?? '').trim() || `systemctl beendete mit Code ${r.code}`;
    return null;
  }

  async function sync(count) {
    try {
      if (count > 0) {
        const texts = unitTexts(rootDir);
        fs.mkdirSync(unitDir, { recursive: true });
        const a = writeIfDifferent(path.join(unitDir, MAIN_UNIT), texts.main);
        const b = writeIfDifferent(path.join(unitDir, FAILED_UNIT), texts.failed);
        if (a || b) {
          const err = await systemctl('daemon-reload');
          if (err) return fail(err);
        }
        const err = await systemctl('enable', MAIN_UNIT);
        return err ? fail(err) : {};
      }
      if (!fs.existsSync(path.join(unitDir, MAIN_UNIT))) return {};
      const err = await systemctl('disable', MAIN_UNIT);
      return err ? fail(err) : {};
    } catch (e) {
      return fail(e?.message ?? String(e));
    }
  }

  return { sync };
}
