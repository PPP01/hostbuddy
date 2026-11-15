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
        {:else}
          <li role="none">
            <button type="button" role="menuitem" disabled={item.disabled} onclick={() => select(item)}>
              <span class="check" aria-hidden="true">{item.checked ? '✓' : ''}</span>{item.label}
            </button>
          </li>
        {/if}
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

  .check {
    display: inline-block;
    width: 1.1rem;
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
    text-align: center;
    border: 1px solid var(--btn-line);
    background: var(--btn);
  }

  .row button.active {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-fg);
  }

  .menu button:hover:not(:disabled) {
    background: var(--soft);
  }

  .menu button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
</style>
