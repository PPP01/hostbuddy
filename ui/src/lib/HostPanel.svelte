<script>
  import { hostPanelSections } from './viewModel.js';
  import { KIND, mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import FavoriteList from './FavoriteList.svelte';
  import FolderBrowser from './FolderBrowser.svelte';
  import MountRow from './MountRow.svelte';
  import SmbServerPanel from './SmbServerPanel.svelte';
  import ActionRow from './parts/ActionRow.svelte';
  import DetailHead from './parts/DetailHead.svelte';
  import MountBar from './parts/MountBar.svelte';

  // path: Ordner eines SSH-Hosts (eigene Detailansicht); onSelect: Auswahl ändern (Rücksprung, Pfad einer Zeile).
  // recentExtra(target): weitere Einträge für das »⋯« des Kopfs (»Aus Verlauf entfernen«, falls im Verlauf).
  let {
    host,
    path,
    onSelect,
    recentExtra,
    disabled = false,
    actions,
    api,
    smb = [],
    editMode = false,
    onSmbLoad,
    onSmbRemove,
    onSmbAutoLoad
  } = $props();

  const target = $derived(mountTarget(host, path));
  // Favoriten und eingehängte Ordner ohne Stern (#3): jeder Pfad in genau einer Karte.
  const sections = $derived(hostPanelSections(host));
  const headExtra = $derived(recentExtra?.(target) ?? []);
</script>

{#if target.kind === KIND.SMB_SERVER}
  {#key host.alias}
    <SmbServerPanel
      {host}
      {target}
      {smb}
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
    <!-- Tastatur-Alternative: die Knöpfe und das »⋯« des Kopfs; das Kontextmenü ist eine Mausabkürzung -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div oncontextmenu={(e) => openContextMenu(e, actions.menuFor(target))}>
      <!-- Eingehängter Ordner bzw. Freigabe: der Rücksprung führt zur Ansicht des Servers. -->
      <DetailHead
        {target}
        {actions}
        {disabled}
        extra={headExtra}
        back={target.parent?.label ?? ''}
        onBack={() => onSelect?.({ alias: target.parent.alias, server: target.server })}
      />
    </div>
    <MountBar {target} {actions} {disabled} />
    <ActionRow {target} {actions} />
    {#if target.kind === KIND.SSH}
      <section aria-labelledby="host-favorites">
        <h2 id="host-favorites">
          Favoriten{#if sections.favorites.length > 0}<span class="badge">{sections.favorites.length}</span>{/if}
        </h2>
        <FavoriteList {host} {actions} {disabled} {onSelect} />
      </section>
      {#if sections.mounted.length > 0}
        <section aria-labelledby="host-mounted">
          <h2 id="host-mounted">Eingehängt</h2>
          <ul class="rows">
            {#each sections.mounted as mountedPath (mountedPath)}
              <MountRow target={mountTarget(host, mountedPath)} {actions} label={mountedPath} mono {disabled} {onSelect} />
            {/each}
          </ul>
        </section>
      {/if}
      <section aria-labelledby="host-folders">
        <h2 id="host-folders">Ordner</h2>
        {#key host.alias}
          <FolderBrowser {host} {api} {actions} {disabled} />
        {/key}
      </section>
    {/if}
  </div>
{/if}

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: 20px;
    padding: 8px 12px;
  }

  section {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  h2 {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--gedaempft);
  }

  .badge {
    display: inline-flex;
    align-items: center;
    height: 20px;
    padding: 0 7px;
    border-radius: 999px;
    background: var(--chip);
    color: var(--gedaempft);
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: 0;
  }

  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
    background: var(--flaeche);
    border: 1px solid var(--linie);
    border-radius: 12px;
  }
</style>
