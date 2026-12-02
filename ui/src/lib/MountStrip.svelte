<script>
  import { rowTarget, selectionMark } from './viewModel.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import Button from './parts/Button.svelte';
  import StatusDot from './parts/StatusDot.svelte';
  import ErrorMark from './parts/ErrorMark.svelte';

  // Leiste »Eingehängt« über den Spalten: ein Chip je Eintrag aus mountedItems (Zeilen { key, host, path }).
  // Klick wählt aus, der Knopf hängt aus, Rechtsklick öffnet das Menü des Ziels.
  let { items, actions, selection = null, onSelect } = $props();

  // Wie die Schnellaktion der Seitenleiste: erst auswählen, damit ein Fehler samt »Erneut versuchen« und
  // »Trotzdem lösen« gleich in der Detailansicht steht.
  function unmount(target) {
    onSelect(target);
    actions.runAt(target, 'unmount');
  }

  const chips = $derived(items.map((row) => ({ key: row.key, target: rowTarget(row) })));

  // Teile (Ordner, Freigabe) als »Server Pfad«; bei SMB ohne das führende »/« der Freigabe.
  function chipParts(target) {
    if (!target.parent) return { name: target.label, sub: '' };
    const sub = target.icon === 'smb' ? target.subPath.replace(/^\//, '') : target.subPath;
    return { name: target.parent.label, sub };
  }
</script>

<div class="strip" role="group" aria-label="Eingehängt">
  <span class="lbl">Eingehängt</span>
  {#each chips as { key, target } (key)}
    {@const parts = chipParts(target)}
    {@const text = parts.sub ? `${parts.name} ${parts.sub}` : parts.name}
    {@const busy = actions.stateFor(target.alias).busy}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <span
      class="chip"
      class:selected={selectionMark(target, selection) === 'selected'}
      oncontextmenu={(e) => openContextMenu(e, actions.menuFor(target))}
    >
      <button
        type="button"
        class="pick"
        aria-current={selectionMark(target, selection) === 'selected' ? 'true' : undefined}
        onclick={() => onSelect(target)}
      >
        <StatusDot mounted={target.mounted} partial={target.partial} />
        <span class="name">{parts.name}{#if parts.sub}{" "}<span class="sub">{parts.sub}</span>{/if}</span>
        <ErrorMark text={actions.visibleError(target)?.text} />
      </button>
      <Button
        iconOnly
        size="sm"
        variant="ghost"
        icon="unmount"
        label={`${text} aushängen`}
        title={`${text} aushängen`}
        disabled={busy}
        onclick={() => unmount(target)}
      />
    </span>
  {:else}
    <span class="none">Nichts eingehängt</span>
  {/each}
</div>

<style>
  .strip {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 16px;
    border-top: 1px solid var(--linie);
    border-bottom: 1px solid var(--linie);
    background: var(--flaeche);
    overflow-x: auto;
  }

  .lbl {
    margin-right: 4px;
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--gedaempft);
    white-space: nowrap;
  }

  .chip {
    display: inline-flex;
    align-items: center;
    flex: none;
    gap: 2px;
    height: 30px;
    padding-right: 3px;
    border-radius: 999px;
    border: 1px solid var(--linie);
    background: var(--flaeche-2);
    font-size: 13px;
    white-space: nowrap;
  }

  .chip.selected {
    background: var(--akzentflaeche);
    border-color: var(--akzent);
    color: var(--akzenttext);
  }

  .pick {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 100%;
    padding: 0 4px 0 10px;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .sub {
    color: var(--gedaempft);
  }

  .chip :global(.btn.sm.icon-only) {
    width: 24px;
    height: 24px;
    border-radius: 50%;
  }

  .none {
    font-size: 13px;
    color: var(--gedaempft);
    white-space: nowrap;
  }
</style>
