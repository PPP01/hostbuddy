<script>
  import { ACTIONS, rowMenuItems } from './viewModel.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import SmbIcon from './SmbIcon.svelte';
  import StatusDot from './parts/StatusDot.svelte';
  import PersistMark from './parts/PersistMark.svelte';
  import ErrorMark from './parts/ErrorMark.svelte';

  // Seitenleistenzeile der Spaltenansicht für alle Arten. host ist das Objekt, aus dem target stammt (»Passwort…«
  // braucht den ganzen Eintrag); eine Teilmount-Zeile führt ihre Aktionen mit target.path aus.
  // handle: Ziehgriff der sortierbaren Zone; menuExtra: weitere Menüpunkte (Verlauf).
  let { target, host, selected = false, actions, onSelect, handle, menuExtra = [] } = $props();

  const st = $derived(actions.stateFor(target.alias));
  const error = $derived(actions.visibleError(target));
  // Ein-/Aushängen, wo die Art es kennt (der SMB-Server nicht).
  const toggleKey = $derived(target.actions.find((key) => key === 'mount' || key === 'unmount'));

  function run(key, opts = {}) {
    return actions.runFor(host, key, target.path === undefined ? opts : { ...opts, path: target.path });
  }

  function toggle() {
    onSelect(target.alias);
    run(toggleKey);
  }

  function menu(event) {
    openContextMenu(event, rowMenuItems(target, run, menuExtra));
  }
</script>

<!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="item" class:selected oncontextmenu={menu}>
  {@render handle?.()}
  <button type="button" class="select" aria-current={selected ? 'true' : undefined} onclick={() => onSelect(target.alias)}>
    <StatusDot mounted={target.mounted} />
    {#if target.icon === 'smb'}<SmbIcon decorative />{/if}
    <span class="alias">{target.label}</span>
    {#if target.persistent}<PersistMark />{/if}
    <ErrorMark text={error?.text} />
  </button>
  {#if toggleKey}
    <button
      type="button"
      class="toggle"
      title={`${target.label}: ${ACTIONS[toggleKey].title}`}
      aria-label={`${target.label}: ${ACTIONS[toggleKey].title}`}
      disabled={st.busy}
      onclick={toggle}
    >
      <span aria-hidden="true">{ACTIONS[toggleKey].icon}</span>
    </button>
  {/if}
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
</style>
