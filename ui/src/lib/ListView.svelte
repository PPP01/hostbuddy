<script>
  import { mountedAll } from './viewModel.js';
  import MountedSection from './MountedSection.svelte';
  import SortableLayout from './SortableLayout.svelte';
  import HostLine from './HostLine.svelte';
  import SmbLine from './SmbLine.svelte';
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
    onSmbRemove
  } = $props();

  const mounted = $derived(mountedAll(view.groups, smbEntries));
</script>

<div class="list">
  <MountedSection hosts={mounted}>
    {#each mounted as host (host.alias)}
      {#if host.kind === 'smb'}
        <SmbLine {host} {actions} {buttonStyle} />
      {:else}
        <HostLine {host} {disabled} {actions} {buttonStyle} {api} />
      {/if}
    {/each}
  </MountedSection>

  <SortableLayout {view} {editMode} {disabled} {api} {onRefresh} {onError}>
    {#snippet row(host, handle)}
      <HostLine {host} {handle} {disabled} {actions} {buttonStyle} {api} />
    {/snippet}
  </SortableLayout>

  {#each smbEntries as entry (entry.server.host)}
    <SmbGroup
      {entry}
      variant="list"
      {actions}
      {buttonStyle}
      {disabled}
      {editMode}
      onLoad={onSmbLoad}
      onRemove={onSmbRemove}
    />
  {/each}
</div>

<style>
  .list {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }
</style>
