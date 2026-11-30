<script>
  import { pathActions } from './viewModel.js';
  import ActionButton from './ActionButton.svelte';

  let { host, path, actions, buttonStyle = 'both' } = $props();

  const busy = $derived(actions.stateFor(host.alias).busy);
</script>

<div class="path-actions">
  {#each pathActions(host, path) as action (action)}
    <ActionButton {action} {buttonStyle} detail={path} primary={action === 'mount'} disabled={busy} onclick={() => actions.run(host.alias, action, { path })} />
  {/each}
</div>

<style>
  .path-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
  }
</style>
