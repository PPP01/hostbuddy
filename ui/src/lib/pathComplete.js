// Tab-Ergänzung wie in der Konsole für das Ziel-Feld (Pfade relativ zum Home, ohne »~/«).
import { homeRelative } from './viewModel.js';

/** Elternordner (relativ zum Home) und angefangener Name der Eingabe; ein »/« am Ende heißt: Name noch leer. */
export function completionQuery(value, home) {
  const raw = String(value ?? '').trim();
  let rel = homeRelative(raw, home);
  if (rel !== '' && raw.endsWith('/')) rel += '/';
  const cut = rel.lastIndexOf('/');
  return { parent: cut < 0 ? '' : rel.slice(0, cut), partial: rel.slice(cut + 1) };
}

/** Treffer für den angefangenen Namen (versteckte nur ab ».«) und ihr längster gemeinsamer Anfang. */
export function completeName(partial, names) {
  const candidates = names.filter((n) => n.startsWith(partial) && (partial.startsWith('.') || !n.startsWith('.')));
  if (candidates.length === 0) return { candidates, common: partial };
  let common = candidates[0];
  for (const n of candidates) {
    let i = 0;
    while (i < common.length && common[i] === n[i]) i++;
    common = common.slice(0, i);
  }
  return { candidates, common };
}

export const joinRel = (parent, name) => (parent === '' ? name : `${parent}/${name}`);

/** Ordner für den Auswahlbaum unter `parent`: ohne versteckte, außer sie liegen auf dem eingetragenen Pfad `current`. */
export function visibleDirs(dirs, parent = '', current = '') {
  return dirs.filter((d) => {
    if (!d.name.startsWith('.')) return true;
    const rel = joinRel(parent, d.name);
    return current === rel || current.startsWith(`${rel}/`);
  });
}

/** Ordner vom Home ('') bis einschließlich `rel`, in dieser Reihenfolge aufzuklappen. */
export function ancestorsOf(rel) {
  const out = [''];
  for (const part of rel.split('/').filter(Boolean)) out.push(joinRel(out[out.length - 1], part));
  return out;
}
