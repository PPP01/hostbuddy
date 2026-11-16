<script>
  import HostListItem from './HostListItem.svelte';
  import SmbLine from './SmbLine.svelte';
  import { sameAlias } from './viewModel.js';

  let {
    entry,
    variant = 'columns',
    selectedAlias = '',
    onSelect,
    actions,
    buttonStyle = 'both',
    disabled = false,
    editMode = false,
    onLoad,
    onRemove
  } = $props();

  let open = $state(true);
  const server = $derived(entry.server);
</script>

<section class="group">
  <div class="head">
    <button type="button" class="toggle" aria-expanded={open} aria-label={`${server.host}: Freigaben`} onclick={() => (open = !open)}>
      <span aria-hidden="true">{open ? '▾' : '▸'}</span>
      <span class="name">{server.host}</span>
      <span class="count">({entry.hosts.length})</span>
    </button>
    <span class="spacer"></span>
    <button
      type="button"
      class="small"
      title="Freigaben laden"
      aria-label={`Freigaben von ${server.host} laden`}
      aria-disabled={disabled ? 'true' : undefined}
      onclick={() => !disabled && onLoad(server)}>↻</button
    >
    {#if editMode}
      <button
        type="button"
        class="small"
        aria-label={`Server ${server.host} entfernen`}
        aria-disabled={disabled ? 'true' : undefined}
        onclick={() => !disabled && onRemove(server)}>Entfernen</button
      >
    {/if}
  </div>
  {#if open}
    <div class="body">
      {#if entry.hosts.length === 0}
        <p class="empty">Noch keine Freigaben geladen – mit ↻ laden.</p>
      {:else}
        {#each entry.hosts as host (host.alias)}
          {#if variant === 'columns'}
            <HostListItem {host} label={host.share} selected={sameAlias(host.alias, selectedAlias)} {actions} {onSelect} />
          {:else}
            <SmbLine {host} label={host.share} {actions} {buttonStyle} />
          {/if}
        {/each}
      {/if}
    </div>
  {/if}
</section>

<style>
  .group {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .name {
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .count {
    color: var(--muted);
    font-weight: 400;
  }

  .spacer {
    flex: 1;
  }

  .small {
    padding: 0.2rem 0.55rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
    font-size: 0.85rem;
  }

  .toggle {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.25rem 0.4rem;
    border: 0;
    background: transparent;
    color: var(--fg);
    cursor: pointer;
    font-size: 1rem;
    text-align: left;
  }

  .small[aria-disabled='true'] {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .body {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .empty {
    margin: 0;
    padding: 0 0.4rem;
    color: var(--muted);
    font-size: 0.9rem;
  }
</style>
