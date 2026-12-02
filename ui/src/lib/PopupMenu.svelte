<script>
  import MenuList from './MenuList.svelte';
  import Icon from './parts/Icon.svelte';

  // icon/on: Auslöser im Stil des Merken-Knopfes (Symbol, Akzentfläche bei `on`); `named`: der sichtbare Text ist
  // der Name (kein aria-label), `title` bleibt als Tooltip. `disabled` setzt aria-disabled, der Fokus bleibt.
  let { items = [], label = '⋯', title = 'Menü', icon = '', on = false, filled = false, named = false, disabled = false } = $props();

  let open = $state(false);
  let root = $state();
  let trigger = $state();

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
    aria-disabled={disabled ? 'true' : undefined}
    aria-haspopup="menu"
    aria-expanded={open}
    {title}
    aria-label={named ? undefined : title}
    bind:this={trigger}
    onclick={() => !disabled && (open = !open)}
  >
    {#if icon}<Icon name={icon} size={16} {filled} />{/if}{label}
  </button>
  {#if open}
    <div class="menu-pos" class:left={icon}>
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
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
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

  .trigger[aria-disabled='true'] {
    opacity: 0.45;
    cursor: not-allowed;
  }

  /* Merken-Auswahl: linksbündig unter dem Knopf, breit genug für die Zusatzzeile */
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
  }
</style>
