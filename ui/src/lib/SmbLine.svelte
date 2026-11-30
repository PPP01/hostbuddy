<script>
  import { endpointLabel, targetMenuItems } from './viewModel.js';
  import { mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import HostActions from './HostActions.svelte';
  import StatusDot from './parts/StatusDot.svelte';
  import PersistMark from './parts/PersistMark.svelte';

  let { host, actions, buttonStyle = 'both', handle, menuExtra = [] } = $props();

  const target = $derived(mountTarget(host));

  function hostMenu(event) {
    openContextMenu(event, targetMenuItems(target, (key, opts) => actions.runFor(host, key, opts), { extra: menuExtra }));
  }
</script>

<div class="line">
  <!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="main" oncontextmenu={hostMenu}>
    {@render handle?.()}
    <StatusDot mounted={host.mounted} />
    <strong class="alias">{target.label}</strong>
    {#if host.persistent}<PersistMark />{/if}
    <span class="endpoint">{endpointLabel(host)}</span>
    <HostActions {host} {actions} {buttonStyle} />
  </div>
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
</style>
