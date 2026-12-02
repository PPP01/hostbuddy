<script>
  import { untrack } from 'svelte';
  import MenuList from './MenuList.svelte';
  import Icon from './parts/Icon.svelte';

  // icon/on: Auslöser im Stil des Merken-Knopfes (Symbol, Standard »more«, Akzentfläche bei `on`); `named`: der
  // sichtbare Text ist der Name (kein aria-label), `title` bleibt als Tooltip. `disabled` setzt aria-disabled,
  // der Fokus bleibt.
  // Nur mit `icon`: size 'sm' (28 px), `ghost` (ohne Rahmen, gedämpft), `iconOnly` (quadratisch, Name aus `title`).
  let {
    items = [],
    label = '',
    title = 'Menü',
    icon = 'more',
    on = false,
    filled = false,
    named = false,
    disabled = false,
    size = 'md',
    ghost = false,
    iconOnly = false
  } = $props();

  let open = $state(false);
  let root = $state();
  let trigger = $state();
  let menuPos = $state();

  // Lage im Fenster: Standard ist rechts- bzw. (Merken) linksbündig am Auslöser. Passt das Menü so nicht in den
  // sichtbaren Bereich, wechselt es die Ausrichtung bzw. klappt nach oben. Bis dahin durchsichtig (kein Springen, Fokus bleibt möglich).
  const MARGIN = 8;
  let placed = $state(false);
  let flipX = $state(false);
  let flipY = $state(false);

  $effect(() => {
    if (!open) {
      placed = false;
      flipX = false;
      flipY = false;
      return;
    }
    if (!menuPos || untrack(() => placed)) return;
    const r = menuPos.getBoundingClientRect();
    const t = trigger.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    flipX = r.right > vw - MARGIN || r.left < MARGIN;
    flipY = r.bottom > vh - MARGIN && t.top - r.height - 4 >= MARGIN;
    placed = true;
  });

  // Schließen per Escape, Tab oder Auswahl: Fokus zurück zum Auslöser.
  function closeAndFocus() {
    open = false;
    trigger?.focus();
  }

  function pick(item) {
    closeAndFocus();
    item.onSelect();
  }

  // Fenster-Listener nur, solange das Menü offen ist. Klick oder Rechtsklick daneben (pointerdown,
  // auch wenn ein anderes Menü übernimmt): schließen, Fokus bleibt, wo er ist. Escape, wenn der
  // Fokus noch auf dem Auslöser liegt (im Menü fängt MenuList es ab).
  $effect(() => {
    if (!open) return;
    const onOutside = (e) => {
      if (root && !root.contains(e.target)) open = false;
    };
    const onKey = (e) => {
      if (e.key === 'Escape') closeAndFocus();
    };
    window.addEventListener('pointerdown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  });
</script>

<div class="popup" bind:this={root}>
  <button
    type="button"
    class="trigger"
    class:mark={icon}
    class:on
    class:sm={size === 'sm'}
    class:ghost
    class:icon-only={iconOnly}
    aria-disabled={disabled ? 'true' : undefined}
    aria-haspopup="menu"
    aria-expanded={open}
    {title}
    aria-label={named ? undefined : title}
    bind:this={trigger}
    onclick={() => !disabled && (open = !open)}
  >
    {#if icon}<Icon name={icon} size={size === 'sm' ? 14 : 16} {filled} />{/if}{#if !iconOnly}{label}{/if}
  </button>
  {#if open}
    <div class="menu-pos" class:left={Boolean(icon && !iconOnly) !== flipX} class:up={flipY} class:placed bind:this={menuPos}>
      <MenuList {items} onPick={pick} onClose={closeAndFocus} />
    </div>
  {/if}
</div>

<style>
  .popup {
    position: relative;
  }

  .trigger {
    padding: 0.4rem 0.75rem;
    border: 1px solid var(--linie);
    border-radius: 4px;
    background: var(--flaeche-2);
    color: var(--text);
    cursor: pointer;
  }

  .trigger.mark {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 12px;
    border-radius: 7px;
    border-color: var(--linie);
    background: var(--flaeche-2);
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    white-space: nowrap;
  }

  .trigger.mark.on {
    border-color: transparent;
    background: var(--akzentflaeche);
    color: var(--akzenttext);
  }

  .trigger.mark.sm {
    height: 28px;
    padding: 0 10px;
    font-size: 12.5px;
    min-width: 92px;
  }

  .trigger.mark.ghost {
    border-color: transparent;
    background: transparent;
    color: var(--gedaempft);
  }

  .trigger.mark.icon-only {
    justify-content: center;
    width: 32px;
    min-width: 0;
    padding: 0;
  }

  .trigger:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 2px;
  }

  .trigger[aria-disabled='true'] {
    opacity: 0.45;
    cursor: not-allowed;
  }

  /* Merken-Auswahl: linksbündig unter dem Knopf, breit genug für die Zusatzzeile. Symbolknöpfe (»⋯« rechts im
     Kopf) bleiben rechtsbündig, damit das Menü nicht über den Rand läuft. */
  .menu-pos.left {
    right: auto;
    left: 0;
    width: max-content;
    max-width: 22rem;
  }

  .menu-pos {
    position: absolute;
    right: 0;
    top: calc(100% + 4px);
    z-index: 10;
    opacity: 0;
  }

  .menu-pos.placed {
    opacity: 1;
  }

  .menu-pos.up {
    top: auto;
    bottom: calc(100% + 4px);
  }
</style>
