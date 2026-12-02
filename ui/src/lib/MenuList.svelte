<script>
  import { onMount } from 'svelte';
  import Icon from './parts/Icon.svelte';

  // Gemeinsame Liste für ☰-Menü und Kontextmenü. Tastatur: Pfeil hoch/runter (kreisend),
  // Home/End (Trenner und Überschriften sind keine Knöpfe und werden übersprungen), Escape und Tab schließen (onClose, der Aufrufer gibt den Fokus zurück).
  let { items = [], onPick, onClose } = $props();

  let list = $state();

  function focusables() {
    return list ? [...list.querySelectorAll('button:not(:disabled)')] : [];
  }

  onMount(() => {
    focusables()[0]?.focus({ preventScroll: true });
  });

  function onKeydown(e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose?.();
      return;
    }
    if (e.key === 'Tab') {
      // Tab schließt das Menü; der Fokus kehrt zum Auslöser zurück (kein Wandern in das Menü).
      e.preventDefault();
      onClose?.();
      return;
    }
    const buttons = focusables();
    if (buttons.length === 0) return;
    const i = buttons.indexOf(document.activeElement);
    let next;
    if (e.key === 'ArrowDown') next = i < 0 ? 0 : (i + 1) % buttons.length;
    else if (e.key === 'ArrowUp') next = i <= 0 ? buttons.length - 1 : i - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = buttons.length - 1;
    else return;
    e.preventDefault();
    buttons[next].focus({ preventScroll: false });
  }
</script>

<ul class="menu" role="menu" tabindex="-1" bind:this={list} onkeydown={onKeydown}>
  {#each items as item}
    {#if item.type === 'row'}
      <li role="group" aria-label={item.label} class="row">
        {#each item.buttons as b}
          <button
            type="button"
            class:active={b.active}
            aria-pressed={b.active}
            title={b.title}
            aria-label={b.title}
            disabled={b.disabled}
            onclick={b.onSelect}
          >
            {b.label}
          </button>
        {/each}
      </li>
    {:else if item.type === 'separator'}
      <li role="separator" class="separator"></li>
    {:else if item.type === 'label'}
      <li role="presentation" class="heading">{item.label}</li>
    {:else}
      <li role="none">
        <button
          type="button"
          class:radio={item.radio}
          class:on={item.radio && item.checked}
          role={item.radio ? 'menuitemradio' : item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
          aria-checked={item.radio || item.checked !== undefined ? !!item.checked : undefined}
          disabled={item.disabled}
          onclick={() => !item.disabled && onPick?.(item)}
        >
          {#if item.radio}
            <!-- Auswahl (Radio): Symbol oder Platzhalter gleicher Breite, damit die Texte fluchten; Stufe mit Zusatzzeile -->
            <span class="radio-icon" aria-hidden="true">{#if item.icon}<Icon name={item.icon} size={16} filled={item.checked} />{/if}</span>
            <span class="radio-text">{item.label}{#if item.hint}<span class="hint">{item.hint}</span>{/if}</span>
          {:else}
            <span class="check" aria-hidden="true">{item.checked ? '✓' : ''}</span>{#if item.icon}<Icon name={item.icon} size={15} />{/if}<span>{item.label}</span>
          {/if}
        </button>
      </li>
    {/if}
  {/each}
</ul>

<style>
  .menu {
    min-width: 11rem;
    max-height: inherit;
    overflow-y: auto;
    box-sizing: border-box;
    margin: 0;
    padding: 0.25rem;
    list-style: none;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 6px;
    box-shadow: 0 6px 18px var(--shadow);
  }

  .menu:focus {
    outline: none;
  }

  .menu button {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    width: 100%;
    padding: 0.4rem 0.6rem;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--fg);
    text-align: left;
    cursor: pointer;
  }

  .separator {
    height: 1px;
    margin: 0.25rem 0.1rem;
    background: var(--line);
  }

  .heading {
    padding: 0.3rem 0.6rem 0.15rem;
    color: var(--muted, var(--fg));
    font-size: 0.75rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .check {
    display: inline-block;
    flex-shrink: 0;
    width: 1.1rem;
  }

  /* Auswahl mit Zusatzzeile (Merken) */
  .menu button.radio {
    align-items: flex-start;
    gap: 10px;
    padding: 9px 10px;
    border-radius: 8px;
  }

  .menu button.radio.on {
    background: var(--akzentflaeche);
  }

  .radio-icon {
    display: inline-flex;
    flex-shrink: 0;
    width: 16px;
    height: 16px;
    margin-top: 2px;
  }

  .menu button.radio.on .radio-icon {
    color: var(--akzenttext);
  }

  .radio-text {
    display: flex;
    flex-direction: column;
  }

  .hint {
    font-size: 12.5px;
    color: var(--muted);
  }

  /* Schnellwahl: Knöpfe nebeneinander, das Menü bleibt offen */
  .row {
    display: flex;
    gap: 0.25rem;
    padding: 0.15rem 0 0.35rem;
    margin-bottom: 0.25rem;
    border-bottom: 1px solid var(--line);
  }

  .row button {
    flex: 1;
    justify-content: center;
    text-align: center;
    border: 1px solid var(--btn-line);
    background: var(--btn);
  }

  .row button.active {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-fg);
  }

  .menu button:hover:not(:disabled),
  .menu button:focus-visible:not(:disabled) {
    background: var(--soft);
  }

  .row button.active:hover:not(:disabled),
  .row button.active:focus-visible:not(:disabled) {
    background: var(--accent);
  }

  .menu button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .menu button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
</style>
