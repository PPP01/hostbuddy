// Gibt die Fensterkennung des App-Fensters aus (für StartupWMClass in bin/install-desktop); bei unbekanntem
// Browser nichts. Aufruf über `bin/hostbuddy --window-class`.

import fs from 'node:fs';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { startFilePath } from './appId.js';
import { commandExists, pickBrowser, windowClass } from './browser.js';

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  const home = process.env.HOME || os.homedir();
  const cls = windowClass(pickBrowser(process.env, (cmd) => commandExists(cmd, process.env)), startFilePath(home));
  if (cls) process.stdout.write(`${cls}\n`);
}
