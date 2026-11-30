<script>
  import { ACTIONS, actionMenuItems, failureApplies, hostActions, pinMenuItem, persistMenuItem } from './viewModel.js';
  import { KIND, kindOf } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import SmbIcon from './SmbIcon.svelte';

  let { host, label, selected = false, actions, onSelect, handle, menuExtra = [] } = $props();

  const smbServer = $derived(kindOf(host) === KIND.SMB_SERVER);
  const st = $derived(actions.stateFor(host.alias));
  const hasError = $derived(st.error !== '' && failureApplies(host, st));

  $effect(() => {
    if (!failureApplies(host, st) && !st.busy && st.failedAction !== '') actions.clear(host.alias);
  });
  const toggleAction = $derived(host.mounted ? 'unmount' : 'mount');
  const toggleDef = $derived(ACTIONS[toggleAction]);

  function toggle() {
    onSelect(host.alias);
    actions.run(host.alias, toggleAction);
  }

  function hostMenu(event) {
    openContextMenu(event, [
      ...actionMenuItems(hostActions(host), (key) => actions.runFor(host, key)),
      pinMenuItem(host, () => actions.run(host.alias, 'pin', { pinned: !host.pinned })),
      persistMenuItem(host, () => actions.run(host.alias, 'persist', { persistent: !host.persistent, mounted: host.mounted })),
      ...menuExtra
    ].filter(Boolean));
  }
</script>

<!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="item" class:selected oncontextmenu={hostMenu}>
  {@render handle?.()}
  <button type="button" class="select" aria-current={selected ? 'true' : undefined} onclick={() => onSelect(host.alias)}>
    <span class="dot" class:mounted={host.mounted} title={host.mounted ? 'Eingehängt' : 'Nicht eingehängt'}></span>
    {#if smbServer || kindOf(host) === KIND.SMB_SHARE}<SmbIcon decorative />{/if}
    <span class="alias">{label ?? (smbServer ? (host.title ?? host.host) : host.alias)}</span>
    {#if host.persistent}<span class="persist-mark" role="img" title="Wird bei der Anmeldung eingehängt" aria-label="dauerhaft">⚓&#xFE0E;</span>{/if}
    {#if hasError}
      <span class="err-mark" title={st.error} role="img" aria-label={`Fehler: ${st.error}`}>!</span>
    {/if}
  </button>
  {#if !smbServer}
  <button
    type="button"
    class="toggle"
    title={`${host.alias}: ${toggleDef.title}`}
    aria-label={`${host.alias}: ${toggleDef.title}`}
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

  .err-mark {
    padding: 0 0.4rem;
    border-radius: 999px;
    background: var(--err-bg);
    color: var(--err-fg);
    font-weight: 700;
    font-size: 0.8rem;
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

  .persist-mark {
    color: var(--accent);
    font-size: 0.9rem;
    flex-shrink: 0;
  }
</style>
