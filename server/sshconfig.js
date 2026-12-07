import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run as defaultRun } from './run.js';

export const ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const FORBIDDEN_VALUE_RE = /[\s\x00-\x1f\x7f#"=]/;
const GROUP_HINT_RE = /^#\s*[─-]{2,}\s*(.+?)\s*[─-]{2,}\s*$/;
const MAX_INCLUDE_DEPTH = 16;

/** Findet einen Host anhand seines Alias (ohne Beachtung der Schreibweise). */
export function findHost(hosts, alias) {
  if (typeof alias !== 'string' || !alias) return undefined;
  const lower = alias.toLowerCase();
  return hosts.find((h) => h.alias.toLowerCase() === lower);
}

/** Zerlegt einen Wert wie ssh in Wörter; "…" und '…' fassen zusammen. */
export function splitTokens(str) {
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    tokens.push(m[1] ?? m[2] ?? m[3]);
  }
  return tokens;
}

/** Alias-Muster einer Host-Zeile; ab dem ersten Token, das mit # beginnt, folgt ein Kommentar. */
export function hostAliasTokens(value) {
  const tokens = splitTokens(value);
  const comment = tokens.findIndex((t) => t.startsWith('#'));
  return comment === -1 ? tokens : tokens.slice(0, comment);
}

/** Löst ein Include-Muster wie ssh auf: »~« über home, relative Pfade unter ~/.ssh. */
export function expandPattern(pattern, home) {
  let p = pattern;
  if (p === '~') {
    p = home;
  } else if (p.startsWith('~/')) {
    p = path.join(home, p.slice(2));
  }
  if (!path.isAbsolute(p)) {
    p = path.join(home, '.ssh', p);
  }
  return p;
}

function globBaseDir(pattern) {
  const idx = pattern.search(/[*?\[]/);
  if (idx === -1) return path.dirname(pattern);
  const prefix = pattern.slice(0, idx);
  const lastSlash = prefix.lastIndexOf(path.sep);
  return lastSlash <= 0 ? path.sep : prefix.slice(0, lastSlash);
}

/**
 * Liest Hosts und Gruppenhinweise aus einer SSH-Konfigurationsdatei samt Include-Dateien.
 */
export function parseSshConfig(configPath, opts = {}) {
  const home = opts.home ?? os.homedir();
  const hosts = [];
  const groupHints = {};
  const managedResolved = opts.managedPath ? path.resolve(opts.managedPath) : null;
  const seenAliases = new Set();
  let complete = true;

  function readFile(filePath, depth) {
    if (depth > MAX_INCLUDE_DEPTH) {
      complete = false;
      return;
    }

    let content;
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return;
      }
      complete = false;
      return;
    }

    let currentHosts = [];
    let currentBlock = null;
    let currentOptions = null;
    let lastGroupHint = null;

    const lines = content.split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index].trim();
      if (!line) continue;

      if (line.startsWith('#')) {
        const gm = GROUP_HINT_RE.exec(line);
        if (gm) {
          lastGroupHint = gm[1].trim();
        }
        continue;
      }

      const kv = /^([^\s=]+)\s*(?:=\s*|\s+)(.*)$/.exec(line);
      if (!kv) continue;

      const rawKey = kv[1];
      const key = rawKey.toLowerCase();
      const val = kv[2].trim();

      if (key === 'include') {
        const patterns = splitTokens(val);
        for (const pat of patterns) {
          if (depth + 1 > MAX_INCLUDE_DEPTH) {
            complete = false;
            continue;
          }
          const expanded = expandPattern(pat, home);
          if (/[*?\[]/.test(expanded)) {
            const baseDir = globBaseDir(expanded);
            try {
              fs.readdirSync(baseDir);
            } catch (err) {
              if (!err || err.code !== 'ENOENT') {
                complete = false;
              }
              continue;
            }
            let matches = [];
            try {
              matches = fs.globSync(expanded).sort();
            } catch {
              complete = false;
              continue;
            }
            for (const match of matches) {
              readFile(match, depth + 1);
            }
          } else {
            readFile(expanded, depth + 1);
          }
        }
      } else if (key === 'host') {
        currentHosts = [];
        currentBlock = null;
        currentOptions = null;
        const aliases = hostAliasTokens(val);
        const sharedBlock = aliases.length > 1;
        const managed = managedResolved !== null && path.resolve(filePath) === managedResolved;
        for (const alias of aliases) {
          if (/[*?!]/.test(alias) || alias.startsWith('-')) continue;
          const lower = alias.toLowerCase();
          if (seenAliases.has(lower)) continue;
          seenAliases.add(lower);
          if (!currentBlock) {
            currentBlock = { file: filePath, start: index, end: index + 1 };
            currentOptions = [];
          }
          const entry = {
            alias,
            sourceFile: filePath,
            options: currentOptions,
            block: currentBlock,
            sharedBlock,
            managed
          };
          hosts.push(entry);
          currentHosts.push(entry);
          if (lastGroupHint) {
            groupHints[alias] = lastGroupHint;
          }
        }
      } else if (key === 'match') {
        currentHosts = [];
        currentBlock = null;
        currentOptions = null;
      } else if (currentHosts.length > 0) {
        currentOptions.push({ key: rawKey, value: val });
        currentBlock.end = index + 1;
        if (key === 'hostname') {
          for (const h of currentHosts) {
            if (h.hostName === undefined) h.hostName = val;
          }
        } else if (key === 'user') {
          for (const h of currentHosts) {
            if (h.user === undefined) h.user = val;
          }
        } else if (key === 'port') {
          const p = Number(val);
          if (Number.isInteger(p) && p > 0) {
            for (const h of currentHosts) {
              if (h.port === undefined) h.port = p;
            }
          }
        } else if (key === 'identityfile') {
          for (const h of currentHosts) {
            if (h.identityFile === undefined) h.identityFile = val;
          }
        }
      }
    }
  }

  readFile(configPath, 0);
  return { hosts, groupHints, complete };
}

/**
 * Liefert alphabetisch sortierte Schlüssel-Dateinamen in sshDir, zu denen eine .pub-Datei existiert.
 */
export function listKeys(sshDir) {
  let entries;
  try {
    entries = fs.readdirSync(sshDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = new Set(
    entries.filter((e) => e.isFile() || e.isSymbolicLink()).map((e) => e.name)
  );
  return [...files]
    .filter((name) => !name.endsWith('.pub') && files.has(`${name}.pub`))
    .sort();
}

export function isValidToken(val) {
  return typeof val === 'string' && val.length > 0 && !FORBIDDEN_VALUE_RE.test(val) && !val.startsWith('-');
}

function makeConfigError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function parseSshG(stdout) {
  const result = { identityfile: [] };
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const idx = line.search(/\s/);
    if (idx === -1) continue;
    const key = line.slice(0, idx).toLowerCase();
    const val = line.slice(idx).trim();
    if (key === 'identityfile') {
      result.identityfile.push(val);
    } else if (result[key] === undefined) {
      result[key] = val;
    }
  }
  return result;
}

/**
 * Kopiert configPath nach <name>.bak-YYYYMMDD-HHMMSS (bei gleicher Zeit mit Suffix -1, -2 …)
 * und behält höchstens 5 Sicherungen.
 */
export function createBackup(configPath, now) {
  const dir = path.dirname(configPath);
  const base = path.basename(configPath);
  const d = now();
  const pad = (n) => String(n).padStart(2, '0');
  // Gleiches Format wie die von Hand angelegten Sicherungen: config.bak-YYYYMMDD-HHMMSS (Ortszeit)
  const stamp =
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  let candidate = path.join(dir, `${base}.bak-${stamp}`);
  let suffix = 0;
  while (true) {
    try {
      fs.copyFileSync(configPath, candidate, fs.constants.COPYFILE_EXCL);
      break;
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        suffix += 1;
        candidate = path.join(dir, `${base}.bak-${stamp}-${suffix}`);
        continue;
      }
      throw err;
    }
  }

  const prefix = `${base}.bak-`;
  const backups = fs.readdirSync(dir)
    .filter((name) => name.startsWith(prefix))
    .sort();
  while (backups.length > 5) {
    const oldest = backups.shift();
    try {
      fs.unlinkSync(path.join(dir, oldest));
    } catch {
      // Ignorieren, falls bereits entfernt
    }
  }
  return candidate;
}


/**
 * Schreibt content in eine neue Temp-Datei neben targetPath (O_EXCL, Modus mode trotz umask)
 * und liefert ihren Pfad. Das spätere rename auf targetPath ist damit atomar.
 */
export function writeTemp(targetPath, content, mode) {
  const tempPath = path.join(
    path.dirname(targetPath),
    `.${path.basename(targetPath)}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
  );
  const fd = fs.openSync(tempPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, mode);
  try {
    // Die umask des Prozesses darf den Modus der bestehenden Datei nicht verändern.
    fs.fchmodSync(fd, mode);
    fs.writeFileSync(fd, content, 'utf8');
  } catch (err) {
    fs.closeSync(fd);
    fs.rmSync(tempPath, { force: true });
    throw err;
  }
  fs.closeSync(fd);
  return tempPath;
}

/**
 * Prüft mit `ssh -G -F <tempPath> <alias>`, ob ssh die Datei annimmt (sonst CONFIG_INVALID) und
 * für den Alias die erwarteten Werte ermittelt (sonst CONFIG_OVERRIDDEN). Erwartet wird jeweils
 * der erste Wert aus options, sonst der Standard von ssh. Werte mit %-Platzhaltern setzt ssh
 * selbst ein; sie lassen sich nicht wörtlich vergleichen und werden übersprungen.
 */
export async function verifyHost(tempPath, alias, options, { run = defaultRun, home } = {}) {
  const first = (key) => options.find((o) => o.key.toLowerCase() === key)?.value;
  const res = await run('ssh', ['-G', '-F', tempPath, alias], { env: { HOME: home } });
  if (res.code !== 0 || res.timedOut || res.spawnError) {
    throw makeConfigError('CONFIG_INVALID', res.stderr || res.spawnError || 'ssh -G fehlgeschlagen.');
  }

  const eff = parseSshG(res.stdout);
  const literal = (value) => !value.includes('%');
  const hostName = first('hostname') ?? alias;
  const user = first('user') ?? os.userInfo().username;
  const port = first('port');
  const identityFile = first('identityfile');

  const mismatch =
    (literal(hostName) && (eff.hostname ?? '').toLowerCase() !== hostName.toLowerCase()) ||
    (literal(user) && eff.user !== user) ||
    eff.port !== String(port === undefined ? 22 : Number(port)) ||
    (identityFile !== undefined && literal(identityFile) &&
      path.basename(eff.identityfile[0] ?? '') !== path.basename(identityFile));
  if (mismatch) {
    throw makeConfigError('CONFIG_OVERRIDDEN', 'ssh ermittelt für den Host andere Werte als eingegeben.');
  }
}
