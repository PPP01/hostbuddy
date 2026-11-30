<script>
  import { rowSource } from './viewModel.js';
  import TabbedList from './TabbedList.svelte';
  import HostLine from './HostLine.svelte';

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

{#snippet line(host, path, handle, menuExtra)}
  <HostLine {host} {path} {handle} {menuExtra} {disabled} {actions} {buttonStyle} {api} {smb} {editMode} {onSmbLoad} {onSmbRemove} {onSmbAutoLoad} />
{/snippet}

<div class="list">
  <TabbedList {view} {smb} {editMode} {disabled} {api} {onRefresh} {onError}>
    {#snippet mountedRow(row)}
      {@const source = rowSource(view.groups, row)}
      {@render line(source.host, source.path)}
    {/snippet}
    {#snippet row(host, handle, menuExtra)}
      {@render line(host, undefined, handle, menuExtra)}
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
