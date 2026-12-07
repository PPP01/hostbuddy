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

function splitTokens(str) {
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    tokens.push(m[1] ?? m[2] ?? m[3]);
  }
  return tokens;
}

function expandPattern(pattern, home) {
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
        const aliases = splitTokens(val);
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

/**
 * Prüft die Eingabedaten für einen neuen Host-Eintrag.
 */
export function validateNewHost(input, existingAliases = []) {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'Ungültige Eingabe.' };
  }
  const { alias, hostName, user, port, identityFile } = input;
  if (typeof alias !== 'string' || !ALIAS_RE.test(alias)) {
    return { ok: false, error: 'Ungültiger Alias.' };
  }
  const lowerAlias = alias.toLowerCase();
  if (existingAliases.some((a) => a.toLowerCase() === lowerAlias)) {
    return { ok: false, error: 'Alias existiert bereits.' };
  }
  if (!isValidToken(hostName)) {
    return { ok: false, error: 'Ungültiger HostName.' };
  }
  const value = { alias, hostName };

  if (user !== undefined && user !== '') {
    if (!isValidToken(user)) {
      return { ok: false, error: 'Ungültiger Benutzername.' };
    }
    value.user = user;
  }

  if (port !== undefined && port !== '') {
    const num = typeof port === 'number' ? port : Number(port);
    if (!Number.isInteger(num) || num < 1 || num > 65535) {
      return { ok: false, error: 'Ungültiger Port.' };
    }
    value.port = num;
  }

  if (identityFile !== undefined && identityFile !== '') {
    if (!isValidToken(identityFile) || identityFile.includes('/') || identityFile.includes('..')) {
      return { ok: false, error: 'Ungültiger Schlüsselname.' };
    }
    value.identityFile = identityFile;
  }

  return { ok: true, value };
}

function formatHostBlock(host) {
  const lines = [`Host ${host.alias}`, `    HostName ${host.hostName}`];
  if (host.user !== undefined) lines.push(`    User ${host.user}`);
  if (host.port !== undefined) lines.push(`    Port ${host.port}`);
  if (host.identityFile !== undefined) {
    lines.push(`    IdentityFile ~/.ssh/${host.identityFile}`);
    lines.push('    IdentitiesOnly yes');
  }
  return lines.join('\n') + '\n';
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

function createBackup(configPath, now) {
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

let appendQueue = Promise.resolve();

/**
 * Hängt einen neuen Host-Block sicher und serialisiert an configPath an.
 */
export function appendHost(configPath, host, opts = {}) {
  const runFn = opts.run ?? defaultRun;
  const now = opts.now ?? (() => new Date());
  const home = opts.home ?? path.dirname(path.dirname(configPath));

  const job = appendQueue.then(async () => {
    const configDir = path.dirname(configPath);
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });

    const existed = fs.existsSync(configPath);
    const targetPath = existed ? fs.realpathSync(configPath) : configPath;
    const mode = existed ? (fs.statSync(targetPath).mode & 0o777) : 0o600;
    const oldContent = existed ? fs.readFileSync(targetPath, 'utf8') : '';

    const parsed = parseSshConfig(configPath, { home });
    const lowerAlias = host.alias.toLowerCase();
    if (parsed.hosts.some((h) => h.alias.toLowerCase() === lowerAlias)) {
      throw makeConfigError('CONFIG_DUPLICATE', `Alias "${host.alias}" existiert bereits.`);
    }

    const block = formatHostBlock(host);
    let separator = '';
    if (oldContent.length > 0 && !oldContent.endsWith('\n')) {
      separator = '\n\n';
    } else if (oldContent.length > 0 && !oldContent.endsWith('\n\n')) {
      separator = '\n';
    }
    const candidate = oldContent + separator + block;

    const targetDir = path.dirname(targetPath);
    const tempPath = path.join(targetDir, `.${path.basename(targetPath)}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
    const fd = fs.openSync(tempPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, mode);
    try {
      // Die umask des Prozesses darf den Modus der bestehenden Datei nicht verändern.
      fs.fchmodSync(fd, mode);
      fs.writeFileSync(fd, candidate, 'utf8');
    } finally {
      fs.closeSync(fd);
    }

    const removeTemp = () => {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Ignorieren
      }
    };

    try {
      const res = await runFn('ssh', ['-G', '-F', tempPath, host.alias], { env: { HOME: home } });
      if (res.code !== 0 || res.timedOut || res.spawnError) {
        throw makeConfigError('CONFIG_INVALID', res.stderr || res.spawnError || 'ssh -G fehlgeschlagen.');
      }

      const eff = parseSshG(res.stdout);
      const expectedUser = host.user ?? os.userInfo().username;
      const expectedPort = String(host.port ?? 22);
      const hostMatches = (eff.hostname ?? '').toLowerCase() === host.hostName.toLowerCase();
      const userMatches = eff.user === expectedUser;
      const portMatches = eff.port === expectedPort;

      let keyMatches = true;
      if (host.identityFile !== undefined) {
        const firstKey = eff.identityfile[0] ?? '';
        keyMatches = eff.identitiesonly === 'yes' && path.basename(firstKey) === host.identityFile;
      }

      if (!hostMatches || !userMatches || !portMatches || !keyMatches) {
        throw makeConfigError('CONFIG_OVERRIDDEN', 'Vorstehende SSH-Regeln überschreiben den neuen Host.');
      }

      const stillExists = fs.existsSync(targetPath);
      const currentContent = stillExists ? fs.readFileSync(targetPath, 'utf8') : '';
      if (stillExists !== existed || currentContent !== oldContent) {
        throw makeConfigError('CONFIG_CHANGED', 'Die SSH-Konfiguration wurde zwischenzeitlich geändert.');
      }

      const backupPath = existed ? createBackup(configPath, now) : null;
      fs.renameSync(tempPath, targetPath);
      return { backupPath };
    } catch (err) {
      removeTemp();
      throw err;
    }
  });

  appendQueue = job.catch(() => {});
  return job;
}
