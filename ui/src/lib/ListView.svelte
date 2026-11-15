<script>
  import { mountedHosts } from './viewModel.js';
  import MountedSection from './MountedSection.svelte';
  import SortableLayout from './SortableLayout.svelte';
  import HostLine from './HostLine.svelte';

  let { view, actions, buttonStyle = 'both', disabled = false, editMode = false, api, onRefresh, onError } = $props();

  const mounted = $derived(mountedHosts(view.groups));
</script>

<div class="list">
  <MountedSection hosts={mounted}>
    {#each mounted as host (host.alias)}
      <HostLine {host} {disabled} {actions} {buttonStyle} {api} />
    {/each}
  </MountedSection>

  <SortableLayout {view} {editMode} {disabled} {api} {onRefresh} {onError}>
    {#snippet row(host, handle)}
      <HostLine {host} {handle} {disabled} {actions} {buttonStyle} {api} />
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
