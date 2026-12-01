<script>
  import { ACTIONS } from './viewModel.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import SmbIcon from './SmbIcon.svelte';
  import StatusDot from './parts/StatusDot.svelte';
  import PersistMark from './parts/PersistMark.svelte';
  import ErrorMark from './parts/ErrorMark.svelte';

  // Seitenleistenzeile der Spaltenansicht für alle Arten; Aktionen laufen am target (eine Teilmount-Zeile mit
  // target.path). handle: Ziehgriff der sortierbaren Zone; menuExtra: weitere Menüpunkte (Verlauf).
  // mark: 'selected' (angeklickt), 'related' (gleicher Server wie die Auswahl) oder null.
  let { target, mark = null, actions, onSelect, handle, menuExtra = [] } = $props();

  const st = $derived(actions.stateFor(target.alias));
  const error = $derived(actions.visibleError(target));

  function toggle() {
    onSelect(target);
    actions.runAt(target, target.toggle);
  }
</script>

<!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="item"
  class:selected={mark === 'selected'}
  class:related={mark === 'related'}
  oncontextmenu={(e) => openContextMenu(e, actions.menuFor(target, menuExtra))}
>
  {@render handle?.()}
  <button type="button" class="select" aria-current={mark === 'selected' ? 'true' : undefined} onclick={() => onSelect(target)}>
    <StatusDot mounted={target.mounted} partial={target.partial} />
    {#if target.icon === 'smb'}<SmbIcon decorative />{/if}
    <span class="alias">{target.label}</span>
    <ErrorMark text={error?.text} />
    {#if target.persistent}<PersistMark />{/if}
  </button>
  {#if target.toggle}
    <button
      type="button"
      class="toggle"
      title={`${target.label}: ${ACTIONS[target.toggle].title}`}
      aria-label={`${target.label}: ${ACTIONS[target.toggle].title}`}
      disabled={st.busy}
      onclick={toggle}
    >
      <span aria-hidden="true">{ACTIONS[target.toggle].icon}</span>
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

  /* Verwandte Zeile (gleicher Server): nur der Balken, der Rand färbt sich allein bei der angeklickten. */
  .item.related {
    box-shadow: inset 3px 0 0 var(--accent);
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

  /* Füllt die Zeile: Fehlermarke und Anker stehen rechts, der Anker direkt vor dem Knopf. */
  .alias {
    flex: 1;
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
