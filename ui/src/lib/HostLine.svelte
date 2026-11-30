<script>
  import { actionMenuItems, endpointLabel, hostActions, pinMenuItem, persistMenuItem } from './viewModel.js';
  import { KIND, kindOf } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import HostActions from './HostActions.svelte';
  import FavoriteList from './FavoriteList.svelte';
  import FolderBrowser from './FolderBrowser.svelte';
  import SmbIcon from './SmbIcon.svelte';
  import SmbServerPanel from './SmbServerPanel.svelte';

  let {
    host,
    label,
    disabled = false,
    actions,
    buttonStyle = 'both',
    api,
    handle,
    smb = [],
    editMode = false,
    onSmbLoad,
    onSmbRemove,
    onSmbAutoLoad,
    menuExtra = []
  } = $props();

  let favoritesOpen = $state(false);
  let browserOpen = $state(false);
  let sharesOpen = $state(false);

  const smbServer = $derived(kindOf(host) === KIND.SMB_SERVER);

  const favoriteCount = $derived(host.favorites?.length ?? 0);

  function hostMenu(event) {
    openContextMenu(event, [
      ...actionMenuItems(hostActions(host), (key) => actions.runFor(host, key)),
      pinMenuItem(host, () => actions.run(host.alias, 'pin', { pinned: !host.pinned })),
      persistMenuItem(host, () => actions.run(host.alias, 'persist', { persistent: !host.persistent, mounted: host.mounted })),
      ...menuExtra
    ].filter(Boolean));
  }
</script>

<div class="line">
  <!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="main" oncontextmenu={hostMenu}>
    {@render handle?.()}
    <span class="dot" class:mounted={host.mounted} title={host.mounted ? 'Eingehängt' : 'Nicht eingehängt'}></span>
    {#if smbServer}
      <SmbIcon decorative />
      <strong class="alias">{label ?? host.title ?? host.host}</strong>
      <span class="endpoint">{endpointLabel(host)}</span>
      <HostActions {host} {actions} {buttonStyle} />
      <button
        type="button"
        class="edit-fav"
        aria-expanded={sharesOpen}
        onclick={() => (sharesOpen = !sharesOpen)}
      >
        Freigaben
      </button>
    {:else}
      <strong class="alias">{label ?? host.alias}</strong>
      {#if host.persistent}<span class="persist-mark" role="img" title="Wird bei der Anmeldung eingehängt" aria-label="dauerhaft">⚓&#xFE0E;</span>{/if}
      <span class="endpoint">{endpointLabel(host)}</span>
      <HostActions {host} {actions} {buttonStyle} />
      <button
        type="button"
        class="edit-fav"
        title="Favoriten bearbeiten"
        aria-expanded={browserOpen}
        onclick={() => (browserOpen = !browserOpen)}
      >
        ★ Favoriten
      </button>
    {/if}
  </div>
  {#if smbServer}
    {#if sharesOpen}
      <div class="browser-area">
        {#key host.alias}
          <SmbServerPanel
            {host}
            {smb}
            {buttonStyle}
            {disabled}
            {editMode}
            {actions}
            onLoad={onSmbLoad}
            onRemove={onSmbRemove}
            onAutoLoad={onSmbAutoLoad}
          />
        {/key}
      </div>
    {/if}
  {:else if favoriteCount > 0}
    <div class="fav-section">
      <button type="button" class="fav-toggle" aria-expanded={favoritesOpen} onclick={() => (favoritesOpen = !favoritesOpen)}>
        {favoritesOpen ? '▾' : '▸'} {favoriteCount} {favoriteCount === 1 ? 'Favorit' : 'Favoriten'}
      </button>
      {#if favoritesOpen}
        <FavoriteList {host} {actions} {buttonStyle} {disabled} />
      {/if}
    </div>
  {/if}
  {#if !smbServer && browserOpen}
    <div class="browser-area">
      {#key host.alias}
        <FolderBrowser {host} {api} {actions} {buttonStyle} {disabled} startOpen />
      {/key}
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
  .browser-area {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    padding: 0.3rem 0.75rem 0.5rem;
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

  .persist-mark {
    color: var(--accent);
    font-size: 0.9rem;
    flex-shrink: 0;
  }
</style>
