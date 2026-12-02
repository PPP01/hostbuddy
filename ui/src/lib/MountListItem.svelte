<script>
  import { ACTIONS } from './viewModel.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import Button from './parts/Button.svelte';
  import Icon from './parts/Icon.svelte';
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
  class:busy={st.busy}
  oncontextmenu={(e) => openContextMenu(e, actions.menuFor(target, menuExtra))}
>
  {@render handle?.()}
  <button type="button" class="select" aria-current={mark === 'selected' ? 'true' : undefined} onclick={() => onSelect(target)}>
    <StatusDot mounted={target.mounted} partial={target.partial} />
    {#if target.icon === 'smb'}<span class="kind"><Icon name="smb" size={16} /></span>{/if}
    <span class="alias">{target.label}</span>
    <!-- Kennzeichen rechts: Pinned, beim Login, Fehler -->
    {#if target.pinned}<span class="pin"><Icon name="pinned" size={16} filled label="Pinned" /></span>{/if}
    {#if target.persistent}<PersistMark />{/if}
    <ErrorMark text={error?.text} />
  </button>
  {#if target.toggle}
    <!-- Schnellaktion: sichtbar beim Überfahren und bei Tastaturfokus in der Zeile (bleibt dabei erreichbar) -->
    <span class="quick">
      <Button
        size="sm"
        iconOnly
        icon={ACTIONS[target.toggle].icon}
        label={`${target.label}: ${ACTIONS[target.toggle].title}`}
        title={`${target.label}: ${ACTIONS[target.toggle].title}`}
        disabled={st.busy}
        onclick={toggle}
      />
    </span>
  {/if}
</div>

<style>
  .item {
    position: relative;
    display: flex;
    align-items: center;
    gap: 4px;
    height: 38px;
    padding: 0 6px 0 4px;
    border-radius: 8px;
    color: var(--text);
  }

  .item:hover {
    background: var(--flaeche-2);
  }

  /* Verwandte Zeile (gleicher Server): schmaler Akzentbalken; die angeklickte trägt die Akzentfläche. */
  .item.related {
    box-shadow: inset 3px 0 0 var(--akzent);
  }

  .item.selected {
    background: var(--akzentflaeche);
    color: var(--akzenttext);
  }

  .select {
    flex: 1;
    min-width: 0;
    align-self: stretch;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 0 0 6px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: inherit;
    cursor: pointer;
    text-align: left;
    font: inherit;
  }

  .select:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: -2px;
  }

  .kind {
    display: inline-flex;
    color: var(--gedaempft);
  }

  /* Füllt die Zeile: die Kennzeichen stehen rechts. */
  .alias {
    flex: 1;
    min-width: 0;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pin {
    display: inline-flex;
    color: var(--akzenttext);
  }

  /* Die Schnellaktion liegt über den Kennzeichen und erscheint erst bei Überfahren oder Fokus; laufende
     Aktionen lassen sie stehen. opacity statt visibility, damit sie per Tab erreichbar bleibt. */
  .quick {
    position: absolute;
    right: 6px;
    top: 50%;
    transform: translateY(-50%);
    opacity: 0;
    pointer-events: none;
  }

  .item:hover .quick,
  .item:focus-within .quick,
  .item.busy .quick {
    opacity: 1;
    pointer-events: auto;
  }
</style>
