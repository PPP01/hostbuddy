<script>
  import { folderMenuItems } from './viewModel.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import PathActions from './PathActions.svelte';

  let { host, actions, buttonStyle = 'both', disabled = false } = $props();

  const favorites = $derived(host.favorites ?? []);
  const busy = $derived(actions.stateFor(host.alias).busy);

  function menu(event, path) {
    openContextMenu(
      event,
      folderMenuItems({
        host,
        path,
        isFavorite: true,
        run: (key) => actions.run(host.alias, key, { path }),
        toggleFavorite: () => actions.run(host.alias, 'favorite', { path, favorite: false })
      })
    );
  }
</script>

{#if favorites.length === 0}
  <p class="empty">Noch keine Favoriten – im Ordnerbrowser mit ★ setzen.</p>
{:else}
  <ul class="favorites">
    {#each favorites as path (path)}
      <!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <li class="row" oncontextmenu={(e) => menu(e, path)}>
        <button
          type="button"
          class="star"
          title="Favorit entfernen"
          aria-label={`Favorit entfernen: ${path}`}
          disabled={disabled || busy}
          onclick={() => actions.run(host.alias, 'favorite', { path, favorite: false })}
        >
          ★
        </button>
        <code class="path">{path}</code>
        <PathActions {host} {path} {actions} {buttonStyle} />
      </li>
    {/each}
  </ul>
{/if}

<style>
  .favorites {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    padding: 0.25rem 0.4rem;
    border: 1px solid var(--line);
    border-radius: 4px;
  }

  .path {
    flex: 1;
    min-width: 8rem;
    overflow-wrap: anywhere;
  }

  .star {
    padding: 0.15rem 0.4rem;
    border: 0;
    background: transparent;
    color: var(--accent);
    cursor: pointer;
    font-size: 1rem;
  }

  .star:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .empty {
    margin: 0;
    color: var(--muted);
    font-size: 0.9rem;
  }
</style>
