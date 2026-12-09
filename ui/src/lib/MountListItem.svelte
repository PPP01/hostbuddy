<script>
  import { ACTIONS } from './viewModel.js';
  import { KIND, labelParts } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import Button from './parts/Button.svelte';
  import Icon from './parts/Icon.svelte';
  import StatusIcon from './parts/StatusIcon.svelte';
  import ErrorMark from './parts/ErrorMark.svelte';

  // Seitenleistenzeile der Spaltenansicht für alle Arten; Aktionen laufen am target (eine Teilmount-Zeile mit
  // target.path). handle: Ziehgriff der sortierbaren Zone; menuExtra: weitere Menüpunkte (Verlauf).
  // mark: 'selected' (angeklickt), 'related' (gleicher Server wie die Auswahl) oder null.
  // pinMark: false blendet das Pinned-Kennzeichen aus, wo es nichts unterscheidet (Reiter »Pinned«).
  let { target, mark = null, actions, onSelect, handle, menuExtra = [], pinMark = true } = $props();

  const st = $derived(actions.stateFor(target.alias));
  const parts = $derived(labelParts(target));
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
  class:has-quick={!!target.toggle}
  oncontextmenu={(e) => openContextMenu(e, actions.menuFor(target, menuExtra))}
>
  {@render handle?.()}
  <button type="button" class="select" aria-current={mark === 'selected' ? 'true' : undefined} onclick={() => onSelect(target)}>
    <StatusIcon {target} />
    <!-- Name wie in der Eingehängt-Leiste: Server, dahinter gedämpft Pfad bzw. Freigabe -->
    <span class="alias"
      >{parts.name}{#if parts.sub}{' '}<span class="sub" class:mono={target.kind === KIND.SSH_FOLDER}>{parts.sub}</span>{/if}</span
    >
    <!-- Kennzeichen rechts: Pinned, Fehler (beim Login und bei Zugriff zeigt das Symbol selbst) -->
    {#if pinMark && target.pinned}<span class="pin"><Icon name="pinned" size={16} filled label="Pinned" /></span>{/if}
    <ErrorMark text={error?.text} />
  </button>
  {#if target.toggle}
    <!-- Schnellaktion: sichtbar beim Überfahren, bei Fokus in der Zeile und an der ausgewählten Zeile (bleibt per Tab erreichbar) -->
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

  /* Verwandte Zeile (gleicher Server): dünner Akzentrahmen rundum; die angeklickte trägt die Akzentfläche.
     1 px statt 2 px, damit er sich vom Tastatur-Fokusring (.select:focus-visible) unterscheidet. */
  .item.related {
    box-shadow: inset 0 0 0 1px var(--akzent);
  }

  /* Ausgewählt wie AuswahlA (.row.sel): nur die Akzentfläche, die Schrift bleibt. */
  .item.selected {
    background: var(--akzentflaeche);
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

  /* Füllt die Zeile: die Kennzeichen stehen rechts. */
  .alias {
    flex: 1;
    min-width: 0;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sub {
    color: var(--gedaempft);
  }

  .mono {
    font-family: var(--font-mono);
    font-size: 12.5px;
  }

  .pin {
    display: inline-flex;
    color: var(--akzenttext);
  }

  /* Die Schnellaktion steht rechts in der Zeile und erscheint erst bei Überfahren, Tastaturfokus (:focus-visible)
     oder Auswahl; laufende Aktionen lassen sie stehen. opacity statt visibility, damit sie per Tab erreichbar bleibt. */
  .quick {
    position: absolute;
    right: 6px;
    top: 50%;
    transform: translateY(-50%);
    opacity: 0;
    pointer-events: none;
  }

  .item:hover .quick,
  .item:has(:global(:focus-visible)) .quick,
  .item.selected .quick,
  .item.busy .quick {
    opacity: 1;
    pointer-events: auto;
  }

  /* Solange sie sichtbar ist, hält die Zeile ihr den Platz frei (28 px Knopf + Abstand): Pinned- und Fehlerzeichen
     rücken nach links, ein langer Name wird früher gekürzt, statt darunter zu laufen. */
  .item.has-quick:hover .select,
  .item.has-quick:has(:global(:focus-visible)) .select,
  .item.has-quick.selected .select,
  .item.has-quick.busy .select {
    padding-right: 34px;
  }
</style>
