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
  import { GROUP_ZONE, HOST_ZONE, UNGROUPED_ID, layoutFromGroups, layoutRequest, sameLayout } from './viewModel.js';
  import { targetLabel } from './mountTarget.js';
  import Icon from './parts/Icon.svelte';
  import GroupBlock from './GroupBlock.svelte';

  let { view, editMode = false, disabled = false, api, onRefresh, onError, row } = $props();

  const FLIP_MS = 150;

  // Beschriftung für Bedienhilfen: SMB-Server heißen »smb:host«, angezeigt wird der Hostname.
  const hostLabel = (host) => targetLabel(host);

  // Lokale Kopie der Anordnung; die Bibliothek verlangt, dass jede Zone ihre Items aus consider/finalize übernimmt.
  let layout = $state([]);
  let dragging = $state(false);
  // Ausstehende Speicherungen; sinkt erst nach dem abschließenden Neuladen.
  let pending = $state(0);
  // Höhe der gezogenen Gruppe: Der Platzhalter in der Gruppenliste behält sie, damit nichts springt.
  let placeholderHeight = $state(0);

  // Im Bearbeiten-Modus bilden die benannten Gruppen eine eigene Zone; »Ohne Gruppe« steht danach, außerhalb.
  const namedGroups = $derived(layout.filter((g) => g.id !== UNGROUPED_ID));
  const ungrouped = $derived(layout.find((g) => g.id === UNGROUPED_ID));

  // Zuletzt eingereihte Anordnung (nur IDs). Verglichen wird gegen sie, nicht gegen die bestätigte:
  // A→B und sofort B→A geht so nicht verloren, solange die erste Speicherung noch läuft.
  let lastEnqueued = [];
  let generation = 0;
  let chain = Promise.resolve();
  let refreshDue = false; // seit dem letzten Neuladen wurde gespeichert

  // Zustand eines Ziehvorgangs (nicht reaktiv).
  let dragStart = null; // Anordnung vor dem Aufnehmen, für Escape
  let keyboardDrag = false;
  let dropKey = false; // Tastatur: Leertaste/Enter auf Server oder Gruppe (bzw. Griff) legt ab, alles andere bricht ab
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

  // Reine ID-Kopie ohne Platzhalter (weder Gruppe noch Server): Grundlage für Vergleich und Anfrage.
  function idsOf(groups) {
    return groups.filter((g) => !isPlaceholder(g)).map((g) => ({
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

  // Übernahme der Items einer Zone in die gemeinsame Anordnung: Serverliste einer Gruppe bzw. Gruppenliste.
  function setHostItems(groupId, items) {
    const entry = layout.find((g) => g.id === groupId);
    if (entry) entry.hosts = items;
  }

  function setGroupItems(items) {
    layout = [...items, ...layout.filter((g) => g.id === UNGROUPED_ID)];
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

  // Gemeinsame Ereignisbehandlung für Server- und Gruppenzonen: `apply` übernimmt die Items der jeweiligen Zone,
  // Warteschlange, Gleichheitsprüfung und Abbruch gelten für beide gleich.
  function onConsider(apply, e) {
    const { items, info } = e.detail;
    if (info.trigger === TRIGGERS.DRAG_STARTED) startDrag(info.source);
    // Nach Ende oder Zurücksetzen des Ziehens (z. B. beim Abbau einer Zone) nichts mehr übernehmen.
    else if (!dragging) return;
    apply(items);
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

  function onFinalize(apply, e) {
    const { items, info } = e.detail;
    if (!dragging) return;
    apply(items);
    // Maus/Touch: ein Ablegen zwischen zwei Zonen löst zwei finalize aus (Ziel- und Quellzone),
    // beide synchron nacheinander. Gespeichert wird einmal danach.
    // Tastatur: finalize ist ein Zwischenschritt (Pfeiltaste, Tab) und speichert nichts.
    if (info.source === SOURCES.POINTER) scheduleEnd();
  }

  function onGroupConsider(e) {
    const { items, info } = e.detail;
    // Maus/Touch: Die Bibliothek ersetzt die Gruppe durch einen Platzhalter. Dessen Höhe wird gemessen, solange
    // das Original noch an derselben Stelle der Zone steht (gerendert wird erst nach diesem Handler).
    if (info.trigger === TRIGGERS.DRAG_STARTED && info.source === SOURCES.POINTER) {
      const idx = items.findIndex(isPlaceholder);
      const el = idx >= 0 && e.currentTarget instanceof HTMLElement ? e.currentTarget.children[idx] : null;
      placeholderHeight = el ? el.getBoundingClientRect().height : 0;
    }
    onConsider(setGroupItems, e);
  }

  function onGroupFinalize(e) {
    onFinalize(setGroupItems, e);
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
      // Gilt nur für diesen Tastendruck: Die Bibliothek beendet das Ziehen synchron im selben Ereignis. Bleibt das
      // aus, darf ein späteres Ende (Klick daneben) nicht als Ablegen zählen. Kein queueMicrotask – Mikrotasks
      // laufen zwischen den Listenern eines Browser-Ereignisses, also vor dem der Bibliothek.
      setTimeout(() => {
        dropKey = false;
      }, 0);
    }
  }
</script>

<svelte:window onkeydowncapture={onWindowKeydown} />

{#snippet hostZone(group)}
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
    onconsider={(e) => onConsider((items) => setHostItems(group.id, items), e)}
    onfinalize={(e) => onFinalize((items) => setHostItems(group.id, items), e)}
  >
    {#each group.hosts as item (item.id)}
      <div class="sortable-item" data-sortable-item aria-label={hostLabel(item.host)} animate:flip={{ duration: FLIP_MS }}>
        {#snippet grip()}
          <span
            class="grip"
            data-grip={item.id}
            aria-label={`Server ${hostLabel(item.host)} verschieben`}
            title={`Server ${hostLabel(item.host)} verschieben`}
            use:dragHandle><Icon name="drag" size={16} /></span
          >
        {/snippet}
        {@render row(item.host, grip)}
      </div>
    {/each}
  </div>
{/snippet}

{#if editMode}
  {#if namedGroups.length > 0}
    <!-- Unmittelbare Kinder der Zone = ihre Items (Gruppen), Schlüssel = Item-ID. -->
    <div
      class="group-zone"
      aria-label="Gruppen"
      use:dragHandleZone={{
        items: namedGroups,
        type: GROUP_ZONE,
        flipDurationMs: FLIP_MS,
        dragDisabled: disabled,
        morphDisabled: true,
        dropTargetStyle: {},
        dropTargetClasses: ['drop-target']
      }}
      onconsider={onGroupConsider}
      onfinalize={onGroupFinalize}
    >
      {#each namedGroups as group (group.id)}
        <div
          class="sortable-group"
          data-sortable-item
          aria-label={`Gruppe ${group.name}`}
          animate:flip={{ duration: FLIP_MS }}
        >
          {#if isPlaceholder(group)}
            <!-- Platzhalter der Bibliothek: ohne innere Serverzone, sonst stünden dieselben Server-IDs doppelt in aktiven Zonen. -->
            <div class="group-placeholder" style:height={`${placeholderHeight}px`}></div>
          {:else}
            {#snippet groupGrip()}
              <span
                class="grip"
                data-grip={group.id}
                aria-label={`Gruppe ${group.name} verschieben`}
                title={`Gruppe ${group.name} verschieben`}
                use:dragHandle><Icon name="drag" size={16} /></span
              >
            {/snippet}
            <GroupBlock {group} {disabled} {editMode} {api} {onRefresh} {onError} handle={groupGrip}>
              {@render hostZone(group)}
            </GroupBlock>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
  <!-- »Ohne Gruppe« steht immer am Ende, außerhalb der Gruppenzone und ohne Griff. -->
  {#if ungrouped}
    <GroupBlock group={ungrouped} {disabled} {editMode} {api} {onRefresh} {onError}>
      {@render hostZone(ungrouped)}
    </GroupBlock>
  {/if}
{:else}
  {#each layout as group (group.id)}
    <GroupBlock {group} {disabled} {editMode} {api} {onRefresh} {onError}>
      {#each group.hosts as item (item.id)}
        {@render row(item.host)}
      {/each}
    </GroupBlock>
  {/each}
{/if}

<style>
  .zone {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-height: 2.5rem;
    border-radius: 6px;
  }

  /* Leere Zone: Hinweis per CSS, die unmittelbaren Kinder der Zone müssen den Items entsprechen. */
  .zone:empty {
    align-items: center;
    justify-content: center;
    border: 1px dashed var(--linie);
  }

  .zone:empty::before {
    content: 'Hierher ziehen';
    color: var(--gedaempft);
    font-size: 0.85rem;
  }

  .zone:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 2px;
  }

  .zone:global(.drop-target) {
    outline: 2px dashed var(--akzent);
    outline-offset: 2px;
  }

  .group-zone {
    display: flex;
    flex-direction: column;
    gap: 4px;
    border-radius: 6px;
  }

  .group-zone:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 2px;
  }

  .group-zone:global(.drop-target) {
    outline: 2px dashed var(--akzent);
    outline-offset: 4px;
  }

  .group-placeholder {
    border-radius: 6px;
  }

  .sortable-group:focus-visible,
  .sortable-item:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 2px;
    border-radius: 6px;
  }

  .grip {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    padding: 2px;
    border-radius: 6px;
    color: var(--gedaempft);
    cursor: grab;
    user-select: none;
    touch-action: none;
  }

  .grip:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 1px;
  }
</style>
