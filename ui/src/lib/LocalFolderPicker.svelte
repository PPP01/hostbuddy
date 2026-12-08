<script>
  import { onMount, tick } from 'svelte';
  import Icon from './parts/Icon.svelte';
  import { ancestorsOf, joinRel, visibleDirs } from './pathComplete.js';

  // Ordnerauswahl im Ziel-Dialog: Baum der Ordner im Home, ab »~«. load(rel) liefert die Antwort von
  // POST /api/local-dirs (der Dialog speichert sie zwischen, die Tab-Ergänzung nutzt dieselbe). onPick(rel): Ordner
  // gewählt. Versteckte Ordner fehlen; eingehängte lassen sich wählen, aber nicht aufklappen (Automount!);
  // das Basisverzeichnis ist gesperrt. current: Pfad im Feld (relativ, ohne »~/«); beim Öffnen klappt der Baum bis
  // dorthin auf und markiert ihn. Das Feld ändert sich erst mit onPick, nicht beim Auf- und Zuklappen.
  let { load, onPick, current = '', id = undefined } = $props();

  let rootEl = $state();

  // Je Pfad: { open, loading, error, result }.
  let nodes = $state({});

  async function expand(rel) {
    nodes[rel] = { ...nodes[rel], open: true, loading: !nodes[rel]?.result, error: '' };
    if (nodes[rel].result) return;
    try {
      nodes[rel] = { ...nodes[rel], loading: false, result: await load(rel) };
    } catch (err) {
      nodes[rel] = { ...nodes[rel], loading: false, error: err?.message || 'Ordner nicht lesbar.' };
    }
  }

  function toggle(rel) {
    if (nodes[rel]?.open) nodes[rel] = { ...nodes[rel], open: false };
    else expand(rel);
  }

  // Bis zum eingetragenen Ordner aufklappen, soweit es ihn gibt; eingehängte und gesperrte bleiben zu.
  onMount(async () => {
    for (const rel of ancestorsOf(current)) {
      if (rel !== '') {
        const cut = rel.lastIndexOf('/');
        const parent = cut < 0 ? '' : rel.slice(0, cut);
        const dir = nodes[parent]?.result?.dirs.find((d) => d.name === rel.slice(cut + 1));
        if (!dir || dir.mounted || dir.blocked) break;
      }
      await expand(rel);
    }
    await tick();
    rootEl?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  });
</script>

{#snippet children(rel, depth)}
  {@const node = nodes[rel]}
  {#if node?.loading}
    <li class="note" style:padding-left="{depth * 16 + 28}px">Lädt …</li>
  {:else if node?.error}
    <li class="note problem" style:padding-left="{depth * 16 + 28}px">{node.error}</li>
  {:else if node?.result}
    {@const dirs = visibleDirs(node.result.dirs, rel, current)}
    {#if dirs.length === 0}
      <li class="note" style:padding-left="{depth * 16 + 28}px">Keine Unterordner</li>
    {/if}
    {#each dirs as dir (dir.name)}
      {@const path = joinRel(rel, dir.name)}
      {@const canOpen = !dir.mounted && !dir.blocked}
      <li>
        <div class="row" style:padding-left="{depth * 16}px">
          {#if canOpen}
            <button
              type="button"
              class="toggle"
              aria-label={`${dir.name} ${nodes[path]?.open ? 'zuklappen' : 'aufklappen'}`}
              aria-expanded={nodes[path]?.open === true}
              onclick={() => toggle(path)}
            >
              <Icon name={nodes[path]?.open ? 'chevronDown' : 'chevronRight'} size={14} />
            </button>
          {:else}
            <span class="toggle" aria-hidden="true"></span>
          {/if}
          <button
            type="button"
            class="pick"
            class:current={path === current}
            aria-current={path === current ? 'true' : undefined}
            disabled={dir.blocked}
            title={dir.blocked ? 'Basisverzeichnis: hier sind keine eigenen Ziele erlaubt' : `~/${path} wählen`}
            onclick={() => onPick(path)}
          >
            <Icon name="folder" size={14} />
            <span class="name">{dir.name}</span>
            {#if dir.mounted}<span class="tag">eingehängt</span>{/if}
            {#if dir.blocked}<span class="tag">Basisverzeichnis</span>{/if}
          </button>
        </div>
        {#if nodes[path]?.open}
          <ul>{@render children(path, depth + 1)}</ul>
        {/if}
      </li>
    {/each}
    {#if node.result.truncated}
      <li class="note" style:padding-left="{depth * 16 + 28}px">Weitere Ordner nicht gezeigt – Namen eintippen und Tab drücken.</li>
    {/if}
  {/if}
{/snippet}

<div class="picker" {id} bind:this={rootEl}>
  <div class="row">
    <span class="toggle" aria-hidden="true"></span>
    <span class="root">~</span>
  </div>
  <ul>{@render children('', 1)}</ul>
</div>

<style>
  .picker {
    max-height: 240px;
    overflow: auto;
    padding: 4px 0;
    border: 1px solid var(--linie);
    border-radius: 4px;
    background: var(--grund);
    font-size: 0.85rem;
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--gedaempft);
    cursor: pointer;
  }

  .pick {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 1;
    min-width: 0;
    height: 26px;
    padding: 0 6px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .toggle:hover,
  .pick:hover:not(:disabled) {
    background: var(--flaeche-2);
  }

  .toggle:focus-visible,
  .pick:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: -2px;
  }

  /* Der Ordner, der gerade im Feld steht. */
  .pick.current {
    background: var(--akzentflaeche);
    font-weight: 600;
  }

  .pick:disabled {
    color: var(--gedaempft);
    cursor: not-allowed;
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .root {
    padding: 0 6px;
    font-family: monospace;
    color: var(--gedaempft);
  }

  .tag {
    flex-shrink: 0;
    font-size: 0.75rem;
    color: var(--gedaempft);
  }

  .note {
    padding: 3px 6px;
    color: var(--gedaempft);
  }

  .note.problem {
    color: var(--fehler);
  }
</style>
