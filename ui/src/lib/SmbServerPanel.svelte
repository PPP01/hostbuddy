<script>
  import { onMount, untrack } from 'svelte';
  import { findSmbData, smbServerRows, smbBrowserOpenByDefault, smbPanelSections } from './viewModel.js';
  import { mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import MountRow from './MountRow.svelte';
  import Button from './parts/Button.svelte';
  import DetailHead from './parts/DetailHead.svelte';

  // target: Ziel des Servers; seine Beschriftung steht im Kopf. onSelect: Name einer Freigabe öffnet ihre Ansicht.
  let {
    host,
    target,
    smb = [],
    disabled = false,
    actions,
    onLoad,
    onRemove,
    onEdit,
    onAutoLoad,
    onSelect
  } = $props();

  // Stilles Nachladen beim Öffnen nur ohne Favoriten und ohne Eingehängtes; die Anzeige hängt nicht davon ab.
  const autoLoad = untrack(() => smbBrowserOpenByDefault(host, smb));
  let loading = $state(false);
  let loginHint = $state(false);
  let loadError = $state('');

  const data = $derived(findSmbData(smb, host.host));
  const sharesKnown = $derived(data?.loaded === true);
  const rows = $derived(smbServerRows(host, smb));
  const sections = $derived(smbPanelSections(rows));
  const favoriteRows = $derived(sections.favorites);
  const mountedRows = $derived(sections.mounted);
  const shareRows = $derived(sections.shares);
  const server = $derived({ host: host.host, user: host.user, domain: host.domain });

  // Beim Auswählen nie ein Anmeldedialog: ein stilles Laden, bei fehlender Anmeldung nur ein Hinweis.
  onMount(() => {
    if (!autoLoad || sharesKnown || !onAutoLoad) return;
    let alive = true;
    loading = true;
    (async () => {
      try {
        const result = await onAutoLoad(server);
        if (!alive) return;
        loginHint = result?.login === true;
        loadError = result?.message ?? '';
      } finally {
        if (alive) loading = false;
      }
    })();
    return () => {
      alive = false;
    };
  });

  // Läuft schon ein Laden (auch das automatische), nicht erneut: App.svelte würde den zweiten Aufruf
  // sofort verwerfen, und dessen finally setzte `loading` zu früh zurück.
  async function reload() {
    if (loading) return;
    loginHint = false;
    loadError = '';
    loading = true;
    try {
      return await onLoad?.(server);
    } finally {
      loading = false;
    }
  }

  // Entfernen nur nach Rückfrage; der Server braucht keinen Sperrzustand, `disabled` sperrt wie bisher.
  let confirmRemove = $state(false);
  // Bearbeiten (auch Umbenennen) geht nur, solange keine Freigabe des Servers eingehängt ist.
  const editReason = $derived(host.mounted ? 'Erst aushängen.' : undefined);
  const headExtra = $derived([
    { label: 'Bearbeiten …', disabled: disabled || editReason !== undefined, title: editReason, onSelect: () => onEdit?.(host) },
    { label: 'Server entfernen …', disabled, onSelect: () => (confirmRemove = true) }
  ]);

  function remove() {
    confirmRemove = false;
    onRemove?.(server);
  }
</script>

{#snippet shareList(list)}
  <ul class="rows">
    {#each list as row (row.host.alias.toLowerCase())}
      <MountRow target={mountTarget(row.host)} {actions} label={row.name} {disabled} {onSelect} />
    {/each}
  </ul>
{/snippet}

<div class="panel">
  <!-- Tastatur-Alternative: die Knöpfe und das »⋯« des Kopfs; das Kontextmenü ist eine Mausabkürzung -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div oncontextmenu={(e) => openContextMenu(e, actions.menuFor(target))}>
    <DetailHead {target} {actions} {disabled} badge="SMB" extra={headExtra} />
  </div>

  {#if loading}
    <p class="note-warn" role="status">Lade Freigaben…</p>
  {:else if loginHint}
    <p class="note-warn" role="status">Anmeldung nötig – zum Anmelden die Freigaben neu laden.</p>
  {/if}
  {#if loadError}
    <p class="note-err" role="alert">{loadError}</p>
  {/if}

  {#if favoriteRows.length > 0}
    <section aria-labelledby="smb-favorites">
      <h2 id="smb-favorites">Favoriten<span class="badge">{favoriteRows.length}</span></h2>
      {@render shareList(favoriteRows)}
    </section>
  {/if}

  {#if mountedRows.length > 0}
    <section aria-labelledby="smb-mounted">
      <h2 id="smb-mounted">Eingehängt</h2>
      {@render shareList(mountedRows)}
    </section>
  {/if}

  <section aria-labelledby="smb-shares">
    <h2 id="smb-shares">
      Weitere Freigaben
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        icon="reload"
        label={`Freigaben von ${host.host} neu laden`}
        title="Freigaben neu laden"
        disabled={loading}
        onclick={reload}
      />
    </h2>
    {#if shareRows.length > 0}
      {@render shareList(shareRows)}
    {:else if sharesKnown}
      <p class="empty">Keine weiteren Freigaben.</p>
    {:else if !loading && !loginHint}
      <p class="empty">Noch nicht geladen – die Freigaben neu laden.</p>
    {/if}
  </section>
</div>

<ConfirmDialog
  open={confirmRemove}
  title={`${host.host} entfernen?`}
  text={`Der Server verschwindet aus HostBuddy – samt gemerkten Freigaben${host.hasPassword ? ' und dem im Schlüsselbund gemerkten Passwort' : ''}. Eingehängte Freigaben werden dabei nicht ausgehängt und bleiben bis zum Aushängen im Dateisystem eingehängt.`}
  confirmLabel="Entfernen"
  danger
  onConfirm={remove}
  onCancel={() => (confirmRemove = false)}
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

  p {
    margin: 0;
  }

  .empty {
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
