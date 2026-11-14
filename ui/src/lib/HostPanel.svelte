<script>
  import { endpointLabel } from './viewModel.js';
  import HostActions from './HostActions.svelte';
  import HostDetails from './HostDetails.svelte';

  let { host, groups, disabled = false, actions, buttonStyle = 'both', api, onRefresh } = $props();
</script>

<div class="panel">
  <h2>
    <span class="dot" class:mounted={host.mounted} title={host.mounted ? 'Eingehängt' : 'Nicht eingehängt'}></span>
    {host.alias}
  </h2>
  <p class="endpoint">{endpointLabel(host)}</p>
  {#if host.mounted}
    <p class="mountpoint">Eingehängt unter <code>{host.mountpoint}</code></p>
  {/if}
  <div class="actions">
    <HostActions {host} {actions} {buttonStyle} />
  </div>
  <HostDetails {host} groupName={host.group} {groups} {disabled} {api} {onRefresh} />
</div>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    padding: 1rem;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--card);
  }

  h2 {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
    font-size: 1.2rem;
    overflow-wrap: anywhere;
  }

  .dot {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--muted);
    flex-shrink: 0;
  }

  .dot.mounted {
    background: var(--ok);
  }

  p {
    margin: 0;
  }

  .endpoint {
    color: var(--muted);
    font-family: monospace;
  }

  .mountpoint {
    font-size: 0.9rem;
  }

  .actions :global(.host-actions) {
    align-items: flex-start;
  }

  .actions :global(.buttons) {
    justify-content: flex-start;
  }
</style>
