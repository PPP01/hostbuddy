<script>
  import { ACTIONS, targetMenuItems } from './viewModel.js';
  import { KIND, mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import SmbIcon from './SmbIcon.svelte';
  import StatusDot from './parts/StatusDot.svelte';
  import PersistMark from './parts/PersistMark.svelte';
  import ErrorMark from './parts/ErrorMark.svelte';

  let { host, selected = false, actions, onSelect, handle, menuExtra = [] } = $props();

  const target = $derived(mountTarget(host));
  const smbServer = $derived(target.kind === KIND.SMB_SERVER);
  const st = $derived(actions.stateFor(host.alias));
  const error = $derived(actions.visibleError(target));
  const toggleAction = $derived(host.mounted ? 'unmount' : 'mount');
  const toggleDef = $derived(ACTIONS[toggleAction]);

  function toggle() {
    onSelect(host.alias);
    actions.run(host.alias, toggleAction);
  }

  function hostMenu(event) {
    openContextMenu(event, targetMenuItems(target, (key, opts) => actions.runFor(host, key, opts), { extra: menuExtra }));
  }
</script>

<!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="item" class:selected oncontextmenu={hostMenu}>
  {@render handle?.()}
  <button type="button" class="select" aria-current={selected ? 'true' : undefined} onclick={() => onSelect(host.alias)}>
    <StatusDot mounted={host.mounted} />
    {#if target.icon === 'smb'}<SmbIcon decorative />{/if}
    <span class="alias">{target.label}</span>
    {#if host.persistent}<PersistMark />{/if}
    <ErrorMark text={error?.text} />
  </button>
  {#if !smbServer}
  <button
    type="button"
    class="toggle"
    title={`${target.label}: ${toggleDef.title}`}
    aria-label={`${target.label}: ${toggleDef.title}`}
    disabled={st.busy}
    onclick={toggle}
  >
    <span aria-hidden="true">{toggleDef.icon}</span>
  </button>
  {/if}
</div>

<style>
  .item {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--card);
    padding-right: 0.3rem;
  }

  .item.selected {
    border-color: var(--accent);
    box-shadow: inset 3px 0 0 var(--accent);
  }

  .select {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.45rem 0.6rem;
    border: 0;
    background: transparent;
    color: var(--fg);
    cursor: pointer;
    text-align: left;
    font: inherit;
  }

  .alias {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .toggle {
    padding: 0.2rem 0.45rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
  }

  .toggle:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
</style>
