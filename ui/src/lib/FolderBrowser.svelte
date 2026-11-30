<script>
  import { onMount } from 'svelte';
  import { isFavoritePath, targetMenuItems } from './viewModel.js';
  import { mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import ActionButton from './ActionButton.svelte';

  let { host, api, actions, buttonStyle = 'both', disabled = false, startOpen = false } = $props();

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

  // Nur der Anfangszustand: bei startOpen sofort aufklappen und `/` laden.
  onMount(() => {
    if (startOpen) toggleBrowser();
  });

  function toggleBrowser() {
    expanded = !expanded;
    if (expanded && !nodes['/']) load('/');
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

  function toggleFavorite(path) {
    actions.run(host.alias, 'favorite', { path, favorite: !isFavoritePath(host, path) });
  }

  function menu(event, path) {
    openContextMenu(
      event,
      targetMenuItems(mountTarget(host, path), (key, opts) => actions.run(host.alias, key, { ...opts, path }), {
        toggleFavorite: () => toggleFavorite(path)
      })
    );
  }
</script>

{#snippet level(path)}
  {@const node = nodes[path]}
  {#if node?.open}
    {#if node.loading}
      <p class="status" role="status">Lade …</p>
    {:else if node.error}
      <div class="node-error" role="alert">
        <span>{node.error}</span>
        <button type="button" onclick={() => load(path)}>↻ Erneut laden</button>
      </div>
    {:else}
      {#if node.dirs.length === 0}
        <p class="status">Keine Unterordner</p>
      {/if}
      <ul>
        {#each node.dirs as dir (dir.path)}
          {@const fav = isFavoritePath(host, dir.path)}
          {@const folder = mountTarget(host, dir.path)}
          {@const toggleAction = folder.actions.includes('unmount') ? 'unmount' : 'mount'}
          <li>
            <!-- Tastatur-Alternative: der »⋯«-Knopf -->
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div class="row" oncontextmenu={(e) => menu(e, dir.path)}>
              <button
                type="button"
                class="arrow"
                aria-expanded={nodes[dir.path]?.open === true}
                aria-label={`${dir.name} ${nodes[dir.path]?.open ? 'einklappen' : 'aufklappen'}`}
                onclick={() => toggleNode(dir.path)}
              >
                {nodes[dir.path]?.open ? '▾' : '▸'}
              </button>
              {#if folder.mounted}<span class="dot" role="img" title="Eingehängt" aria-label="Eingehängt"></span>{/if}
              <span class="name">{dir.name}</span>
              <ActionButton
                action={toggleAction}
                {buttonStyle}
                detail={dir.path}
                primary={toggleAction === 'mount'}
                disabled={disabled || actions.stateFor(host.alias).busy}
                onclick={() => actions.run(host.alias, toggleAction, { path: dir.path })}
              />
              <button
                type="button"
                class="star"
                class:on={fav}
                title={fav ? 'Favorit entfernen' : 'Als Favorit setzen'}
                aria-label={`${fav ? 'Favorit entfernen' : 'Als Favorit setzen'}: ${dir.path}`}
                aria-pressed={fav}
                {disabled}
                onclick={() => toggleFavorite(dir.path)}
              >
                {fav ? '★' : '☆'}
              </button>
              <button
                type="button"
                class="more"
                title="Weitere Aktionen"
                aria-label={`Weitere Aktionen: ${dir.path}`}
                aria-haspopup="menu"
                {disabled}
                onclick={(e) => menu(e, dir.path)}
              >
                ⋯
              </button>
            </div>
            {#if nodes[dir.path]?.open}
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
  <button type="button" class="toggle" aria-expanded={expanded} onclick={toggleBrowser}>
    {expanded ? '▾' : '▸'} Ordner durchsuchen
  </button>
  {#if expanded}
    <div class="tree">{@render level('/')}</div>
  {/if}
</div>

<style>
  .browser {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .toggle {
    align-self: flex-start;
    padding: 0.25rem 0.5rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
    font-size: 0.85rem;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .children {
    margin-left: 1.2rem;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    padding: 0.1rem 0.2rem;
    border-radius: 4px;
  }

  .row:hover {
    background: var(--line);
  }

  .name {
    flex: 1;
    min-width: 0;
    font-family: monospace;
    overflow-wrap: anywhere;
  }

  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--ok);
    flex-shrink: 0;
  }

  .arrow,
  .star,
  .more {
    padding: 0.1rem 0.4rem;
    border: 0;
    background: transparent;
    color: var(--fg);
    cursor: pointer;
    font-size: 0.95rem;
  }

  .star.on {
    color: var(--accent);
  }

  .more {
    opacity: 0;
  }

  .more:disabled {
    cursor: not-allowed;
  }

  .row:hover .more,
  .row:focus-within .more,
  .more:focus-visible {
    opacity: 1;
  }

  .star:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .status {
    margin: 0.2rem 0;
    color: var(--muted);
    font-size: 0.85rem;
  }

  .node-error {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    margin: 0.2rem 0;
    padding: 0.4rem 0.6rem;
    border-radius: 4px;
    background: var(--err-bg);
    color: var(--err-fg);
    font-size: 0.85rem;
  }

  .node-error button {
    padding: 0.25rem 0.5rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
    font-size: 0.85rem;
  }
</style>
