<script>
  import { tick } from 'svelte';
  import { flip } from 'svelte/animate';
  import { dragHandleZone, dragHandle, SOURCES, TRIGGERS } from 'svelte-dnd-action';
  import { PINNED_ZONE } from './viewModel.js';
  import { targetLabel } from './mountTarget.js';
  import Icon from './parts/Icon.svelte';

  // items: [{ id, entry, host, path?, title? }]; row(item, handle) zeichnet eine Zeile.
  // Mit `sortable` eine Zone mit Ziehgriffen (deutsche Bedienhilfe-Texte setzt SortableLayout global).
  let { items, sortable = false, emptyText = '', onReorder, row } = $props();

  const FLIP_MS = 150;

  // Beschriftung für Bedienhilfen: Freigaben als »host / freigabe«, SSH-Server mit Alias.
  const itemLabel = (item) => targetLabel(item.host, item.path);

  // Lokale Kopie; die Bibliothek verlangt, dass die Zone ihre Items aus consider/finalize übernimmt.
  let local = $state.raw([]);
  let dragging = $state(false);
  // Ausstehende Speicherungen (inkl. Neuladen); solange > 0 überschreiben eingehende Items nichts.
  let pending = $state(0);
  let chain = Promise.resolve();
  let zoneEl = $state();

  // Zustand eines Ziehvorgangs (nicht reaktiv), Muster wie in SortableLayout.
  let dragStart = null; // Reihenfolge vor dem Aufnehmen, für Escape und den Vergleich
  let keyboardDrag = false;
  let dropKey = false; // Tastatur: Leertaste/Enter auf Zeile oder Griff legt ab, alles andere bricht ab
  let cancelledByEscape = false;
  let cancelled = false;
  let focusGripId = null;

  $effect(() => {
    const fresh = items;
    // Ohne Sortieren (z. B. Filter aktiv) gibt es keine Zone mehr; ein hängender Ziehvorgang darf nichts einfrieren.
    if (!sortable && dragging) resetDrag();
    if (dragging || pending > 0) return;
    local = fresh;
  });

  function resetDrag() {
    dragging = false;
    dragStart = null;
    keyboardDrag = false;
    dropKey = false;
    cancelledByEscape = false;
    cancelled = false;
    focusGripId = null;
  }

  function startDrag(source) {
    if (!dragging) {
      dragStart = local;
      cancelled = false;
      dragging = true;
    }
    if (source === SOURCES.KEYBOARD) {
      keyboardDrag = true;
      dropKey = false;
      cancelledByEscape = false;
    }
  }

  function onConsider(e) {
    const { items: next, info } = e.detail;
    if (info.trigger === TRIGGERS.DRAG_STARTED) startDrag(info.source);
    else if (!dragging) return;
    local = next;
    // Tastatur: Ende des Ziehens (Leertaste/Enter, Escape, Klick daneben) kommt als consider mit DRAG_STOPPED.
    if (info.source === SOURCES.KEYBOARD && info.trigger === TRIGGERS.DRAG_STOPPED && keyboardDrag) {
      keyboardDrag = false;
      cancelled = !dropKey;
      focusGripId = dropKey || cancelledByEscape ? info.id : null;
      dropKey = false;
      cancelledByEscape = false;
      finishDrag();
    }
  }

  function onFinalize(e) {
    const { items: next, info } = e.detail;
    if (!dragging) return;
    local = next;
    // Tastatur: finalize ist ein Zwischenschritt (Pfeiltaste) und speichert nichts.
    if (info.source === SOURCES.POINTER) finishDrag();
  }

  function finishDrag() {
    if (!dragging) return;
    const before = dragStart;
    const restore = cancelled;
    const gripId = focusGripId;
    resetDrag();
    if (restore) local = before;
    else if (!sameOrder(local, before)) save(local.map((i) => i.entry));
    if (gripId) focusGrip(gripId);
  }

  function sameOrder(a, b) {
    return a.length === b.length && a.every((item, i) => item.id === b[i].id);
  }

  async function focusGrip(id) {
    await tick();
    for (const el of zoneEl?.querySelectorAll('[data-grip]') ?? []) {
      if (el instanceof HTMLElement && el.dataset.grip === id) {
        el.focus();
        return;
      }
    }
  }

  // Speicherungen laufen nacheinander; onReorder meldet Fehler selbst und lädt neu.
  function save(entries) {
    pending++;
    chain = chain
      .then(() => onReorder(entries))
      .catch(() => {})
      .then(() => {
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
        // Maus/Touch: Die Bibliothek kennt kein Escape. Abbruch merken und die Ablage auslösen.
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
      // Gilt nur für diesen Tastendruck (siehe SortableLayout): kein queueMicrotask, sondern setTimeout.
      setTimeout(() => {
        dropKey = false;
      }, 0);
    }
  }
</script>

<svelte:window onkeydowncapture={onWindowKeydown} />

{#if (sortable ? local : items).length === 0}
  <p class="empty">{emptyText}</p>
{:else if sortable}
  <!-- Unmittelbare Kinder der Zone = ihre Items, Schlüssel = Item-ID. -->
  <div
    class="zone"
    class:dragging
    aria-label="Favoriten"
    bind:this={zoneEl}
    use:dragHandleZone={{
      items: local,
      type: PINNED_ZONE,
      flipDurationMs: FLIP_MS,
      dropTargetStyle: {},
      dropTargetClasses: ['drop-target']
    }}
    onconsider={onConsider}
    onfinalize={onFinalize}
  >
    {#each local as item (item.id)}
      <div class="item" data-sortable-item aria-label={itemLabel(item)} title={item.title} animate:flip={{ duration: FLIP_MS }}>
        {#snippet grip()}
          <span
            class="grip"
            data-grip={item.id}
            aria-label={`${itemLabel(item)} verschieben`}
            title={`${itemLabel(item)} verschieben`}
            use:dragHandle><Icon name="drag" size={16} /></span
          >
        {/snippet}
        {@render row(item, grip)}
      </div>
    {/each}
  </div>
{:else}
  <div class="list">
    {#each items as item (item.id)}
      <div class="item" title={item.title}>
        {@render row(item)}
      </div>
    {/each}
  </div>
{/if}

<style>
  /* Zeilen ohne Zwischenraum wie AuswahlA (.row). */
  .zone,
  .list {
    display: flex;
    flex-direction: column;
    border-radius: 6px;
  }

  .zone:focus-visible,
  .item:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 2px;
    border-radius: 6px;
  }

  .zone:global(.drop-target) {
    outline: 2px dashed var(--akzent);
    outline-offset: 2px;
  }

  /* Der globale Leertext (theme.css) ist kleiner; hier bleibt die Listenschrift. */
  .empty {
    margin: 0;
    padding: 0.5rem 0.4rem;
    color: var(--gedaempft);
    font-size: inherit;
  }

  /* Ziehgriffe erscheinen erst beim Überfahren, bei Tastaturfokus in der Zeile (:focus-visible – ein Mausklick
     lässt sie verborgen) und während eines Ziehvorgangs; ihr Platz bleibt reserviert (opacity), damit die Zeile
     nicht springt. Per Tab erreichbar. */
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
    opacity: 0;
  }

  /* :global, weil der Griff als Snippet in der Zeilenkomponente landet; Svelte kann die Verschachtelung nicht
     erkennen und würde die Regel sonst still verwerfen. Gemeint ist nur der Griff dieser Zone. */
  .item:hover :global(.grip),
  .item:has(:global(:focus-visible)) :global(.grip),
  .zone.dragging :global(.grip) {
    opacity: 1;
  }

  .grip:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 1px;
  }
</style>
