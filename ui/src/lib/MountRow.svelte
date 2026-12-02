<script>
  import { configLocked, persistAction, markAction, starLevel, pinLevel } from './viewModel.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import HostActions from './HostActions.svelte';
  import FavoriteToggle from './parts/FavoriteToggle.svelte';
  import PinToggle from './parts/PinToggle.svelte';
  import PersistToggle from './parts/PersistToggle.svelte';
  import StatusDot from './parts/StatusDot.svelte';
  import MountLocation from './parts/MountLocation.svelte';

  // Eine Zeile für Favoriten-Ordner (auch »/«) und SMB-Freigaben; Aktionen laufen am target.
  // removeOnly: der Stern kann nur entfernen (Favoritenliste). disabled (SSH-Konfiguration unvollständig) sperrt nur Stern und Anker
  // eines SSH-Ziels (configLocked); die Knöpfe bleiben bedienbar.
  let {
    target,
    actions,
    label = target.label,
    disabled = false,
    removeOnly = false,
    mono = false
  } = $props();

  const locked = $derived(configLocked(target, disabled));
</script>

<!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<li class="row" oncontextmenu={(e) => openContextMenu(e, actions.menuFor(target))}>
  {#if target.canFavorite}
    <FavoriteToggle
      on={target.favorite}
      {label}
      disabled={locked}
      {removeOnly}
      onToggle={() => actions.runAt(target, ...markAction(target, starLevel(target)))}
    />
  {/if}
  {#if target.canPin}
    <PinToggle on={target.pinned} {label} disabled={locked} onToggle={() => actions.runAt(target, ...markAction(target, pinLevel(target)))} />
  {/if}
  <PersistToggle
    on={target.persistent}
    {label}
    disabled={locked}
    onToggle={() => actions.runAt(target, ...persistAction(target))}
  />
  <StatusDot mounted={target.mounted} />
  {#if mono}<code class="name">{label}</code>{:else}<span class="name">{label}</span>{/if}
  <HostActions {target} {actions} detail={label} />
  <MountLocation {target} />
</li>

<style>
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    padding: 0.25rem 0.4rem;
    border: 1px solid var(--line);
    border-radius: 4px;
  }

  .row :global(.host-actions) {
    margin-left: auto;
  }

  .name {
    flex: 1;
    min-width: 8rem;
    overflow-wrap: anywhere;
  }

  .row :global(.mount-location) {
    flex-basis: 100%;
    padding-left: 2rem;
    font-size: 0.8rem;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
</style>
