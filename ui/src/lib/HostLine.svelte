<script>
  import { endpointLabel } from './viewModel.js';
  import HostActions from './HostActions.svelte';
  import HostDetails from './HostDetails.svelte';

  let { host, groups, disabled = false, actions, buttonStyle = 'both', api, onRefresh } = $props();

  let detailsOpen = $state(false);
</script>

<div class="line">
  <div class="main">
    <span class="dot" class:mounted={host.mounted} title={host.mounted ? 'Eingehängt' : 'Nicht eingehängt'}></span>
    <strong class="alias">{host.alias}</strong>
    <span class="endpoint">{endpointLabel(host)}</span>
    <HostActions {host} {actions} {buttonStyle} />
    <button
      type="button"
      class="gear"
      title={`Einstellungen von ${host.alias}`}
      aria-label={`Einstellungen von ${host.alias}`}
      aria-expanded={detailsOpen}
      onclick={() => (detailsOpen = !detailsOpen)}
    >
      ⚙
    </button>
  </div>
  {#if detailsOpen}
    <HostDetails {host} groupName={host.group} {groups} {disabled} {api} {onRefresh} />
  {/if}
</div>

<style>
  .line {
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--card);
  }

  .main {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem;
    padding: 0.45rem 0.75rem;
  }

  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--muted);
    flex-shrink: 0;
  }

  .dot.mounted {
    background: var(--ok);
  }

  .alias {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .endpoint {
    color: var(--muted);
    font-size: 0.9rem;
    font-family: monospace;
  }

  .main :global(.host-actions) {
    margin-left: auto;
  }

  .gear {
    padding: 0.3rem 0.5rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
  }
</style>
