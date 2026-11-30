<script>
  import { targetMenuItems } from './viewModel.js';
  import { mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import PathActions from './PathActions.svelte';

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
        <button
          type="button"
          class="star"
          title="Favorit entfernen"
          aria-label={`Favorit entfernen: ${path}`}
          {disabled}
          onclick={() => actions.run(host.alias, 'favorite', { path, favorite: false })}
        >
          ★
        </button>
        <button
          type="button"
          class="star anchor"
          class:on={folder.persistent}
          title={folder.persistent ? 'Nicht mehr dauerhaft' : 'Dauerhaft einhängen (bei jeder Anmeldung)'}
          aria-label={`Dauerhaft: ${path}`}
          aria-pressed={folder.persistent}
          {disabled}
          onclick={() => actions.run(host.alias, 'persist', { path, persistent: !folder.persistent, mounted: folder.mounted })}
        >
          <span aria-hidden="true">⚓&#xFE0E;</span>
        </button>
        <span class="dot" class:mounted={folder.mounted} title={folder.mounted ? 'Eingehängt' : 'Nicht eingehängt'}></span>
        <code class="path">{path}</code>
        <PathActions {host} {path} {actions} {buttonStyle} />
        {#if folder.mounted && folder.mountLocation}
          <span class="mountpoint">Eingehängt unter <code>{folder.mountLocation}</code></span>
        {/if}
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

  /* Anker: aus = blass, an = kräftiges Blau (wie bei den Samba-Freigaben). */
  .star.anchor {
    color: var(--muted);
    opacity: 0.4;
  }

  .star.anchor.on {
    color: var(--accent);
    opacity: 1;
  }

  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--muted);
    flex-shrink: 0;
  }

  .dot.mounted {
    background: var(--ok);
  }

  .mountpoint {
    flex-basis: 100%;
    padding-left: 2rem;
    font-size: 0.8rem;
    color: var(--muted);
    overflow-wrap: anywhere;
  }

  .empty {
    margin: 0;
    color: var(--muted);
    font-size: 0.9rem;
  }
</style>
