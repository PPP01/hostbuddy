<script>
  import { pathActions, targetMenuItems } from './viewModel.js';
  import { mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import FavoriteToggle from './parts/FavoriteToggle.svelte';
  import PersistToggle from './parts/PersistToggle.svelte';
  import StatusDot from './parts/StatusDot.svelte';
  import ActionBar from './parts/ActionBar.svelte';
  import MountLocation from './parts/MountLocation.svelte';

  let { host, actions, buttonStyle = 'both', disabled = false } = $props();

  const favorites = $derived(host.favorites ?? []);

  // Der rohe Pfad (auch »/«) geht unverändert an actions.run; das Target von »/« ist der ganze Host.
  function menu(event, path) {
    openContextMenu(
      event,
      targetMenuItems(mountTarget(host, path), (key, opts) => actions.run(host.alias, key, { ...opts, path }), {
        isFavorite: true,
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
      {@const folder = mountTarget(host, path)}
      <!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <li class="row" oncontextmenu={(e) => menu(e, path)}>
        <FavoriteToggle on label={path} {disabled} removeOnly onToggle={() => actions.run(host.alias, 'favorite', { path, favorite: false })} />
        <PersistToggle
          on={folder.persistent}
          label={path}
          {disabled}
          onToggle={() => actions.run(host.alias, 'persist', { path, persistent: !folder.persistent, mounted: folder.mounted })}
        />
        <StatusDot mounted={folder.mounted} />
        <code class="path">{path}</code>
        <ActionBar
          keys={pathActions(host, path)}
          busy={actions.stateFor(host.alias).busy}
          detail={path}
          {buttonStyle}
          onRun={(key) => actions.run(host.alias, key, { path })}
        />
        <MountLocation target={folder} />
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

  .row :global(.mount-location) {
    flex-basis: 100%;
    padding-left: 2rem;
    font-size: 0.8rem;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
</style>
