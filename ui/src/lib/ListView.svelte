<script>
  import { isSmbServer } from './viewModel.js';
  import TabbedList from './TabbedList.svelte';
  import HostLine from './HostLine.svelte';
  import SmbLine from './SmbLine.svelte';
  import FolderMountItem from './FolderMountItem.svelte';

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
</script>

<div class="list">
  <TabbedList {view} {smb} {editMode} {disabled} {api} {onRefresh} {onError}>
    {#snippet mountedRow(host)}
      {#if host.kind === 'ssh-folder'}
        <FolderMountItem {host} {actions} />
      {:else if host.kind === 'smb'}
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
    {/snippet}
    {#snippet row(host, handle, menuExtra)}
      {#if host.kind === 'smb'}
        <SmbLine {host} {handle} {menuExtra} {actions} {buttonStyle} />
      {:else}
        <HostLine {host} {handle} {menuExtra} {disabled} {actions} {buttonStyle} {api} {smb} {editMode} {onSmbLoad} {onSmbRemove} {onSmbAutoLoad} />
      {/if}
    {/snippet}
  </TabbedList>
</div>

<style>
  .list {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }
</style>
