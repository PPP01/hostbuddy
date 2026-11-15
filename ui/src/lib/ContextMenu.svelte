<script>
  import MenuList from './MenuList.svelte';
  import { contextMenu, closeContextMenu } from './contextMenu.svelte.js';

  const MARGIN = 8;

  let root = $state();
  let pos = $state(null);

  // Im sichtbaren Bereich halten: nach links/oben verschieben, wenn es rechts/unten nicht passt.
  // Zu hohe Menüs scrollen über `max-height` in MenuList. Läuft vor dem ersten Zeichnen.
  $effect(() => {
    if (!contextMenu.open) {
      pos = null;
      return;
    }
    if (!root) return;
    void contextMenu.items;
    const w = root.offsetWidth;
    const h = root.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    pos = {
      left: Math.max(MARGIN, Math.min(contextMenu.x, vw - w - MARGIN)),
      top: Math.max(MARGIN, Math.min(contextMenu.y, vh - h - MARGIN))
    };
  });

  // Schließer erst nach dem Öffnen registrieren. `pointerdown` statt `click`, damit der Klick,
  // der das Menü öffnet (z. B. »⋯«), es nicht sofort wieder schließt.
  $effect(() => {
    if (!contextMenu.open) return;
    const outside = (e) => {
      if (!root || !root.contains(e.target)) closeContextMenu();
    };
    const onScroll = (e) => {
      // Scrollen im Menü selbst (max-height) schließt nicht.
      if (!root || !(e.target instanceof Node) || !root.contains(e.target)) closeContextMenu();
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      closeContextMenu(true);
    };
    const onClose = () => closeContextMenu();
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onClose);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
    };
  });

  function pick(item) {
    closeContextMenu(true);
    item.onSelect();
  }
</script>

{#if contextMenu.open}
  <div
    class="ctx"
    data-context-menu
    bind:this={root}
    style:left="{pos ? pos.left : contextMenu.x}px"
    style:top="{pos ? pos.top : contextMenu.y}px"
  >
    {#key contextMenu.id}
      <MenuList items={contextMenu.items} onPick={pick} onClose={() => closeContextMenu(true)} />
    {/key}
  </div>
{/if}

<style>
  .ctx {
    position: fixed;
    z-index: 100;
    width: max-content;
    max-width: calc(100vw - 16px);
    max-height: calc(100vh - 16px);
  }
</style>
