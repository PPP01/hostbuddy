<script>
  import { mountedItems, findEntry, sameAlias, smbEntries, isSmbServer } from './viewModel.js';
  import MountedSection from './MountedSection.svelte';
  import SortableLayout from './SortableLayout.svelte';
  import HostListItem from './HostListItem.svelte';
  import HostPanel from './HostPanel.svelte';

  let {
    view,
    actions,
    buttonStyle = 'both',
    disabled = false,
    editMode = false,
    api,
    onRefresh,
    onError,
    smb = [],
    onSmbLoad,
    onSmbRemove,
    onSmbAutoLoad,
    selectedAlias = $bindable('')
  } = $props();

  const mounted = $derived(mountedItems(view.groups, smb, view.settings.mountedView));
  const selectedHost = $derived(findEntry(view.groups, smbEntries(smb), selectedAlias));

  function select(alias) {
    selectedAlias = alias;
  }
</script>

<div class="columns">
  <div class="left">
    <MountedSection hosts={mounted}>
      {#each mounted as host (host.alias)}
        <HostListItem
          {host}
          label={host.kind === 'smb' || isSmbServer(host) ? host.title : host.alias}
          selected={sameAlias(host.alias, selectedAlias)}
          {actions}
          onSelect={select}
        />
      {/each}
    </MountedSection>

    <SortableLayout {view} {editMode} {disabled} {api} {onRefresh} {onError}>
      {#snippet row(host, handle)}
        <HostListItem {host} {handle} selected={sameAlias(host.alias, selectedAlias)} {actions} onSelect={select} />
      {/snippet}
    </SortableLayout>
  </div>

  <div class="right">
    {#if selectedHost}
      <HostPanel
        host={selectedHost}
        {disabled}
        {actions}
        {buttonStyle}
        {api}
        {smb}
        {editMode}
        {onSmbLoad}
        {onSmbRemove}
        {onSmbAutoLoad}
      />
    {:else}
      <p class="hint">Links einen Server auswählen.</p>
    {/if}
  </div>
</div>

<style>
  .columns {
    display: flex;
    gap: 1rem;
    align-items: flex-start;
  }

  .left {
    flex: 0 0 30%;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1rem;
    max-height: calc(100vh - 6rem);
    overflow-y: auto;
  }

  .right {
    flex: 1;
    min-width: 0;
  }

  .hint {
    margin: 0;
    padding: 1rem;
    color: var(--muted);
  }
</style>
