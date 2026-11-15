<script module>
  import { setAriaStrings } from 'svelte-dnd-action';

  // Screenreader-Texte der Bibliothek auf Deutsch (gilt global, einmal beim Laden des Moduls).
  const INSTRUCTIONS = {
    space: 'Mit Tab zu einem Ziehgriff wechseln und mit der Leertaste aufnehmen.',
    enter: 'Mit Tab zu einem Ziehgriff wechseln und mit Enter aufnehmen.',
    space_or_enter: 'Mit Tab zu einem Ziehgriff wechseln und mit Leertaste oder Enter aufnehmen.'
  };

  setAriaStrings({
    dragStarted: ({ itemLabel, zoneLabel, canMoveBetweenZones }) =>
      `${itemLabel} aufgenommen. Mit den Pfeiltasten innerhalb von »${zoneLabel}« verschieben` +
      (canMoveBetweenZones ? ', mit Tab in eine andere Gruppe wechseln' : '') +
      '. Leertaste oder Enter legt ab, Escape bricht ab.',
    movedToPosition: ({ itemLabel, zoneLabel, position, count }) =>
      `${itemLabel} auf Position ${position} von ${count} in »${zoneLabel}« verschoben`,
    movedToZoneEnd: ({ itemLabel, zoneLabel }) => `${itemLabel} an das Ende von »${zoneLabel}« verschoben`,
    movedToZoneStart: ({ itemLabel, zoneLabel }) => `${itemLabel} an den Anfang von »${zoneLabel}« verschoben`,
    dropped: ({ itemLabel }) => `Ziehen von ${itemLabel} beendet`,
    zoneActiveInstruction: ({ keyboardDragTrigger }) =>
      Object.hasOwn(INSTRUCTIONS, keyboardDragTrigger) ? INSTRUCTIONS[keyboardDragTrigger] : INSTRUCTIONS.space_or_enter,
    zoneDragDisabledInstruction: 'Diese Liste lässt sich gerade nicht sortieren.'
  });
</script>

<script>
  import { tick } from 'svelte';
  import { flip } from 'svelte/animate';
  import {
    dragHandleZone,
    dragHandle,
    SOURCES,
    TRIGGERS,
    SHADOW_ITEM_MARKER_PROPERTY_NAME,
    SHADOW_PLACEHOLDER_ITEM_ID
  } from 'svelte-dnd-action';
  import { HOST_ZONE, layoutFromGroups, layoutRequest, sameLayout } from './viewModel.js';
  import GroupBlock from './GroupBlock.svelte';

  let { view, editMode = false, disabled = false, api, onRefresh, onError, row } = $props();

  const FLIP_MS = 150;

  // Lokale Kopie der Anordnung; die Bibliothek verlangt, dass jede Zone ihre Items aus consider/finalize übernimmt.
  let layout = $state([]);
  let dragging = $state(false);
  // Ausstehende Speicherungen; sinkt erst nach dem abschließenden Neuladen.
  let pending = $state(0);

  // Zuletzt eingereihte Anordnung (nur IDs). Verglichen wird gegen sie, nicht gegen die bestätigte:
  // A→B und sofort B→A geht so nicht verloren, solange die erste Speicherung noch läuft.
  let lastEnqueued = [];
  let generation = 0;
  let chain = Promise.resolve();
  let refreshDue = false; // seit dem letzten Neuladen wurde gespeichert

  // Zustand eines Ziehvorgangs (nicht reaktiv).
  let dragStart = null; // Anordnung vor dem Aufnehmen, für Escape
  let keyboardDrag = false;
  let dropKey = false; // Tastatur: Leertaste/Enter auf dem Server legt ab, alles andere bricht ab
  let cancelledByEscape = false;
  let cancelled = false;
  let endScheduled = false;
  let focusGripId = null;

  $effect(() => {
    const fresh = layoutFromGroups(view.groups, { includeUngrouped: editMode });
    // Ohne Bearbeiten-Modus gibt es keine Zonen mehr; ein hängender Ziehvorgang darf die Anzeige nicht einfrieren.
    if (!editMode && dragging) resetDrag();
    if (dragging || pending > 0) return;
    layout = fresh;
    lastEnqueued = idsOf(fresh);
  });

  function isPlaceholder(item) {
    return item.id === SHADOW_PLACEHOLDER_ITEM_ID || Boolean(item[SHADOW_ITEM_MARKER_PROPERTY_NAME]);
  }

  // Reine ID-Kopie ohne Platzhalter: Grundlage für Vergleich und Anfrage.
  function idsOf(groups) {
    return groups.map((g) => ({
      id: g.id,
      name: g.name,
      hosts: g.hosts.filter((h) => !isPlaceholder(h)).map((h) => ({ id: h.id }))
    }));
  }

  function resetDrag() {
    dragging = false;
    dragStart = null;
    keyboardDrag = false;
    dropKey = false;
    cancelledByEscape = false;
    cancelled = false;
    focusGripId = null;
  }

  function setItems(groupId, items) {
    const entry = layout.find((g) => g.id === groupId);
    if (entry) entry.hosts = items;
  }

  function startDrag(source) {
    if (!dragging) {
      dragStart = layout.map((g) => ({ ...g, hosts: [...g.hosts] }));
      cancelled = false;
      dragging = true;
    }
    if (source === SOURCES.KEYBOARD) {
      keyboardDrag = true;
      dropKey = false;
      cancelledByEscape = false;
    }
  }

  function onConsider(groupId, e) {
    const { items, info } = e.detail;
    if (info.trigger === TRIGGERS.DRAG_STARTED) startDrag(info.source);
    setItems(groupId, items);
    // Tastatur: Ende des Ziehens (Leertaste/Enter, Escape, Klick daneben) kommt als consider mit DRAG_STOPPED.
    if (info.source === SOURCES.KEYBOARD && info.trigger === TRIGGERS.DRAG_STOPPED && keyboardDrag) {
      keyboardDrag = false;
      cancelled = !dropKey;
      focusGripId = dropKey || cancelledByEscape ? info.id : null;
      dropKey = false;
      cancelledByEscape = false;
      scheduleEnd();
    }
  }

  function onFinalize(groupId, e) {
    const { items, info } = e.detail;
    setItems(groupId, items);
    // Maus/Touch: ein Ablegen zwischen zwei Zonen löst zwei finalize aus (Ziel- und Quellzone),
    // beide synchron nacheinander. Gespeichert wird einmal danach.
    // Tastatur: finalize ist ein Zwischenschritt (Pfeiltaste, Tab) und speichert nichts.
    if (info.source === SOURCES.POINTER) scheduleEnd();
  }

  function scheduleEnd() {
    if (endScheduled) return;
    endScheduled = true;
    queueMicrotask(finishDrag);
  }

  function finishDrag() {
    endScheduled = false;
    if (!dragging) return;
    const restore = cancelled ? dragStart : null;
    const gripId = focusGripId;
    dragStart = null;
    cancelled = false;
    focusGripId = null;
    if (restore) {
      layout = restore;
    } else {
      save();
    }
    // Im selben synchronen Schritt wie `pending++` in save(): das $effect sieht nie »nicht ziehen, nichts ausstehend«
    // mit einer noch nicht eingereihten Ablage.
    dragging = false;
    if (gripId) focusGrip(gripId);
  }

  async function focusGrip(id) {
    await tick();
    for (const el of document.querySelectorAll('[data-grip]')) {
      if (el instanceof HTMLElement && el.dataset.grip === id) {
        el.focus();
        return;
      }
    }
  }

  function save() {
    const current = idsOf(layout);
    if (sameLayout(current, lastEnqueued)) return;
    lastEnqueued = current;
    enqueue(current);
  }

  async function refreshQuietly() {
    try {
      await onRefresh();
    } catch {
      // Ein fehlgeschlagenes Neuladen meldet App selbst.
    }
  }

  function resetToServer() {
    const fresh = layoutFromGroups(view.groups, { includeUngrouped: editMode });
    lastEnqueued = idsOf(fresh);
    if (!dragging) layout = fresh;
  }

  // Speicherungen laufen nacheinander; ein Fehler blockiert folgende nicht. Nach einem Fehler sind die
  // davor eingereihten Snapshots veraltet und werden übersprungen (Zähler `generation`).
  function enqueue(snapshot) {
    const gen = generation;
    pending++;
    chain = chain.then(async () => {
      if (gen === generation) {
        try {
          await api.setLayout(layoutRequest(snapshot));
          refreshDue = true;
        } catch (err) {
          generation++;
          // Erst neu laden, dann melden: ein gelungenes Neuladen leert die Fehlermeldung in App.
          await refreshQuietly();
          refreshDue = false;
          resetToServer();
          onError(err?.message || 'Die Anordnung konnte nicht gespeichert werden.');
        }
      }
      if (pending === 1 && refreshDue) {
        await refreshQuietly();
        refreshDue = false;
      }
      pending--;
    });
  }

  function onWindowKeydown(e) {
    if (!dragging) return;
    if (e.key === 'Escape') {
      if (keyboardDrag) {
        // Die Bibliothek beendet das Ziehen selbst (DRAG_STOPPED); ohne dropKey wird wiederhergestellt.
        dropKey = false;
        cancelledByEscape = true;
      } else {
        // Maus/Touch: Die Bibliothek kennt kein Escape. Abbruch merken und die Ablage auslösen,
        // finishDrag stellt dann den Stand vor dem Aufnehmen wieder her.
        cancelled = true;
        window.dispatchEvent(new MouseEvent('mouseup'));
      }
      return;
    }
    if (
      keyboardDrag &&
      (e.key === ' ' || e.key === 'Enter') &&
      e.target instanceof Element &&
      (e.target.hasAttribute('data-sortable-item') || e.target.hasAttribute('data-grip'))
    ) {
      dropKey = true;
      cancelledByEscape = false;
    }
  }
</script>

<svelte:window onkeydowncapture={onWindowKeydown} />

{#each layout as group (group.id)}
  <GroupBlock {group} {disabled} {editMode} {api} {onRefresh} {onError}>
    {#if editMode}
      <div
        class="zone"
        aria-label={group.name || 'Ohne Gruppe'}
        use:dragHandleZone={{
          items: group.hosts,
          type: HOST_ZONE,
          flipDurationMs: FLIP_MS,
          dragDisabled: disabled,
          dropTargetStyle: {},
          dropTargetClasses: ['drop-target']
        }}
        onconsider={(e) => onConsider(group.id, e)}
        onfinalize={(e) => onFinalize(group.id, e)}
      >
        {#each group.hosts as item (item.id)}
          <div class="sortable-item" data-sortable-item aria-label={item.host.alias} animate:flip={{ duration: FLIP_MS }}>
            {#snippet grip()}
              <span
                class="grip"
                data-grip={item.id}
                aria-label={`Server ${item.host.alias} verschieben`}
                title={`Server ${item.host.alias} verschieben`}
                use:dragHandle>⠿</span
              >
            {/snippet}
            {@render row(item.host, grip)}
          </div>
        {/each}
      </div>
    {:else}
      {#each group.hosts as item (item.id)}
        {@render row(item.host)}
      {/each}
    {/if}
  </GroupBlock>
{/each}

<style>
  .zone {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    min-height: 2.5rem;
    border-radius: 6px;
  }

  /* Leere Zone: Hinweis per CSS, die unmittelbaren Kinder der Zone müssen den Items entsprechen. */
  .zone:empty {
    align-items: center;
    justify-content: center;
    border: 1px dashed var(--btn-line);
  }

  .zone:empty::before {
    content: 'Hierher ziehen';
    color: var(--muted);
    font-size: 0.85rem;
  }

  .zone:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .zone:global(.drop-target) {
    outline: 2px dashed var(--accent);
    outline-offset: 2px;
  }

  .sortable-item:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 6px;
  }

  .grip {
    flex-shrink: 0;
    padding: 0.1rem 0.25rem;
    border-radius: 4px;
    color: var(--muted);
    font-size: 1.1rem;
    line-height: 1;
    cursor: grab;
    user-select: none;
    touch-action: none;
  }

  .grip:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
</style>
