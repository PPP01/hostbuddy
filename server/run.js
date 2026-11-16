import { execFile } from 'node:child_process';

const DEFAULT_TIMEOUT_MS = 5000;
const MAX_BUFFER = 1024 * 1024;

/**
 * Führt einen externen Befehl ohne Shell aus und wirft nie.
 */
export function run(cmd, args, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env = opts.env ? { ...process.env, ...opts.env } : process.env;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);

  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      {
        signal: timeoutSignal,
        maxBuffer: MAX_BUFFER,
        env
      },
      (err, stdout, stderr) => {
        const out = stdout ?? '';
        const errOut = stderr ?? '';
        if (!err) {
          resolve({ code: 0, signal: null, stdout: out, stderr: errOut, timedOut: false });
          return;
        }
        const timedOut = Boolean(timeoutSignal.aborted);
        if (typeof err.code === 'string') {
          resolve({
            code: null,
            signal: err.signal ?? null,
            stdout: out,
            stderr: errOut,
            timedOut,
            spawnError: err.code
          });
          return;
        }
        resolve({
          code: typeof err.code === 'number' ? err.code : null,
          signal: err.signal ?? null,
          stdout: out,
          stderr: errOut,
          timedOut
        });
      }
    );

    if (opts.input !== undefined) {
      // EPIPE ignorieren, falls der Prozess stdin nicht (vollständig) liest.
      child.stdin.on('error', () => {});
      child.stdin.end(opts.input);
    }
  });
}
