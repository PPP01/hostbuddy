<script module>
  // Offene Dialoge, der oberste zuletzt: Escape und Fokusfalle gehören nur ihm.
  const stack = [];
</script>

<script>
  import { untrack } from 'svelte';
  import Button from './Button.svelte';
  import { restoreFocus, takeFocusReturn } from '../focusReturn.js';

  // Gemeinsamer Rahmen der Dialoge (Spec »Dialoge«). Kopf mit Titel und Schließen-Symbol, scrollender Inhalt,
  // Fuß mit den Knöpfen (Hauptknopf rechts). Hintergrundklick schließt nicht. Mit `onsubmit` bilden Inhalt und
  // Fuß ein Formular, damit ein Submit-Knopf im Fuß funktioniert. `busy` sperrt Escape und das Schließen-Symbol,
  // solange eine Aktion läuft. `initialFocus`: CSS-Selektor des ersten
  // Fokus; ohne Angabe das erste Feld, sonst der erste Knopf im Inhalt oder Fuß. `novalidate`: keine Prüfung durch
  // den Browser (Sprechblasen), wenn der Dialog Fehler selbst unter den Feldern zeigt.
  let { open = false, title, onClose, onsubmit, initialFocus, width = 440, busy = false, novalidate = false, footer, children } = $props();

  const titleId = `dialog-title-${Math.random().toString(36).slice(2, 9)}`;
  const token = {};
  let dialogEl = $state();

  const FIELDS = 'input:not([type=hidden]):not(:disabled), select:not(:disabled), textarea:not(:disabled)';
  const TABBABLE = `a[href], button:not(:disabled), ${FIELDS}, [tabindex]:not([tabindex='-1'])`;

  // Beim Öffnen merken, was den Fokus hatte; beim Schließen dorthin zurück (sonst Ersatz, siehe focusReturn.js).
  $effect(() => {
    if (!open) return;
    stack.push(token);
    const previous = untrack(() => document.activeElement);
    // Aus dem Kontextmenü geöffnet: dessen Auslöser als Ersatz, falls `previous` `body` war oder verschwindet.
    const fromMenu = takeFocusReturn();
    return () => {
      stack.splice(stack.indexOf(token), 1);
      restoreFocus(previous instanceof HTMLElement ? previous : null, fromMenu);
    };
  });

  // Erster Fokus, sobald der Rahmen im DOM steht (nur einmal je Öffnen).
  $effect(() => {
    if (!open || !dialogEl) return;
    untrack(() => {
      const target =
        (initialFocus && dialogEl.querySelector(initialFocus)) ||
        dialogEl.querySelector(`.body :is(${FIELDS})`) ||
        dialogEl.querySelector('.body button:not(:disabled), .foot button:not(:disabled)') ||
        dialogEl;
      target.focus();
    });
  });

  // Capture-Phase am Fenster: Escape gehört allein dem obersten Dialog.
  function onWindowKeydown(e) {
    // Escape während einer IME-/Tot-Tasten-Komposition gehört der Komposition.
    if (e.isComposing || !open || e.key !== 'Escape' || stack[stack.length - 1] !== token) return;
    e.stopPropagation();
    e.preventDefault();
    if (!busy) onClose();
  }

  // Fokusfalle: Tab und Umschalt+Tab kreisen innerhalb des Dialogs.
  function onDialogKeydown(e) {
    if (e.key !== 'Tab') return;
    const items = [...dialogEl.querySelectorAll(TABBABLE)];
    if (items.length === 0) return e.preventDefault();
    const first = items[0];
    const last = items[items.length - 1];
    const current = document.activeElement;
    if (!items.includes(current)) {
      e.preventDefault();
      first.focus();
    } else if (e.shiftKey && current === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && current === last) {
      e.preventDefault();
      first.focus();
    }
  }
</script>

<svelte:window onkeydowncapture={onWindowKeydown} />

{#if open}
  <div class="backdrop" role="presentation">
    <div
      class="dlg"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabindex="-1"
      style:width="{width}px"
      bind:this={dialogEl}
      onkeydown={onDialogKeydown}
    >
      <svelte:element this={onsubmit ? 'form' : 'div'} class="frame" {onsubmit} novalidate={onsubmit && novalidate ? true : undefined}>
        <div class="head">
          <h2 id={titleId}>{title}</h2>
          <Button variant="ghost" icon="close" iconOnly label="Schließen" disabled={busy} onclick={onClose} />
        </div>
        <div class="body">{@render children?.()}</div>
        {#if footer}
          <div class="foot">{@render footer()}</div>
        {/if}
      </svelte:element>
    </div>
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: var(--backdrop);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1rem;
    z-index: 30;
  }

  .dlg {
    max-width: 100%;
    max-height: calc(100vh - 2rem);
    display: flex;
    flex-direction: column;
    background: var(--flaeche);
    color: var(--text);
    border: 1px solid var(--linie);
    border-radius: 16px;
    box-shadow: 0 24px 60px var(--shadow);
    outline: none;
  }

  .frame {
    display: flex;
    flex-direction: column;
    min-height: 0;
    margin: 0;
  }

  .head {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 18px 22px;
    border-bottom: 1px solid var(--linie);
  }

  h2 {
    flex: 1;
    min-width: 0;
    margin: 0;
    font-size: 18px;
    overflow-wrap: anywhere;
  }

  .body {
    padding: 16px 22px;
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
    overflow-y: auto;
    min-height: 0;
  }

  .foot {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 10px;
    padding: 14px 22px;
    border-top: 1px solid var(--linie);
  }
</style>
