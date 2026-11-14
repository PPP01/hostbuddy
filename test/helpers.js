import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function makeTempHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ssh-mounter-test-'));
  return {
    home,
    cleanup() {
      fs.rmSync(home, { recursive: true, force: true });
    }
  };
}
