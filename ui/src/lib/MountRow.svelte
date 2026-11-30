<script>
  import { persistAction } from './viewModel.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import HostActions from './HostActions.svelte';
  import FavoriteToggle from './parts/FavoriteToggle.svelte';
  import PersistToggle from './parts/PersistToggle.svelte';
  import StatusDot from './parts/StatusDot.svelte';
  import MountLocation from './parts/MountLocation.svelte';

  // Eine Zeile für Favoriten-Ordner (auch »/«) und SMB-Freigaben; Aktionen laufen am target.
  // favorite: { on, removeOnly, onToggle }.
  let {
    target,
    actions,
    label = target.label,
    buttonStyle = 'both',
    disabled = false,
    favorite,
    mono = false
  } = $props();

</script>

<!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<li class="row" oncontextmenu={(e) => openContextMenu(e, actions.menuFor(target))}>
  <FavoriteToggle on={favorite.on} {label} {disabled} removeOnly={favorite.removeOnly} onToggle={favorite.onToggle} />
  <PersistToggle
    on={target.persistent}
    {label}
    {disabled}
    onToggle={() => actions.runAt(target, ...persistAction(target))}
  />
  <StatusDot mounted={target.mounted} />
  {#if mono}<code class="name">{label}</code>{:else}<span class="name">{label}</span>{/if}
  <HostActions {target} {actions} {buttonStyle} {disabled} detail={label} />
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
