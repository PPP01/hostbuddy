<script>
  import { mountedHosts } from './viewModel.js';
  import MountedSection from './MountedSection.svelte';
  import GroupBlock from './GroupBlock.svelte';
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

  {#each view.groups as group, i (group.name)}
    <GroupBlock {group} index={i} namedCount={namedGroups.length} {disabled} {editMode} {api} {onRefresh} {onError}>
      {#each group.hosts as host (host.alias)}
        <HostLine {host} groups={namedGroups} {disabled} {actions} {buttonStyle} {api} {onRefresh} />
      {/each}
    </GroupBlock>
  {/each}
</div>

<style>
  .list {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }
</style>
