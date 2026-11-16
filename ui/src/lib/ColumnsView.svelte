<script>
  import { mountedAll, findEntry, sameAlias } from './viewModel.js';
  import MountedSection from './MountedSection.svelte';
  import SortableLayout from './SortableLayout.svelte';
  import HostListItem from './HostListItem.svelte';
  import HostPanel from './HostPanel.svelte';
  import SmbGroup from './SmbGroup.svelte';

  let {
    view,
    actions,
    buttonStyle = 'both',
    disabled = false,
    editMode = false,
    api,
    onRefresh,
    onError,
    smbEntries = [],
    onSmbLoad,
    onSmbRemove,
    selectedAlias = $bindable('')
  } = $props();

  const mounted = $derived(mountedAll(view.groups, smbEntries));
  const selectedHost = $derived(findEntry(view.groups, smbEntries, selectedAlias));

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
          label={host.kind === 'smb' ? host.title : host.alias}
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

    {#each smbEntries as entry (entry.server.host)}
      <SmbGroup
        {entry}
        variant="columns"
        {selectedAlias}
        onSelect={select}
        {actions}
        {buttonStyle}
        {disabled}
        {editMode}
        onLoad={onSmbLoad}
        onRemove={onSmbRemove}
      />
    {/each}
  </div>

  <div class="right">
    {#if selectedHost}
      <HostPanel host={selectedHost} {disabled} {actions} {buttonStyle} {api} />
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
