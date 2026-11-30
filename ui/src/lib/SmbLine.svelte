<script>
  import { endpointLabel, targetMenuItems } from './viewModel.js';
  import { mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import HostActions from './HostActions.svelte';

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
    <span class="dot" class:mounted={host.mounted} title={host.mounted ? 'Eingehängt' : 'Nicht eingehängt'}></span>
    <strong class="alias">{target.label}</strong>
    {#if host.persistent}<span class="persist-mark" role="img" title="Wird bei der Anmeldung eingehängt" aria-label="dauerhaft">⚓&#xFE0E;</span>{/if}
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

  .persist-mark {
    color: var(--accent);
    font-size: 0.9rem;
    flex-shrink: 0;
  }
</style>
