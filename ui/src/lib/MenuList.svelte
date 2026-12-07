<script>
  import { onMount } from 'svelte';
  import Icon from './parts/Icon.svelte';

  // Gemeinsame Liste für Kontextmenü und Popup-Menüs. Tastatur: Pfeil hoch/runter (kreisend),
  // Home/End (Trenner und Überschriften sind keine Knöpfe und werden übersprungen), Escape und Tab schließen (onClose, der Aufrufer gibt den Fokus zurück).
  let { items = [], onPick, onClose } = $props();

  let list = $state();
  const uid = `menu-${Math.random().toString(36).slice(2, 8)}`;

  // Eine Überschrift (`type: 'label'`) fasst die folgenden Einträge bis zum nächsten Trenner oder zur nächsten
  // Überschrift als Gruppe zusammen (role=group, vom Text der Überschrift benannt).
  const sections = $derived.by(() => {
    const out = [];
    let group = null;
    for (const item of items) {
      if (item.type === 'label') {
        group = { type: 'group', label: item.label, index: out.length, items: [] };
        out.push(group);
      } else if (item.type === 'separator') {
        group = null;
        out.push({ type: 'separator' });
      } else if (group) group.items.push(item);
      else out.push({ type: 'item', item });
    }
    return out;
  });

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
  {#each sections as section}
    {#if section.type === 'separator'}
      <li role="separator" class="separator"></li>
    {:else if section.type === 'group'}
      <li role="none">
        <div class="heading" id="{uid}-{section.index}">{section.label}</div>
        <ul role="group" aria-labelledby="{uid}-{section.index}" class="group">
          {#each section.items as item}
            {@render entry(item)}
          {/each}
        </ul>
      </li>
    {:else}
      {@render entry(section.item)}
    {/if}
  {/each}
</ul>

{#snippet entry(item)}
  <li role="none">
    <button
      type="button"
      class:radio={item.radio}
      class:on={item.radio && item.checked}
      role={item.radio || item.exclusive ? 'menuitemradio' : item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
      aria-checked={item.radio || item.exclusive || item.checked !== undefined ? !!item.checked : undefined}
      disabled={item.disabled}
      title={item.title}
      onclick={() => !item.disabled && onPick?.(item)}
    >
      {#if item.radio}
        <!-- Auswahl (Radio): Symbol oder Platzhalter gleicher Breite, damit die Texte fluchten; Stufe mit Zusatzzeile -->
        <span class="radio-icon" aria-hidden="true">{#if item.icon}<Icon name={item.icon} size={16} filled={item.checked} />{/if}</span>
        <span class="radio-text">{item.label}{#if item.hint}<span class="hint">{item.hint}</span>{/if}</span>
      {:else}
        <span class="radio-icon" aria-hidden="true">{#if item.icon}<Icon name={item.icon} size={16} />{/if}</span>
        <span class="label">{item.label}</span>
        <span class="k" aria-hidden="true">{item.checked ? '✓' : ''}</span>
      {/if}
    </button>
  </li>
{/snippet}

<style>
  .menu {
    min-width: 11rem;
    max-height: inherit;
    overflow-y: auto;
    box-sizing: border-box;
    margin: 0;
    padding: 6px;
    list-style: none;
    background: var(--flaeche);
    border: 1px solid var(--linie);
    border-radius: 12px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.3);
  }

  .group {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .menu:focus {
    outline: none;
  }

  .menu button {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
  }

  .separator {
    height: 1px;
    margin: 5px 4px;
    background: var(--linie);
  }

  .heading {
    padding: 6px 10px 2px;
    color: var(--gedaempft);
    font-size: 11.5px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .label {
    flex: 1;
  }

  /* Häkchen rechts */
  .k {
    margin-left: auto;
    min-width: 1em;
    font-size: 12px;
    color: var(--gedaempft);
  }

  /* Auswahl mit Zusatzzeile (Merken) */
  .menu button.radio {
    align-items: flex-start;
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
  }

  .menu button.radio .radio-icon {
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
    color: var(--gedaempft);
  }

  .menu button:hover:not(:disabled),
  .menu button:focus-visible:not(:disabled) {
    background: var(--flaeche-2);
  }

  .menu button.radio.on:hover:not(:disabled),
  .menu button.radio.on:focus-visible:not(:disabled) {
    background: var(--akzentflaeche);
  }

  .menu button:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: -2px;
  }

  .menu button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
</style>
