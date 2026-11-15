import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const MODES = ['replace', 'add', 'new'];

function invalid(message) {
  const err = new Error(message);
  err.code = 'INVALID';
  return err;
}

function readFolders(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || !Array.isArray(data.folders)) return [];
    if (!data.folders.every((f) => f && typeof f === 'object' && typeof f.path === 'string')) return [];
    return data.folders.map((f) => f.path);
  } catch {
    return [];
  }
}

function writeFolders(file, folders) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  const body = JSON.stringify({ folders: folders.map((p) => ({ path: p })) }, null, 2) + '\n';
  try {
    fs.writeFileSync(tmp, body, { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

export function createWorkspace({ file, launcher }) {
  let opened = false;
  let queue = Promise.resolve();

  async function run(folder, mode) {
    if (!MODES.includes(mode)) throw invalid('Ungültiger Öffnungsmodus.');
    const effective = opened ? mode : 'replace';
    if (effective === 'new') {
      await launcher.openInNewCodeWindow(folder);
    } else {
      const folders = effective === 'add' ? readFolders(file) : [];
      if (!folders.includes(folder)) folders.push(folder);
      writeFolders(file, folders);
      await launcher.openWorkspace(file);
    }
    opened = true;
  }

  return {
    open(folder, mode) {
      const result = queue.then(() => run(folder, mode));
      queue = result.catch(() => {});
      return result;
    },
    hasOpened() {
      return opened;
    }
  };
}
