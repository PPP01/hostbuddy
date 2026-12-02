<script>
  import { onMount } from 'svelte';
  import { configLocked, markState } from './viewModel.js';
  import { mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import ActionButton from './ActionButton.svelte';
  import Button from './parts/Button.svelte';
  import Icon from './parts/Icon.svelte';
  import PopupMenu from './PopupMenu.svelte';
  import MarkButton from './parts/MarkButton.svelte';
  import StatusDot from './parts/StatusDot.svelte';

  // root: Ordner, dessen Unterordner der Baum zeigt (Standard: ganzer Host). startOpen: sofort geladen und ohne
  // Aufklapp-Knopf (Detailansicht eines Ordners); sonst klappt »Ordner durchsuchen« den Baum erst auf Klick auf.
  let { host, api, actions, disabled = false, startOpen = false, root = '/' } = $props();

  // Je Pfad: { open, loading, error, dirs, truncated, loaded }. Der Baum gehört zu einem Server
  // (der Elternteil setzt {#key host.alias}); Laden passiert erst auf Klick.
  let expanded = $state(false);
  let nodes = $state({});

  async function load(path) {
    const cur = nodes[path];
    if (cur?.loading) return;
    nodes[path] = { open: true, loading: true, error: '', dirs: cur?.dirs ?? [], truncated: false, loaded: false };
    try {
      const res = await api.browse(host.alias, path);
      nodes[path] = {
        open: nodes[path]?.open ?? true,
        loading: false,
        error: '',
        dirs: Array.isArray(res?.dirs) ? res.dirs : [],
        truncated: res?.truncated === true,
        loaded: true
      };
    } catch (err) {
      nodes[path] = {
        open: nodes[path]?.open ?? true,
        loading: false,
        error: err?.message || 'Unbekannter Fehler',
        dirs: [],
        truncated: false,
        loaded: false
      };
    }
  }

  // Nur der Anfangszustand: bei startOpen sofort aufklappen und `root` laden.
  onMount(() => {
    if (startOpen) toggleBrowser();
  });

  function toggleBrowser() {
    expanded = !expanded;
    if (expanded && !nodes[root]) load(root);
  }

  function toggleNode(path) {
    const node = nodes[path];
    if (!node) {
      load(path);
    } else if (node.open) {
      node.open = false;
    } else {
      node.open = true;
      if (!node.loaded && !node.loading) load(path);
    }
  }

  // Brotkrumen des Wurzelpfads (nur zur Orientierung): »/« bzw. »/ › opt › fhem«.
  const crumbs = $derived(['/', ...root.split('/').filter(Boolean)]);

  const menu = (event, folder) => openContextMenu(event, actions.menuFor(folder));
</script>

{#snippet level(path)}
  {@const node = nodes[path]}
  {#if node?.open}
    {#if node.loading}
      <p class="status" role="status">Lade …</p>
    {:else if node.error}
      <div class="node-error" role="alert">
        <span>{node.error}</span>
        <Button size="sm" icon="reload" label="Erneut laden" onclick={() => load(path)} />
      </div>
    {:else}
      {#if node.dirs.length === 0}
        <p class="status">Keine Unterordner</p>
      {/if}
      <ul>
        {#each node.dirs as dir (dir.path)}
          {@const folder = mountTarget(host, dir.path)}
          {@const open = nodes[dir.path]?.open === true}
          {@const mark = markState(folder).level}
          {@const toggle = folder.toggle}
          <li>
            <!-- Tastatur-Alternative: der »⋯«-Knopf -->
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div class="row" oncontextmenu={(e) => menu(e, folder)}>
              <button
                type="button"
                class="name"
                aria-expanded={open}
                aria-label={`${dir.name} ${open ? 'einklappen' : 'aufklappen'}`}
                onclick={() => toggleNode(dir.path)}
              >
                <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />
                <Icon name="folder" size={16} />
                <span class="label">{dir.name}</span>
              </button>
              <!-- Kennzeichen bleiben stehen; die Aktionen erscheinen beim Überfahren und bei Tastaturfokus. -->
              <div class="hov">
                <MarkButton target={folder} {actions} disabled={configLocked(folder, disabled)} size="sm" />
                {#if toggle}
                  <ActionButton
                    action={toggle}
                    size="sm"
                    detail={dir.path}
                    disabled={actions.stateFor(folder.alias).busy}
                    onclick={() => actions.runAt(folder, toggle)}
                  />
                {/if}
                <PopupMenu
                  items={actions.menuFor(folder)}
                  icon="more"
                  iconOnly
                  ghost
                  size="sm"
                  title={`Weitere Aktionen: ${dir.path}`}
                />
              </div>
              {#if folder.mounted}<StatusDot mounted />{/if}
              {#if mark === 1}
                <span class="mark"><Icon name="pinned" size={16} filled label="Pinned" /></span>
              {:else if mark === 2}
                <span class="mark"><Icon name="favorite" size={16} filled label="Favorit" /></span>
              {/if}
            </div>
            {#if open}
              <div class="children">{@render level(dir.path)}</div>
            {/if}
          </li>
        {/each}
      </ul>
      {#if node.truncated}
        <p class="status">Liste gekürzt</p>
      {/if}
    {/if}
  {/if}
{/snippet}

<div class="browser">
  {#if !startOpen}
    <button type="button" class="btn-sm toggle" aria-expanded={expanded} onclick={toggleBrowser}>
      <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} />Ordner durchsuchen
    </button>
  {/if}
  {#if expanded}
    <div class="card" role="group" aria-label={startOpen ? 'Unterordner' : 'Ordner'}>
      <div class="crumbs">
        {#each crumbs as crumb, i (i)}
          {#if i > 0}<span class="sep" aria-hidden="true">›</span>{/if}
          <span>{crumb}</span>
        {/each}
      </div>
      {@render level(root)}
    </div>
  {/if}
</div>

<style>
  .browser {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    align-self: flex-start;
  }

  .card {
    background: var(--flaeche);
    border: 1px solid var(--linie);
    border-radius: 12px;
  }

  .crumbs {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 10px 14px;
    border-bottom: 1px solid var(--linie);
    font-family: var(--font-mono);
    font-size: 12.5px;
  }

  .sep {
    color: var(--gedaempft);
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .children {
    padding-left: 18px;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 36px;
    padding: 0 10px 0 14px;
    border-top: 1px solid var(--linie);
  }

  .crumbs + ul > li:first-child > .row {
    border-top: 0;
  }

  .row:hover,
  .row:focus-within {
    background: var(--flaeche-2);
  }

  .name {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1;
    min-width: 0;
    min-height: 36px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .name:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 2px;
    border-radius: 4px;
  }

  .name :global(.icon) {
    color: var(--gedaempft);
  }

  .label {
    font-family: var(--font-mono);
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }

  .hov {
    display: flex;
    align-items: center;
    gap: 6px;
    opacity: 0;
  }

  /* Bei offenem Menü bleibt die Leiste sichtbar. Der Auslöser liegt in PopupMenu (Kindkomponente), daher :global. */
  .row:hover .hov,
  .row:focus-within .hov,
  .row:has(:global([aria-haspopup='menu'][aria-expanded='true'])) .hov {
    opacity: 1;
  }

  .mark {
    display: inline-flex;
    color: var(--akzenttext);
  }

  .status {
    margin: 0;
    padding: 9px 14px;
    color: var(--gedaempft);
    font-size: 12.5px;
  }

  .node-error {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin: 8px;
    padding: 8px 12px;
    border-radius: 8px;
    background: var(--fehlerflaeche);
    color: var(--fehler);
    font-size: 12.5px;
  }
</style>
