<script>
  import { actionMenuItems, endpointLabel, hostActions } from './viewModel.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import HostActions from './HostActions.svelte';
  import HostDetails from './HostDetails.svelte';
  import FavoriteList from './FavoriteList.svelte';
  import FolderBrowser from './FolderBrowser.svelte';

  let { host, groups, disabled = false, actions, buttonStyle = 'both', api, onRefresh } = $props();

  let detailsOpen = $state(false);
  let favoritesOpen = $state(false);
  let browserOpen = $state(false);

  const favoriteCount = $derived(host.favorites?.length ?? 0);

  function hostMenu(event) {
    openContextMenu(event, actionMenuItems(hostActions(host), (key) => actions.run(host.alias, key)));
  }
</script>

<div class="line">
  <!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="main" oncontextmenu={hostMenu}>
    <span class="dot" class:mounted={host.mounted} title={host.mounted ? 'Eingehängt' : 'Nicht eingehängt'}></span>
    <strong class="alias">{host.alias}</strong>
    <span class="endpoint">{endpointLabel(host)}</span>
    <HostActions {host} {actions} {buttonStyle} />
    <button
      type="button"
      class="gear"
      title={`Einstellungen von ${host.alias}`}
      aria-label={`Einstellungen von ${host.alias}`}
      aria-expanded={detailsOpen}
      onclick={() => (detailsOpen = !detailsOpen)}
    >
      ⚙
    </button>
  </div>
  {#if favoriteCount > 0}
    <div class="fav-section">
      <button type="button" class="fav-toggle" aria-expanded={favoritesOpen} onclick={() => (favoritesOpen = !favoritesOpen)}>
        {favoritesOpen ? '▾' : '▸'} {favoriteCount} {favoriteCount === 1 ? 'Favorit' : 'Favoriten'}
      </button>
      {#if favoritesOpen}
        <FavoriteList {host} {actions} {buttonStyle} {disabled} />
      {/if}
    </div>
  {/if}
  {#if detailsOpen}
    <div class="details-area">
      <HostDetails {host} groupName={host.group} {groups} {disabled} {api} {onRefresh} />
      <button type="button" class="edit-fav" aria-expanded={browserOpen} onclick={() => (browserOpen = !browserOpen)}>
        ★ Favoriten bearbeiten
      </button>
      {#if browserOpen}
        {#key host.alias}
          <FolderBrowser {host} {api} {actions} {buttonStyle} {disabled} />
        {/key}
      {/if}
    </div>
  {/if}
</div>

<style>
  .line {
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--card);
  }

  .main {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem;
    padding: 0.45rem 0.75rem;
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

  .alias {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .endpoint {
    color: var(--muted);
    font-size: 0.9rem;
    font-family: monospace;
  }

  .main :global(.host-actions) {
    margin-left: auto;
  }

  .fav-section,
  .details-area {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    padding: 0.3rem 0.75rem 0.5rem;
  }

  .details-area {
    align-items: flex-start;
  }

  .fav-toggle,
  .edit-fav {
    align-self: flex-start;
    padding: 0.25rem 0.5rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
    font-size: 0.85rem;
  }

  .gear {
    padding: 0.3rem 0.5rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
  }
</style>
