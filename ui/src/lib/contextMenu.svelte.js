import { isKeyboardTriggered } from './viewModel.js';
import { focusableIn, rememberFocusReturn } from './focusReturn.js';

// Gemeinsamer Zustand des einen Kontextmenüs der App (gerendert von ContextMenu.svelte).
export const contextMenu = $state({ open: false, x: 0, y: 0, items: [], id: 0 });

// Element, das beim Öffnen den Fokus hatte; dorthin geht der Fokus nach Escape/Auswahl zurück.
let trigger = null;
// Fokussierbares Element der Zeile, auf der das Menü geöffnet wurde (auch bei Mausbedienung ohne Fokus).
let origin = null;

// Öffnet das Kontextmenü; unterdrückt in jedem Fall das Browsermenü.
// Bei leerer Liste öffnet sich nichts (ein offenes Menü wird geschlossen).
export function openContextMenu(event, items) {
  event.preventDefault();
  event.stopPropagation();
  if (!Array.isArray(items) || items.length === 0) {
    closeContextMenu();
    return;
  }

  let x = event.clientX;
  let y = event.clientY;
  const el = event.currentTarget;
  if (isKeyboardTriggered(event) && el && typeof el.getBoundingClientRect === 'function') {
    const rect = el.getBoundingClientRect();
    x = rect.left;
    y = rect.bottom;
  }

  // Wird ein offenes Menü ersetzt, bleibt der ursprüngliche Auslöser erhalten.
  const active = document.activeElement;
  if (!(contextMenu.open && active?.closest?.('[data-context-menu]'))) {
    trigger = active instanceof HTMLElement && active !== document.body ? active : null;
  }

  origin = focusableIn(el);

  contextMenu.x = x;
  contextMenu.y = y;
  contextMenu.items = items;
  contextMenu.id++;
  contextMenu.open = true;
}

// `restoreFocus`: nach Escape/Auswahl den Fokus zum Auslöser zurückgeben (nicht nach Klick daneben).
export function closeContextMenu(restoreFocus = false) {
  const el = trigger;
  const from = origin;
  trigger = null;
  origin = null;
  const wasOpen = contextMenu.open;
  contextMenu.open = false;
  contextMenu.items = [];
  if (wasOpen && restoreFocus && el && el.isConnected) el.focus();
  // Öffnet die Auswahl einen Dialog, kehrt dessen Fokus dorthin zurück (siehe focusReturn.js).
  if (wasOpen && restoreFocus) rememberFocusReturn(el?.isConnected ? el : from);
}
