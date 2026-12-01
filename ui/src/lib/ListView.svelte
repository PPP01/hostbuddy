<script>
  import { mountTarget } from './mountTarget.js';
  import TabbedList from './TabbedList.svelte';
  import ListRow from './ListRow.svelte';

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

{#snippet line(host, target, handle, menuExtra)}
  <ListRow {host} {target} {handle} {menuExtra} {disabled} {actions} {buttonStyle} {api} {smb} {editMode} {onSmbLoad} {onSmbRemove} {onSmbAutoLoad} />
{/snippet}

<div class="list">
  <TabbedList {view} {smb} {editMode} {disabled} {api} {onRefresh} {onError}>
    {#snippet mountedRow(host, target)}
      {@render line(host, target)}
    {/snippet}
    {#snippet row(host, handle, menuExtra, path)}
      {@render line(host, mountTarget(host, path), handle, menuExtra)}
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
