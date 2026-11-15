<script>
  import { mountedHosts } from './viewModel.js';
  import MountedSection from './MountedSection.svelte';
  import SortableLayout from './SortableLayout.svelte';
  import HostLine from './HostLine.svelte';

  let { view, actions, buttonStyle = 'both', disabled = false, editMode = false, api, onRefresh, onError } = $props();

  const namedGroups = $derived(view.groups.filter((g) => g.name !== '').map((g) => g.name));
  const mounted = $derived(mountedHosts(view.groups));
</script>

<div class="list">
  <MountedSection hosts={mounted}>
    {#each mounted as host (host.alias)}
      <HostLine {host} groups={namedGroups} {disabled} {actions} {buttonStyle} {api} {onRefresh} />
    {/each}
  </MountedSection>

  <SortableLayout {view} {editMode} {disabled} {api} {onRefresh} {onError}>
    {#snippet row(host, handle)}
      <HostLine {host} {handle} groups={namedGroups} {disabled} {actions} {buttonStyle} {api} {onRefresh} />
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
