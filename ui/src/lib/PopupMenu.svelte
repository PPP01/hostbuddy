<script>
  import MenuList from './MenuList.svelte';

  let { items = [], label = '⋯', title = 'Menü' } = $props();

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

  // Klick oder Rechtsklick daneben (pointerdown, auch wenn ein anderes Menü übernimmt): schließen, Fokus bleibt, wo er ist.
  function onWindowClick(e) {
    if (open && root && !root.contains(e.target)) open = false;
  }

  // Escape, wenn der Fokus noch auf dem Auslöser liegt (im Menü fängt MenuList es ab).
  function onWindowKeydown(e) {
    if (open && e.key === 'Escape') closeAndFocus();
  }
</script>

<svelte:window onclick={onWindowClick} onpointerdown={onWindowClick} onkeydown={onWindowKeydown} />

<div class="popup" bind:this={root}>
  <button
    type="button"
    class="trigger"
    aria-haspopup="menu"
    aria-expanded={open}
    {title}
    aria-label={title}
    bind:this={trigger}
    onclick={() => (open = !open)}
  >
    {label}
  </button>
  {#if open}
    <div class="menu-pos">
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

  .menu-pos {
    position: absolute;
    right: 0;
    top: calc(100% + 4px);
    z-index: 10;
  }
</style>
