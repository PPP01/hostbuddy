<script>
  import { ACTIONS, targetMenuItems } from './viewModel.js';
  import { KIND, mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import SmbIcon from './SmbIcon.svelte';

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
    <span class="dot" class:mounted={host.mounted} title={host.mounted ? 'Eingehängt' : 'Nicht eingehängt'}></span>
    {#if target.icon === 'smb'}<SmbIcon decorative />{/if}
    <span class="alias">{target.label}</span>
    {#if host.persistent}<span class="persist-mark" role="img" title="Wird bei der Anmeldung eingehängt" aria-label="dauerhaft">⚓&#xFE0E;</span>{/if}
    {#if error}
      <span class="err-mark" title={error.text} role="img" aria-label={`Fehler: ${error.text}`}>!</span>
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
