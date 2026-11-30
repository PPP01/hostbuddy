<script>
  import { mountTarget } from './mountTarget.js';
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

{#snippet line(host, target, handle, menuExtra)}
  <HostLine {host} {target} {handle} {menuExtra} {disabled} {actions} {buttonStyle} {api} {smb} {editMode} {onSmbLoad} {onSmbRemove} {onSmbAutoLoad} />
{/snippet}

<div class="list">
  <TabbedList {view} {smb} {editMode} {disabled} {api} {onRefresh} {onError}>
    {#snippet mountedRow(host, target)}
      {@render line(host, target)}
    {/snippet}
    {#snippet row(host, handle, menuExtra)}
      {@render line(host, mountTarget(host), handle, menuExtra)}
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
