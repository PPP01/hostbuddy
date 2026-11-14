import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const GROUP_HINT_RE = /^#\s*[─-]{2,}\s*(.+?)\s*[─-]{2,}\s*$/;
const MAX_INCLUDE_DEPTH = 16;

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
    let lastGroupHint = null;

    const lines = content.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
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

      const key = kv[1].toLowerCase();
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
        const aliases = splitTokens(val);
        for (const alias of aliases) {
          if (/[*?!]/.test(alias) || alias.startsWith('-')) continue;
          const lower = alias.toLowerCase();
          if (seenAliases.has(lower)) continue;
          seenAliases.add(lower);
          const entry = { alias, sourceFile: filePath };
          hosts.push(entry);
          currentHosts.push(entry);
          if (lastGroupHint) {
            groupHints[alias] = lastGroupHint;
          }
        }
      } else if (key === 'match') {
        currentHosts = [];
      } else if (currentHosts.length > 0) {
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
