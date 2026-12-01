<script>
  import { configLocked, starAction, pinAction, persistAction, hostPanelSections } from './viewModel.js';
  import { KIND, mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import HostActions from './HostActions.svelte';
  import FavoriteList from './FavoriteList.svelte';
  import FolderBrowser from './FolderBrowser.svelte';
  import MountRow from './MountRow.svelte';
  import SmbServerPanel from './SmbServerPanel.svelte';
  import FavoriteToggle from './parts/FavoriteToggle.svelte';
  import PinToggle from './parts/PinToggle.svelte';
  import PersistToggle from './parts/PersistToggle.svelte';
  import StatusDot from './parts/StatusDot.svelte';
  import MountLocation from './parts/MountLocation.svelte';
  import MountTargetLine from './parts/MountTargetLine.svelte';

  // path: Ordner eines SSH-Hosts (eigene Detailansicht); onSelect: Auswahl ändern (Server-Knopf).
  let {
    host,
    path,
    onSelect,
    disabled = false,
    actions,
    buttonStyle = 'both',
    api,
    smb = [],
    editMode = false,
    onSmbLoad,
    onSmbRemove,
    onSmbAutoLoad
  } = $props();

  const target = $derived(mountTarget(host, path));
  const locked = $derived(configLocked(target, disabled));
  // Eingehängte Ordner ohne Stern (#3): bleiben sichtbar und lassen sich hier wieder favorisieren.
  const mountedPaths = $derived(hostPanelSections(host).mounted);
</script>

{#if target.kind === KIND.SMB_SERVER}
  {#key host.alias}
    <SmbServerPanel
      {host}
      {target}
      {smb}
      {buttonStyle}
      {disabled}
      {editMode}
      {actions}
      onLoad={onSmbLoad}
      onRemove={onSmbRemove}
      onAutoLoad={onSmbAutoLoad}
    />
  {/key}
{:else}
  <div class="panel">
    <!-- Tastatur-Alternative: die Knöpfe des Panels; das Menü ist eine Mausabkürzung -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <h2 oncontextmenu={(e) => openContextMenu(e, actions.menuFor(target))}>
      <StatusDot mounted={target.mounted} partial={target.partial} size="lg" />
      {#if target.parent}
        <!-- Eingehängter Ordner bzw. Freigabe: der Server führt zu seiner eigenen Ansicht.
             Das span hält Knopf und Pfad zusammen (sonst trennt sie der Abstand der Flex-Überschrift). -->
        <span>
          <button
            type="button"
            class="parent-link"
            title={`Zum Server ${target.parent.label}`}
            onclick={() => onSelect?.({ alias: target.parent.alias, server: target.server })}
          >{target.parent.label}</button>: {target.subPath}
        </span>
      {:else}
        {target.label}
      {/if}
      {#if target.canFavorite}
        <FavoriteToggle on={target.favorite} label={target.label} disabled={locked} onToggle={() => actions.runAt(target, ...starAction(target))} />
      {/if}
      {#if target.canPin}
        <PinToggle on={target.pinned} label={target.label} disabled={locked} onToggle={() => actions.runAt(target, ...pinAction(target))} />
      {/if}
      <PersistToggle on={target.persistent} label={target.label} disabled={locked} onToggle={() => actions.runAt(target, ...persistAction(target))} />
    </h2>
    <p class="endpoint">{target.endpoint}</p>
    <MountLocation {target} />
    <MountTargetLine {target} {actions} disabled={locked} />
    <div class="actions">
      <HostActions {target} {actions} {buttonStyle} panelHead />
    </div>
    {#if target.kind === KIND.SSH}
      <section class="part">
        <h3>Favoriten</h3>
        <FavoriteList {host} {actions} {buttonStyle} {disabled} />
      </section>
      {#if mountedPaths.length > 0}
        <section class="part">
          <h3>Eingehängt</h3>
          <ul class="rows">
            {#each mountedPaths as mountedPath (mountedPath)}
              <MountRow target={mountTarget(host, mountedPath)} {actions} label={mountedPath} mono {buttonStyle} {disabled} />
            {/each}
          </ul>
        </section>
      {/if}
      {#key host.alias}
        <FolderBrowser {host} {api} {actions} {buttonStyle} {disabled} />
      {/key}
    {/if}
  </div>
{/if}

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    padding: 1rem;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--card);
  }

  h2 {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
    font-size: 1.2rem;
    overflow-wrap: anywhere;
  }

  /* Server-Teil der Überschrift als erkennbarer Knopf (gleiche Schrift wie die Überschrift). */
  .parent-link {
    padding: 0 0.4rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .parent-link:hover,
  .parent-link:focus-visible {
    border-color: var(--accent);
  }

  h3 {
    margin: 0 0 0.4rem;
    font-size: 1rem;
  }

  .part {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  p {
    margin: 0;
  }

  .endpoint {
    color: var(--muted);
    font-family: monospace;
  }

  .panel > :global(.mount-location),
  .panel > :global(.mount-target) {
    font-size: 0.9rem;
  }

  .actions :global(.host-actions) {
    align-items: flex-start;
  }

  .actions :global(.host-actions .action-bar) {
    justify-content: flex-start;
  }
</style>
