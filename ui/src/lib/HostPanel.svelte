<script>
  import { configLocked, favoriteAction, persistAction } from './viewModel.js';
  import { KIND, mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import HostActions from './HostActions.svelte';
  import FavoriteList from './FavoriteList.svelte';
  import FolderBrowser from './FolderBrowser.svelte';
  import SmbServerPanel from './SmbServerPanel.svelte';
  import FavoriteToggle from './parts/FavoriteToggle.svelte';
  import PersistToggle from './parts/PersistToggle.svelte';
  import StatusDot from './parts/StatusDot.svelte';
  import MountLocation from './parts/MountLocation.svelte';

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

  const target = $derived(mountTarget(host));
  const locked = $derived(configLocked(target, disabled));
</script>

{#if target.kind === KIND.SMB_SERVER}
  {#key host.alias}
    <SmbServerPanel
      {host}
      {target}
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
    <h2 oncontextmenu={(e) => openContextMenu(e, actions.menuFor(target))}>
      <StatusDot mounted={target.mounted} partial={target.partial} size="lg" />
      {target.label}
      <FavoriteToggle on={target.favorite} label={target.label} disabled={locked} onToggle={() => actions.runAt(target, ...favoriteAction(target))} />
      <PersistToggle on={target.persistent} label={target.label} disabled={locked} onToggle={() => actions.runAt(target, ...persistAction(target))} />
    </h2>
    <p class="endpoint">{target.endpoint}</p>
    <MountLocation {target} />
    <div class="actions">
      <HostActions {target} {actions} {buttonStyle} />
    </div>
    {#if target.kind !== KIND.SMB_SHARE}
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

  .panel > :global(.mount-location) {
    font-size: 0.9rem;
  }

  .actions :global(.host-actions) {
    align-items: flex-start;
  }

  .actions :global(.host-actions .action-bar) {
    justify-content: flex-start;
  }
</style>
