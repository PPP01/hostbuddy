<script>
  import { mountedHosts, findHostInGroups, sameAlias } from './viewModel.js';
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
    selectedAlias = $bindable('')
  } = $props();

  const namedGroups = $derived(view.groups.filter((g) => g.name !== '').map((g) => g.name));
  const mounted = $derived(mountedHosts(view.groups));
  const selectedHost = $derived(findHostInGroups(view.groups, selectedAlias));

  function select(alias) {
    selectedAlias = alias;
  }
</script>

<div class="columns">
  <div class="left">
    <MountedSection hosts={mounted}>
      {#each mounted as host (host.alias)}
        <HostListItem {host} selected={sameAlias(host.alias, selectedAlias)} {actions} onSelect={select} />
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
      <HostPanel host={selectedHost} groups={namedGroups} {disabled} {actions} {buttonStyle} {api} {onRefresh} />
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
