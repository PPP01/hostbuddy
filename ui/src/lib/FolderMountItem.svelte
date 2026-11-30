<script>
  import { ACTIONS, targetMenuItems } from './viewModel.js';
  import { mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';

  // Ein eingehängter Ordner (Teilmount) im Bereich »Eingehängt«: Aktionen laufen mit Host-Alias plus path.
  // Das Menü ist das Ordnermenü wie im Baum und in den Favoriten.
  let { host, selected = false, actions, onSelect } = $props();

  const target = $derived(mountTarget(host));
  const st = $derived(actions.stateFor(host.alias));
  const error = $derived(actions.visibleError(target));
  const unmountDef = ACTIONS.unmount;

  function unmount() {
    onSelect?.(host.alias);
    actions.run(host.alias, 'unmount', { path: host.path });
  }

  function menu(event) {
    openContextMenu(
      event,
      targetMenuItems(target, (key, opts) => actions.run(host.alias, key, { ...opts, path: host.path }), {
        toggleFavorite: () => actions.run(host.alias, 'favorite', { path: host.path, favorite: !target.favorite })
      })
    );
  }
</script>

<!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="item" class:selected oncontextmenu={menu}>
  <button type="button" class="select" aria-current={selected ? 'true' : undefined} onclick={() => onSelect?.(host.alias)}>
    <span class="dot" title="Eingehängt"></span>
    <span class="alias">{target.label}</span>
    {#if host.persistent}<span class="persist-mark" role="img" title="Wird bei der Anmeldung eingehängt" aria-label="dauerhaft">⚓&#xFE0E;</span>{/if}
    {#if error}
      <span class="err-mark" title={error.text} role="img" aria-label={`Fehler: ${error.text}`}>!</span>
    {/if}
  </button>
  <button
    type="button"
    class="toggle"
    title={`${target.label}: ${unmountDef.title}`}
    aria-label={`${target.label}: ${unmountDef.title}`}
    disabled={st.busy}
    onclick={unmount}
  >
    <span aria-hidden="true">{unmountDef.icon}</span>
  </button>
</div>

<style>
  .item {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--card);
    padding-right: 0.3rem;
  }

  .item.selected {
    border-color: var(--accent);
    box-shadow: inset 3px 0 0 var(--accent);
  }

  .select {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.45rem 0.6rem;
    border: 0;
    background: transparent;
    color: var(--fg);
    cursor: pointer;
    text-align: left;
    font: inherit;
  }

  .alias {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--ok);
    flex-shrink: 0;
  }

  .err-mark {
    padding: 0 0.4rem;
    border-radius: 999px;
    background: var(--err-bg);
    color: var(--err-fg);
    font-weight: 700;
    font-size: 0.8rem;
  }

  .toggle {
    padding: 0.2rem 0.45rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
  }

  .toggle:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .persist-mark {
    color: var(--accent);
    font-size: 0.9rem;
    flex-shrink: 0;
  }
</style>
