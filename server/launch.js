import { spawn as defaultSpawn } from 'node:child_process';
import { shellQuote } from './shell.js';
import { ALIAS_RE } from './sshconfig.js';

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
        args.push('-t', '--', alias, `cd -- ${shellQuote(remotePath)} && exec $SHELL -l`);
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
