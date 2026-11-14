import { spawn as defaultSpawn } from 'node:child_process';

/**
 * Erstellt Starter für VS Code, Dateimanager und Remote-SSH.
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

  return {
    openInCode(p) {
      return launch('code', [p]);
    },
    openInFileManager(p) {
      return launch('xdg-open', [p]);
    },
    openRemoteSsh(alias, remotePath) {
      const args = ['--remote', `ssh-remote+${alias}`];
      if (remotePath) {
        args.push(remotePath);
      }
      return launch('code', args);
    }
  };
}
