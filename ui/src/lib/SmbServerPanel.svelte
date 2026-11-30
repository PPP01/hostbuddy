<script>
  import { onMount, untrack } from 'svelte';
  import { favoriteAction, findSmbData, smbServerRows, smbBrowserOpenByDefault, smbPanelSections } from './viewModel.js';
  import { mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import HostActions from './HostActions.svelte';
  import MountRow from './MountRow.svelte';
  import SmbIcon from './SmbIcon.svelte';
  import StatusDot from './parts/StatusDot.svelte';

  // target: Ziel des Servers; seine Beschriftung steht im Kopf (die kompakte »Eingehängt«-Zeile behält ihre).
  let {
    host,
    target,
    smb = [],
    buttonStyle = 'both',
    disabled = false,
    editMode = false,
    actions,
    onLoad,
    onRemove,
    onAutoLoad
  } = $props();

  // Anfangszustand nach den Favoriten; danach nur noch per Knopf.
  let browserOpen = $state(untrack(() => smbBrowserOpenByDefault(host, smb)));
  let loading = $state(false);
  let loginHint = $state(false);
  let loadError = $state('');

  const data = $derived(findSmbData(smb, host.host));
  const sharesKnown = $derived(data?.loaded === true);
  const rows = $derived(smbServerRows(host, smb, { browserOpen }));
  const sections = $derived(smbPanelSections(rows));
  const favoriteRows = $derived(sections.favorites);
  const mountedRows = $derived(sections.mounted);
  const shareRows = $derived(sections.shares);
  const server = $derived({ host: host.host, user: host.user, domain: host.domain });

  // Beim Auswählen nie ein Anmeldedialog: ein stilles Laden, bei fehlender Anmeldung nur ein Hinweis.
  onMount(() => {
    if (!browserOpen || sharesKnown || !onAutoLoad) return;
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

  function toggleBrowser() {
    browserOpen = !browserOpen;
    if (browserOpen && !sharesKnown) reload();
  }
</script>

{#snippet shareRow(row)}
  {@const share = mountTarget(row.host)}
  <MountRow
    target={share}
    {actions}
    label={row.name}
    {buttonStyle}
    {disabled}
    favorite={{ on: row.favorite, onToggle: () => actions.runAt(share, ...favoriteAction(share)) }}
  />
{/snippet}

{#snippet shareList(list)}
  <ul class="rows">
    {#each list as row (row.host.alias.toLowerCase())}
      {@render shareRow(row)}
    {/each}
  </ul>
{/snippet}

<div class="panel">
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <h2 oncontextmenu={(e) => openContextMenu(e, actions.menuFor(target))}>
    <StatusDot mounted={target.mounted} size="lg" />
    <SmbIcon decorative />
    {target.label}
    <span class="server-actions"><HostActions {target} {actions} {buttonStyle} /></span>
  </h2>
  <p class="endpoint">{target.endpoint}</p>
  {#if editMode}
    <div class="tools">
      <button
        type="button"
        class="small danger"
        aria-label={`Server ${host.host} entfernen`}
        aria-disabled={disabled ? 'true' : undefined}
        onclick={() => !disabled && onRemove?.(server)}
      >
        Server entfernen
      </button>
    </div>
  {/if}

  {#if loading}
    <p class="note-warn" role="status">Lade Freigaben…</p>
  {:else if loginHint}
    <p class="note-warn" role="status">Anmeldung nötig – mit ↻ laden.</p>
  {/if}
  {#if loadError}
    <p class="note-err" role="alert">{loadError}</p>
  {/if}

  <section class="part">
    <h3>Favoriten</h3>
    {#if favoriteRows.length === 0}
      <p class="empty">Noch keine Favoriten – im Browser mit ☆ setzen.</p>
    {:else}
      {@render shareList(favoriteRows)}
    {/if}
  </section>

  {#if mountedRows.length > 0}
    <section class="part">
      <h3>Eingehängt</h3>
      {@render shareList(mountedRows)}
    </section>
  {/if}

  <section class="part">
    <div class="head">
      <h3>
        <button type="button" class="toggle" aria-expanded={browserOpen} onclick={toggleBrowser}>
          <span aria-hidden="true">{browserOpen ? '▾' : '▸'}</span> Freigaben
        </button>
      </h3>
      <button
        type="button"
        class="small"
        title="Freigaben laden"
        aria-label={`Freigaben von ${host.host} laden`}
        aria-disabled={loading ? 'true' : undefined}
        onclick={() => !loading && reload()}
      >
        <span aria-hidden="true">↻</span>
      </button>
    </div>
    {#if shareRows.length > 0}
      {@render shareList(shareRows)}
    {:else if browserOpen && !loading && !loginHint}
      <p class="empty">{sharesKnown ? 'Keine weiteren Freigaben.' : 'Noch keine Freigaben geladen – mit ↻ laden.'}</p>
    {/if}
  </section>
</div>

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

  .server-actions {
    margin-left: auto;
  }

  h3 {
    margin: 0;
    font-size: 1rem;
  }

  p {
    margin: 0;
  }

  .endpoint {
    color: var(--muted);
    font-family: monospace;
  }

  .tools {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }

  .part {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .head {
    display: flex;
    align-items: center;
    gap: 0.4rem;
  }

  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .small,
  .toggle {
    padding: 0.25rem 0.55rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
    font-size: 0.85rem;
  }

  .toggle {
    font-size: 1rem;
    font-weight: 600;
    border-color: transparent;
    background: transparent;
    padding-left: 0;
  }

  .small.danger {
    color: var(--err-fg);
  }
</style>
