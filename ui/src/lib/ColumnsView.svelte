<script>
  import { findEntry, sameAlias, smbEntries } from './viewModel.js';
  import { KIND, kindOf } from './mountTarget.js';
  import TabbedList from './TabbedList.svelte';
  import HostListItem from './HostListItem.svelte';
  import FolderMountItem from './FolderMountItem.svelte';
  import HostPanel from './HostPanel.svelte';

  let {
    view,
    actions,
    buttonStyle = 'both',
    disabled = false,
    editMode = false,
    api,
    onRefresh,
    onError,
    smb = [],
    onSmbLoad,
    onSmbRemove,
    onSmbAutoLoad,
    selectedAlias = $bindable('')
  } = $props();

  const selectedHost = $derived(findEntry(view.groups, smbEntries(smb), selectedAlias));

  function select(alias) {
    selectedAlias = alias;
  }

  // Breite der Serverspalte: null = automatisch (clamp per CSS), sonst vom Nutzer gezogene Pixelbreite.
  const WIDTH_KEY = 'ssh-mounter.leftWidth';
  const MIN_LEFT = 240;
  const MAX_LEFT = 640;
  const STEP = 16;

  function loadWidth() {
    try {
      const n = Number(localStorage.getItem(WIDTH_KEY));
      return Number.isFinite(n) && n >= MIN_LEFT && n <= MAX_LEFT ? n : null;
    } catch {
      return null;
    }
  }

  function saveWidth(value) {
    try {
      if (value === null) localStorage.removeItem(WIDTH_KEY);
      else localStorage.setItem(WIDTH_KEY, String(Math.round(value)));
    } catch {
      /* Speicher nicht verfügbar – Breite gilt nur für diese Sitzung */
    }
  }

  let leftWidth = $state(loadWidth());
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

<div class="columns" class:dragging bind:this={containerEl}>
  <div class="left" bind:this={leftEl} style:flex-basis={leftWidth === null ? null : `min(${leftWidth}px, 60%)`}>
    <TabbedList {view} {smb} {editMode} {disabled} {api} {onRefresh} {onError}>
      {#snippet mountedRow(host)}
        {#if kindOf(host) === KIND.SSH_FOLDER}
          <FolderMountItem {host} selected={sameAlias(host.alias, selectedAlias)} {actions} onSelect={select} />
        {:else}
          <HostListItem
            {host}
            label={kindOf(host) === KIND.SSH ? host.alias : host.title}
            selected={sameAlias(host.alias, selectedAlias)}
            {actions}
            onSelect={select}
          />
        {/if}
      {/snippet}
      {#snippet row(host, handle, menuExtra)}
        <HostListItem
          {host}
          {handle}
          {menuExtra}
          label={kindOf(host) === KIND.SMB_SHARE ? host.title : undefined}
          selected={sameAlias(host.alias, selectedAlias)}
          {actions}
          onSelect={select}
        />
      {/snippet}
    </TabbedList>
  </div>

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

  <div class="right">
    {#if selectedHost}
      <HostPanel
        host={selectedHost}
        {disabled}
        {actions}
        {buttonStyle}
        {api}
        {smb}
        {editMode}
        {onSmbLoad}
        {onSmbRemove}
        {onSmbAutoLoad}
      />
    {:else}
      <p class="hint">Links einen Server auswählen.</p>
    {/if}
  </div>
</div>

<style>
  .columns {
    display: flex;
    gap: 0;
    align-items: flex-start;
  }

  .columns.dragging {
    cursor: col-resize;
    user-select: none;
  }

  .left {
    flex: 0 0 clamp(280px, 30%, 420px);
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1rem;
    max-height: calc(100vh - 6rem);
    overflow-y: auto;
  }

  .resizer {
    flex: 0 0 1rem;
    align-self: stretch;
    cursor: col-resize;
    position: relative;
    touch-action: none;
  }

  .resizer::after {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 50%;
    width: 2px;
    transform: translateX(-50%);
    border-radius: 1px;
    background: transparent;
    transition: background 0.15s;
  }

  .resizer:hover::after,
  .resizer:focus-visible::after,
  .dragging .resizer::after {
    background: var(--btn-line);
  }

  .resizer:focus-visible {
    outline: none;
  }

  .right {
    flex: 1;
    min-width: 0;
  }

  .hint {
    margin: 0;
    padding: 1rem;
    color: var(--muted);
  }
</style>
