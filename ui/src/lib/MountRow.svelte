<script>
  import { targetMenuItems } from './viewModel.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import HostActions from './HostActions.svelte';
  import FavoriteToggle from './parts/FavoriteToggle.svelte';
  import PersistToggle from './parts/PersistToggle.svelte';
  import StatusDot from './parts/StatusDot.svelte';
  import MountLocation from './parts/MountLocation.svelte';

  // Eine Zeile für Favoriten-Ordner (path = roher Favoritenpfad, auch »/«) und SMB-Freigaben (ohne path).
  // host ist das Objekt, aus dem target stammt; favorite: { on, removeOnly, onToggle }.
  let {
    target,
    host,
    actions,
    path,
    label = target.label,
    buttonStyle = 'both',
    disabled = false,
    favorite,
    mono = false
  } = $props();

  const folder = $derived(path !== undefined);

  // Der rohe Pfad geht unverändert an actions.run.
  function run(key, opts = {}) {
    return actions.run(host.alias, key, folder ? { ...opts, path } : opts);
  }

  function menu(event) {
    openContextMenu(
      event,
      targetMenuItems(target, run, folder ? { isFavorite: favorite.on, toggleFavorite: favorite.onToggle } : {})
    );
  }
</script>

<!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<li class="row" oncontextmenu={menu}>
  <FavoriteToggle on={favorite.on} {label} {disabled} removeOnly={favorite.removeOnly} onToggle={favorite.onToggle} />
  <PersistToggle
    on={target.persistent}
    {label}
    {disabled}
    onToggle={() => run('persist', { persistent: !target.persistent, mounted: target.mounted })}
  />
  <StatusDot mounted={target.mounted} />
  {#if mono}<code class="name">{label}</code>{:else}<span class="name">{label}</span>{/if}
  <HostActions {host} {actions} {path} {buttonStyle} {disabled} detail={label} />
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
