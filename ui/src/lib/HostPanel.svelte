<script>
  import { hostPanelSections } from './viewModel.js';
  import { KIND, mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import FavoriteList from './FavoriteList.svelte';
  import FolderBrowser from './FolderBrowser.svelte';
  import MountRow from './MountRow.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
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
    onSmbLoad,
    onSmbRemove,
    onSmbAutoLoad,
    onEditHost,
    onDeleteHost
  } = $props();

  const target = $derived(mountTarget(host, path));
  // Favoriten und eingehängte Ordner ohne Stern (#3): jeder Pfad in genau einer Karte.
  const sections = $derived(hostPanelSections(host));
  // Bearbeiten und Entfernen nur für Einträge der eigenen Datei und nur ausgehängt (die Wirkung steht beim Server).
  let confirmDelete = $state(false);
  const hostItems = $derived.by(() => {
    if (target.kind !== KIND.SSH) return [];
    const reason = host.managed === false
      ? 'Nur Einträge aus ~/.ssh/hostdock.config lassen sich hier ändern.'
      : host.mounted || host.mounts.length > 0
        ? 'Erst aushängen.'
        : undefined;
    const locked = disabled || reason !== undefined;
    return [
      { label: 'Bearbeiten …', disabled: locked, title: reason, onSelect: () => onEditHost?.(host) },
      { label: 'Server entfernen …', disabled: locked, title: reason, onSelect: () => (confirmDelete = true) }
    ];
  });
  const headExtra = $derived([...(recentExtra?.(target) ?? []), ...hostItems]);
  const isFolder = $derived(target.kind === KIND.SSH_FOLDER);
</script>

{#snippet partOf()}
  <!-- Unterzeile eines eingehängten Teils: Ordner mit Zugang des Hosts, Freigabe nur mit dem Server. -->
  {isFolder ? 'Ordner' : 'Freigabe'} auf <strong>{target.parent?.label}</strong>
  {#if isFolder}· <span class="mono">{target.endpoint}</span>{/if}
{/snippet}

{#if target.kind === KIND.SMB_SERVER}
  {#key host.alias}
    <SmbServerPanel
      {host}
      {target}
      {smb}
      {disabled}
      {actions}
      onLoad={onSmbLoad}
      onRemove={onSmbRemove}
      onAutoLoad={onSmbAutoLoad}
      {onSelect}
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
        subtitle={target.parent ? partOf : undefined}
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
    {:else if isFolder}
      <section aria-labelledby="folder-subs">
        <h2 id="folder-subs">Unterordner</h2>
        {#key target.key}
          <FolderBrowser {host} {api} {actions} {disabled} root={target.path} startOpen />
        {/key}
      </section>
    {/if}
  </div>
{/if}

<ConfirmDialog
  open={confirmDelete}
  title={`${host.alias} entfernen?`}
  text="Der Eintrag wird aus ~/.ssh/hostdock.config gelöscht (eine Sicherung bleibt), samt gespeichertem Passwort. Favoriten, Pins und Gruppenzuordnung verschwinden mit."
  confirmLabel="Entfernen"
  danger
  onConfirm={() => {
    confirmDelete = false;
    onDeleteHost?.(host);
  }}
  onCancel={() => (confirmDelete = false)}
/>

<style>
  /* Innenabstand setzt die Spalte (ColumnsView .right). */
  .panel {
    display: flex;
    flex-direction: column;
    gap: 20px;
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

  strong {
    color: var(--text);
    font-weight: 600;
  }

  .mono {
    font-family: var(--font-mono);
    font-size: 12.5px;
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
