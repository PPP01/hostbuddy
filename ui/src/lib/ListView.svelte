<script>
  import { mountedItems, isSmbServer } from './viewModel.js';
  import MountedSection from './MountedSection.svelte';
  import SortableLayout from './SortableLayout.svelte';
  import HostLine from './HostLine.svelte';
  import SmbLine from './SmbLine.svelte';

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
    onSmbAutoLoad
  } = $props();

  const mounted = $derived(mountedItems(view.groups, smb, view.settings.mountedView));
</script>

<div class="list">
  <MountedSection hosts={mounted}>
    {#each mounted as host (host.alias)}
      {#if host.kind === 'smb'}
        <SmbLine {host} {actions} {buttonStyle} />
      {:else}
        <HostLine
          {host}
          label={isSmbServer(host) ? host.title : undefined}
          {disabled}
          {actions}
          {buttonStyle}
          {api}
          {smb} {editMode} {onSmbLoad} {onSmbRemove} {onSmbAutoLoad}
        />
      {/if}
    {/each}
  </MountedSection>

  <SortableLayout {view} {editMode} {disabled} {api} {onRefresh} {onError}>
    {#snippet row(host, handle)}
      <HostLine {host} {handle} {disabled} {actions} {buttonStyle} {api} {smb} {editMode} {onSmbLoad} {onSmbRemove} {onSmbAutoLoad} />
    {/snippet}
  </SortableLayout>
</div>

<style>
  .list {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }
</style>
