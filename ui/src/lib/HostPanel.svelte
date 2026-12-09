<script>
  import { hostPanelSections, tildePath } from './viewModel.js';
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
    onSmbEdit,
    onSmbAutoLoad,
    onEditHost,
    onDeleteHost,
    onAdoptHost,
    onSetConfigOnly,
    home = null
  } = $props();

  const target = $derived(mountTarget(host, path));
  // Favoriten und eingehängte Ordner ohne Stern (#3): jeder Pfad in genau einer Karte.
  const sections = $derived(hostPanelSections(host));
  // Eigene Einträge bearbeitet man direkt; fremde (andere Dateien) erst nach dem Übernehmen (Rückfrage).
  // Gesperrt: unvollständige Konfiguration, Block mit mehreren Aliasen; eingehängt nur dort, wo es etwas ändert.
  let confirmDelete = $state(false);
  let confirmAdopt = $state(false);
  const foreign = $derived(host.managed === false);
  const hostItems = $derived.by(() => {
    if (target.kind !== KIND.SSH) return [];
    const busy = host.mounted || host.mounts.length > 0;
    const shared = host.sharedBlock === true;
    const sharedReason = 'Teilt sich den Eintrag mit anderen Aliasen.';
    const reasonFor = (ignoreBusy) =>
      shared ? sharedReason : busy && !ignoreBusy ? 'Erst aushängen.' : undefined;
    const editReason = reasonFor(foreign);
    const removeReason = reasonFor(false);
    // Umschalten (#18) gilt auch für fremde Hosts: es ändert nur den HostBuddy-Zustand, nicht die SSH-Datei.
    const configOnlyReason = !host.configOnly && busy ? 'Erst aushängen.' : undefined;
    return [
      {
        label: 'Bearbeiten …',
        disabled: disabled || editReason !== undefined,
        title: editReason,
        onSelect: () => (foreign ? (confirmAdopt = true) : onEditHost?.(host))
      },
      {
        label: host.configOnly ? 'Als Server nutzen' : 'Nur Konfiguration',
        disabled: disabled || configOnlyReason !== undefined,
        title: configOnlyReason,
        onSelect: () => onSetConfigOnly?.(host, !host.configOnly)
      },
      {
        label: 'Server entfernen …',
        disabled: disabled || removeReason !== undefined,
        title: removeReason,
        onSelect: () => (confirmDelete = true)
      }
    ];
  });
  const sourceLabel = $derived(foreign ? tildePath(host.sourceFile, home) : '~/.ssh/hostbuddy.config');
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
      onEdit={onSmbEdit}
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
    {#if target.configOnly}
      <p class="note">Nur Konfiguration – HostBuddy bietet für diesen Eintrag keine Server-Aktionen an, z. B. weil er nur für git den Schlüssel festlegt.</p>
    {:else}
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
    {/if}
  </div>
{/if}

<ConfirmDialog
  open={confirmDelete}
  title={`${host.alias} entfernen?`}
  text={`Der Eintrag wird aus ${sourceLabel} gelöscht (eine Sicherung bleibt)${host.hasPassword ? ', samt dem im Schlüsselbund gemerkten Passwort' : ''}. Favoriten, Pins und Gruppenzuordnung verschwinden mit.`}
  confirmLabel="Entfernen"
  danger
  onConfirm={() => {
    confirmDelete = false;
    onDeleteHost?.(host);
  }}
  onCancel={() => (confirmDelete = false)}
/>

<ConfirmDialog
  open={confirmAdopt}
  title={`${host.alias} in HostBuddy übernehmen?`}
  text={`Der Eintrag zieht aus ${sourceLabel} nach ~/.ssh/hostbuddy.config um (beide Dateien werden vorher gesichert). Er steht dann vor allen Einträgen in ~/.ssh/config, auch vor Host *: Seine Werte haben damit Vorrang vor allgemeinen Vorgaben.`}
  confirmLabel="Übernehmen"
  onConfirm={() => {
    confirmAdopt = false;
    onAdoptHost?.(host);
  }}
  onCancel={() => (confirmAdopt = false)}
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

  .note {
    margin: 0;
    color: var(--gedaempft);
    font-size: 13.5px;
    line-height: 1.5;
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
