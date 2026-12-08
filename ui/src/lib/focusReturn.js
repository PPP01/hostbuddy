// Rückkehr des Fokus nach einem Dialog (#16). Ein Dialog merkt sich beim Öffnen das fokussierte Element. War das
// `body` (Kontextmenü per Maus: die Zeile selbst nimmt keinen Fokus) oder ist es beim Schließen nicht mehr im DOM,
// fällt der Fokus auf das Element zurück, auf dem das Kontextmenü geöffnet wurde, dann auf die Überschrift der
// Detailansicht und zuletzt auf `main`.

// Gemerktes Element des Kontextmenüs; verfällt bei der nächsten Eingabe (Zeiger oder Taste), damit ein später und
// unabhängig geöffneter Dialog es nicht erbt.
let remembered = null;

export function rememberFocusReturn(el) {
  remembered = el ?? null;
}

// Gibt das gemerkte Element heraus und vergisst es.
export function takeFocusReturn() {
  const el = remembered;
  remembered = null;
  return el;
}

if (typeof window !== 'undefined') {
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, () => (remembered = null), true);
}

// Taugt ein Element als Ziel? Nicht `body`, noch im DOM und nicht im (gerade schließenden) Kontextmenü.
function usable(el, body) {
  return Boolean(el) && el !== body && el.isConnected === true && !el.closest?.('[data-context-menu]');
}

// Erstes brauchbares Element der Kandidaten in Reihenfolge, sonst null.
export function pickFocusReturn(candidates, body) {
  return candidates.find((el) => usable(el, body)) ?? null;
}

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]';

// Erstes fokussierbares Element in `root` (oder `root` selbst); Zeilen sind oft nur Behälter ihres Auswahlknopfs.
export function focusableIn(root) {
  if (!root || typeof root.matches !== 'function') return null;
  if (root.matches(FOCUSABLE)) return root;
  return root.querySelector?.('button:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])') ?? null;
}

// Fokus nach dem Schließen eines Dialogs setzen: `previous` (Fokus beim Öffnen), `fromMenu` (aus dem Kontextmenü),
// dann Überschrift der Detailansicht und `main`. Ein Element ohne eigenen Fokus bekommt tabindex="-1".
export function restoreFocus(previous, fromMenu) {
  const el = pickFocusReturn([previous, fromMenu, document.querySelector('main h1'), document.querySelector('main')], document.body);
  if (!el) return;
  if (!el.matches(FOCUSABLE)) el.setAttribute('tabindex', '-1');
  el.focus();
}
