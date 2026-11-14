<script>
  let { items = [], label = '⋯', title = 'Menü' } = $props();

  let open = $state(false);
  let root = $state();

  function select(item) {
    if (item.disabled) return;
    open = false;
    item.onSelect();
  }

  function onWindowClick(e) {
    if (open && root && !root.contains(e.target)) open = false;
  }

  function onWindowKeydown(e) {
    if (open && e.key === 'Escape') {
      open = false;
    }
  }
</script>

<svelte:window onclick={onWindowClick} onkeydown={onWindowKeydown} />

<div class="popup" bind:this={root}>
  <button
    type="button"
    class="trigger"
    aria-haspopup="menu"
    aria-expanded={open}
    {title}
    aria-label={title}
    onclick={() => (open = !open)}
  >
    {label}
  </button>
  {#if open}
    <ul class="menu" role="menu">
      {#each items as item}
        <li role="none">
          <button type="button" role="menuitem" disabled={item.disabled} onclick={() => select(item)}>
            {item.label}
          </button>
        </li>
      {/each}
    </ul>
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

  .menu {
    position: absolute;
    right: 0;
    top: calc(100% + 4px);
    z-index: 10;
    min-width: 11rem;
    margin: 0;
    padding: 0.25rem;
    list-style: none;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 6px;
    box-shadow: 0 6px 18px var(--shadow);
  }

  .menu button {
    display: block;
    width: 100%;
    padding: 0.4rem 0.6rem;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--fg);
    text-align: left;
    cursor: pointer;
  }

  .menu button:hover:not(:disabled) {
    background: var(--soft);
  }

  .menu button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
</style>
