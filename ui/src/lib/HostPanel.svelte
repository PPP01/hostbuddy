<script>
  import { actionMenuItems, endpointLabel, hostActions, pinMenuItem, persistMenuItem } from './viewModel.js';
  import { KIND, kindOf } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import HostActions from './HostActions.svelte';
  import FavoriteList from './FavoriteList.svelte';
  import FolderBrowser from './FolderBrowser.svelte';
  import SmbServerPanel from './SmbServerPanel.svelte';

  let {
    host,
    disabled = false,
    actions,
    buttonStyle = 'both',
    api,
    smb = [],
    editMode = false,
    onSmbLoad,
    onSmbRemove,
    onSmbAutoLoad
  } = $props();

  function hostMenu(event) {
    openContextMenu(event, [
      ...actionMenuItems(hostActions(host), (key) => actions.runFor(host, key)),
      pinMenuItem(host, () => actions.run(host.alias, 'pin', { pinned: !host.pinned })),
      persistMenuItem(host, () => actions.run(host.alias, 'persist', { persistent: !host.persistent, mounted: host.mounted }))
    ].filter(Boolean));
  }
</script>

{#if kindOf(host) === KIND.SMB_SERVER}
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
{:else}
  <div class="panel">
    <!-- Tastatur-Alternative: die Knöpfe des Panels; das Menü ist eine Mausabkürzung -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <h2 oncontextmenu={hostMenu}>
      <span class="dot" class:mounted={host.mounted} title={host.mounted ? 'Eingehängt' : 'Nicht eingehängt'}></span>
      {host.title ?? host.alias}
      <button
        type="button"
        class="star"
        class:on={host.pinned}
        title={host.pinned ? 'Favorit entfernen' : 'Als Favorit setzen'}
        aria-label={`Favorit: ${host.title ?? host.alias}`}
        aria-pressed={host.pinned}
        onclick={() => actions.run(host.alias, 'pin', { pinned: !host.pinned })}
      >
        <span aria-hidden="true">{host.pinned ? '★' : '☆'}</span>
      </button>
      <button
        type="button"
        class="star anchor"
        class:on={host.persistent}
        title={host.persistent ? 'Nicht mehr dauerhaft' : 'Dauerhaft einhängen (bei jeder Anmeldung)'}
        aria-label={`Dauerhaft: ${host.title ?? host.alias}`}
        aria-pressed={host.persistent}
        onclick={() => actions.run(host.alias, 'persist', { persistent: !host.persistent, mounted: host.mounted })}
      >
        <span aria-hidden="true">⚓&#xFE0E;</span>
      </button>
    </h2>
    <p class="endpoint">{endpointLabel(host)}</p>
    {#if host.mounted && (host.linkPath || host.mountpoint)}
      <p class="mountpoint">Eingehängt unter <code>{host.linkPath ?? host.mountpoint}</code></p>
    {/if}
    <div class="actions">
      <HostActions {host} {actions} {buttonStyle} />
    </div>
    {#if kindOf(host) !== KIND.SMB_SHARE}
      <section class="favorites">
        <h3>Favoriten</h3>
        <FavoriteList {host} {actions} {buttonStyle} {disabled} />
        {#key host.alias}
          <FolderBrowser {host} {api} {actions} {buttonStyle} {disabled} />
        {/key}
      </section>
    {/if}
  </div>
{/if}

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    padding: 1rem;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--card);
  }

  h2 {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
    font-size: 1.2rem;
    overflow-wrap: anywhere;
  }

  .star {
    padding: 0.15rem 0.4rem;
    border: 0;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    font-size: 1.1rem;
  }

  .star.on {
    color: var(--accent);
  }

  /* Anker: aus = blass, an = kräftiges Blau, damit der Zustand sofort erkennbar ist. */
  .star.anchor {
    opacity: 0.4;
  }

  .star.anchor.on {
    color: var(--accent);
    opacity: 1;
  }

  .dot {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--muted);
    flex-shrink: 0;
  }

  .dot.mounted {
    background: var(--ok);
  }

  h3 {
    margin: 0 0 0.4rem;
    font-size: 1rem;
  }

  .favorites {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  p {
    margin: 0;
  }

  .endpoint {
    color: var(--muted);
    font-family: monospace;
  }

  .mountpoint {
    font-size: 0.9rem;
  }

  .actions :global(.host-actions) {
    align-items: flex-start;
  }

  .actions :global(.buttons) {
    justify-content: flex-start;
  }
</style>
