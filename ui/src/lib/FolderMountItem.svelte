<script>
  import { ACTIONS, actionMenuItems, folderErrorApplies } from './viewModel.js';
  import { openContextMenu } from './contextMenu.svelte.js';

  // Ein eingehängter Ordner (Teilmount) im Bereich »Eingehängt«: Aktionen laufen mit Host-Alias plus path.
  let { host, selected = false, actions, onSelect } = $props();

  const st = $derived(actions.stateFor(host.alias));
  const unmountDef = ACTIONS.unmount;

  function unmount() {
    onSelect?.(host.alias);
    actions.run(host.alias, 'unmount', { path: host.path });
  }

  function togglePersistent() {
    actions.run(host.alias, 'persist', { path: host.path, persistent: !host.persistent, mounted: true });
  }

  function menu(event) {
    openContextMenu(event, [
      ...actionMenuItems(['unmount'], (key) => actions.run(host.alias, key, { path: host.path })),
      { label: host.persistent ? '⚓ Nicht mehr dauerhaft' : '⚓ Dauerhaft einhängen', onSelect: togglePersistent }
    ]);
  }
</script>

<!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="item" class:selected oncontextmenu={menu}>
  <button type="button" class="select" aria-current={selected ? 'true' : undefined} onclick={() => onSelect?.(host.alias)}>
    <span class="dot" title="Eingehängt"></span>
    <span class="alias">{host.title}</span>
    {#if host.persistent}<span class="persist-mark" role="img" title="Wird bei der Anmeldung eingehängt" aria-label="dauerhaft">⚓&#xFE0E;</span>{/if}
    {#if folderErrorApplies(host.path, st)}
      <span class="err-mark" title={st.error} role="img" aria-label={`Fehler: ${st.error}`}>!</span>
    {/if}
  </button>
  <button
    type="button"
    class="toggle"
    title={`${host.title}: ${unmountDef.title}`}
    aria-label={`${host.title}: ${unmountDef.title}`}
    disabled={st.busy}
    onclick={unmount}
  >
    <span aria-hidden="true">{unmountDef.icon}</span>
  </button>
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
    background: var(--ok);
    flex-shrink: 0;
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
