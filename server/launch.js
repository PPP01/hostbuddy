import { spawn as defaultSpawn } from 'node:child_process';
import { shellQuote } from './shell.js';
import { ALIAS_RE } from './sshconfig.js';

// Startet die Login-Shell nach dem cd. $SHELL kann bei Hostern mit chroot auf eine Datei zeigen,
// die in der Sitzung fehlt; ein gescheitertes exec beendete dann ssh und schloss das Fenster sofort.
// Die Prüfung läuft in einer festen sh, weil die Login-Shell des Nutzers auch fish oder csh sein kann.
const LOGIN_SHELL =
  `exec sh -c 'if [ -f "$SHELL" ] && [ -x "$SHELL" ]; then exec "$SHELL" -l; fi; ` +
  `command -v bash >/dev/null && exec bash -l; exec sh -l'`;

/**
 * Erstellt Starter für VS Code, Dateimanager, Remote-SSH und Terminal.
 */
export function createLauncher(deps = {}) {
  const spawnFn = deps.spawn ?? defaultSpawn;
  const timeoutMs = deps.timeoutMs ?? 5000;

  function launch(cmd, args) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const child = spawnFn(cmd, args, { detached: true, stdio: 'ignore' });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('Start hat zu lange gedauert'));
      }, timeoutMs);

      child.once('spawn', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.unref();
        resolve();
      });

      child.once('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`${cmd} konnte nicht gestartet werden: ${err.message}`));
      });
    });
  }

  function validAlias(alias) {
    return typeof alias === 'string' && ALIAS_RE.test(alias);
  }

  return {
    openWorkspace(file) {
      return launch('code', [file]);
    },
    openInNewCodeWindow(folder) {
      return launch('code', ['-n', folder]);
    },
    openTerminal(alias, remotePath) {
      if (!validAlias(alias)) return Promise.reject(new Error('Ungültiger Alias.'));
      if (remotePath?.includes('\\')) return Promise.reject(new Error('Ungültiger Pfad.'));
      const args = ['start', '--', 'ssh'];
      if (remotePath) {
        // Der Pfad wird für die entfernte Shell maskiert, $SHELL erst dort aufgelöst.
        args.push('-t', '--', alias, `cd -- ${shellQuote(remotePath)} && ${LOGIN_SHELL}`);
      } else {
        args.push('--', alias);
      }
      return launch('wezterm', args);
    },
    openInFileManager(p) {
      return launch('xdg-open', [p]);
    },
    openRemoteSsh(alias, remotePath) {
      if (!validAlias(alias)) return Promise.reject(new Error('Ungültiger Alias.'));
      const args = ['-n', '--remote', `ssh-remote+${alias}`];
      if (remotePath) {
        args.push(remotePath);
      }
      return launch('code', args);
    }
  };
}
