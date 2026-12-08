<script>
  import { entryFromAlias, homeDir, mountedItems, recentMenuExtra, resolveEntries, resolveSelection, selectionMark, smbEntries } from './viewModel.js';
  import { readSetting, writeSetting } from './settings.js';
  import { mountTarget } from './mountTarget.js';
  import TabbedList from './TabbedList.svelte';
  import MountListItem from './MountListItem.svelte';
  import HostPanel from './HostPanel.svelte';
  import Overview from './Overview.svelte';
  import Icon from './parts/Icon.svelte';

  let {
    view,
    actions,
    disabled = false,
    editMode = false,
    api,
    onRefresh,
    onError,
    onToggleEdit,
    smb = [],
    onSmbLoad,
    onSmbRemove,
    onSmbEdit,
    onSmbAutoLoad,
    onEditHost,
    onDeleteHost,
    onSetConfigOnly,
    onAdoptHost,
    selection = $bindable(null)
  } = $props();

  const picked = $derived(resolveSelection(view.groups, smbEntries(smb), selection, view.configOnly));

  // Startschirm: gepinnte Einträge (Stufe 1) in der Reihenfolge des Reiters »Pinned« und der Verlauf.
  const pinnedRows = $derived(resolveEntries(view.favorites.filter((e) => e.level === 1), view.groups, smb));
  const recentRows = $derived(resolveEntries(view.recent, view.groups, smb));
  // Eingehängtes für den Startschirm: dieselbe Quelle und Reihenfolge wie die Eingehängt-Leiste (App).
  const mountedRows = $derived(mountedItems(view.groups, smb));

  // »⋯« der Detailansicht: »Aus Verlauf entfernen«, falls das Ziel im Verlauf steht.
  const recentExtra = (target) => recentMenuExtra(view.recent, entryFromAlias(target.alias, target.path), { api, onRefresh, onError });

  // target: ein Ziel aus mountTarget oder { alias, path, server } (Server-Knopf der Detailansicht).
  function select(target) {
    selection = { alias: target.alias, path: target.path, server: target.server };
  }

  // Breite der Seitenleiste: null = Standard (300 px), sonst vom Nutzer gezogene Pixelbreite. Unter 900 px
  // Fensterbreite gilt fest NARROW_LEFT; die gezogene Breite bleibt gespeichert und gilt im breiten Fenster wieder.
  const DEFAULT_LEFT = 300;
  const NARROW_LEFT = 240;
  const NARROW_BELOW = 900;
  const MIN_LEFT = NARROW_LEFT;
  const MAX_LEFT = 640;
  const STEP = 16;

  function loadWidth() {
    try {
      const n = Number(readSetting(localStorage, 'leftWidth'));
      return Number.isFinite(n) && n >= MIN_LEFT && n <= MAX_LEFT ? n : null;
    } catch {
      return null;
    }
  }

  function saveWidth(value) {
    try {
      writeSetting(localStorage, 'leftWidth', value === null ? null : String(Math.round(value)));
    } catch {
      /* Speicher nicht verfügbar – Breite gilt nur für diese Sitzung */
    }
  }

  let leftWidth = $state(loadWidth());
  let windowWidth = $state(window.innerWidth);
  const narrow = $derived(windowWidth < NARROW_BELOW);
  const shownWidth = $derived(narrow ? `${NARROW_LEFT}px` : `min(${leftWidth ?? DEFAULT_LEFT}px, 60%)`);
  let dragging = $state(false);
  let leftEl = $state();
  let containerEl = $state();

  const clampWidth = (w) => Math.min(MAX_LEFT, Math.max(MIN_LEFT, w));

  function onPointerDown(e) {
    if (e.button !== 0) return;
    dragging = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  function onPointerMove(e) {
    if (!dragging) return;
    leftWidth = clampWidth(e.clientX - containerEl.getBoundingClientRect().left);
  }

  function endDrag() {
    if (!dragging) return;
    dragging = false;
    saveWidth(leftWidth);
  }

  function onKeydown(e) {
    const current = leftWidth ?? leftEl?.getBoundingClientRect().width ?? MIN_LEFT;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      leftWidth = clampWidth(current + (e.key === 'ArrowRight' ? STEP : -STEP));
      saveWidth(leftWidth);
    } else if (e.key === 'Home' || e.key === 'Escape') {
      reset();
    } else {
      return;
    }
    e.preventDefault();
  }

  function reset() {
    leftWidth = null;
    saveWidth(null);
  }
</script>

{#snippet item(target, handle, menuExtra, pinMark)}
  <MountListItem
    {target}
    {handle}
    {menuExtra}
    {pinMark}
    mark={selectionMark(target, selection)}
    {actions}
    onSelect={select}
  />
{/snippet}

<svelte:window bind:innerWidth={windowWidth} />

<div class="columns" class:dragging bind:this={containerEl}>
  <aside class="side" aria-label="Server" bind:this={leftEl} style:flex-basis={shownWidth}>
    <button
      type="button"
      class="nav"
      class:on={!picked}
      aria-current={picked ? undefined : 'page'}
      onclick={() => (selection = null)}
    >
      <Icon name="overview" size={16} />Überblick
    </button>
    <TabbedList {view} {smb} {editMode} {disabled} {api} {onRefresh} {onError} {onToggleEdit}>
      {#snippet row(host, handle, menuExtra, path, pinMark)}
        {@render item(mountTarget(host, path), handle, menuExtra, pinMark)}
      {/snippet}
    </TabbedList>
  </aside>

  {#if !narrow}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      class="resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Breite der Serverspalte (Pfeiltasten ändern, Doppelklick setzt zurück)"
      aria-valuemin={MIN_LEFT}
      aria-valuemax={MAX_LEFT}
      aria-valuenow={leftWidth === null ? undefined : Math.round(leftWidth)}
      tabindex="0"
      onpointerdown={onPointerDown}
      onpointermove={onPointerMove}
      onpointerup={endDrag}
      onpointercancel={endDrag}
      onkeydown={onKeydown}
      ondblclick={reset}
    ></div>
  {/if}

  <div class="right">
    {#if picked}
      <HostPanel
        host={picked.host}
        path={picked.path}
        onSelect={select}
        {recentExtra}
        {disabled}
        {actions}
        {api}
        {smb}
        {onSmbLoad}
        {onSmbRemove}
        {onSmbEdit}
        {onSmbAutoLoad}
        {onEditHost}
        {onDeleteHost}
        {onSetConfigOnly}
        {onAdoptHost}
        home={homeDir(view.groups)}
      />
    {:else}
      <Overview {mountedRows} {pinnedRows} {recentRows} {smb} {actions} onSelect={select} />
    {/if}
  </div>
</div>

<style>
  /* Füllt die Resthöhe unter Kopfzeile und Leiste; beide Spalten scrollen für sich. */
  .columns {
    flex: 1;
    min-height: 0;
    display: flex;
  }

  .columns.dragging {
    cursor: col-resize;
    user-select: none;
  }

  /* Seitenleiste nach Kombi (.side): volle Höhe in Flächenfarbe, Linie rechts, darin Überblick, Suche, Reiter und Liste. */
  .side {
    flex: 0 0 300px;
    min-width: 0;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    border-right: 1px solid var(--linie);
    background: var(--flaeche);
    overflow-y: auto;
  }

  .nav {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    height: 36px;
    flex: none;
    padding: 0 10px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }

  .nav:hover {
    background: var(--flaeche-2);
  }

  .nav.on {
    background: var(--akzentflaeche);
    color: var(--akzenttext);
  }

  .nav:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: -2px;
  }

  /* Ziehbereich liegt rechts neben der Trennlinie über dem Innenabstand des Inhalts (negativer Rand, nimmt
     keinen Platz weg), damit die Scrollleiste der Seitenleiste frei bleibt; im schmalen Fenster entfällt er.
     Die Linie sitzt genau auf der Trennlinie und wird beim Überfahren, Fokus und Ziehen zum Akzent. */
  .resizer {
    flex: 0 0 9px;
    margin: 0 -9px 0 0;
    z-index: 1;
    cursor: col-resize;
    position: relative;
    touch-action: none;
  }

  .resizer::after {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 2px;
    transform: translateX(-50%);
    border-radius: 1px;
    background: transparent;
    transition: background 0.15s;
  }

  .resizer:hover::after,
  .resizer:focus-visible::after,
  .dragging .resizer::after {
    background: var(--akzent);
  }

  .resizer:focus-visible {
    outline: none;
  }

  /* Inhalt rechts mit eigenem Innenabstand wie Kombi (.main). */
  .right {
    flex: 1;
    min-width: 0;
    box-sizing: border-box;
    padding: 24px 28px;
    overflow-y: auto;
  }
</style>
