<script>
  import { onMount, untrack } from 'svelte';
  import { endpointLabel, targetMenuItems, smbServerRows, smbBrowserOpenByDefault, smbPanelSections } from './viewModel.js';
  import { mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import HostActions from './HostActions.svelte';
  import SmbIcon from './SmbIcon.svelte';
  import FavoriteToggle from './parts/FavoriteToggle.svelte';
  import PersistToggle from './parts/PersistToggle.svelte';
  import StatusDot from './parts/StatusDot.svelte';
  import MountLocation from './parts/MountLocation.svelte';

  let {
    host,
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

  const data = $derived(smb.find((s) => s.host.toLowerCase() === host.host.toLowerCase()));
  const sharesKnown = $derived(data?.loaded === true);
  const rows = $derived(smbServerRows(host, smb, { browserOpen }));
  const sections = $derived(smbPanelSections(rows));
  const favoriteRows = $derived(sections.favorites);
  const mountedRows = $derived(sections.mounted);
  const shareRows = $derived(sections.shares);
  const server = $derived({ host: host.host, user: host.user, domain: host.domain });
  const target = $derived(mountTarget(host));

  // Beim Auswählen nie ein Anmeldedialog: ein stilles Laden, bei fehlender Anmeldung nur ein Hinweis.
  onMount(async () => {
    if (!browserOpen || sharesKnown || !onAutoLoad) return;
    loading = true;
    try {
      const result = await onAutoLoad(server);
      loginHint = result?.login === true;
      loadError = result?.message ?? '';
    } finally {
      loading = false;
    }
  });

  function reload() {
    loginHint = false;
    loadError = '';
    return onLoad?.(server);
  }

  function serverMenu(event) {
    openContextMenu(event, targetMenuItems(target, (key, opts) => actions.runFor(host, key, opts)));
  }

  function toggleBrowser() {
    browserOpen = !browserOpen;
    if (browserOpen && !sharesKnown) reload();
  }
</script>

{#snippet shareRow(row)}
  <li class="row">
    <FavoriteToggle on={row.favorite} label={row.name} onToggle={() => actions.run(row.host.alias, 'pin', { pinned: !row.favorite })} />
    <PersistToggle
      on={row.host.persistent}
      label={row.name}
      onToggle={() => actions.run(row.host.alias, 'persist', { persistent: !row.host.persistent, mounted: row.host.mounted })}
    />
    <StatusDot mounted={row.mounted} />
    <span class="name">{row.name}</span>
    <HostActions host={row.host} {actions} {buttonStyle} detail={row.name} />
    <MountLocation target={mountTarget(row.host)} />
  </li>
{/snippet}

<div class="panel">
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <h2 oncontextmenu={serverMenu}>
    <StatusDot mounted={host.mounted} size="lg" />
    <SmbIcon decorative />
    {target.label}
    <span class="server-actions"><HostActions {host} {actions} {buttonStyle} /></span>
  </h2>
  <p class="endpoint">{endpointLabel(host)}</p>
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
      <ul class="rows">
        {#each favoriteRows as row (row.host.alias.toLowerCase())}
          {@render shareRow(row)}
        {/each}
      </ul>
    {/if}
  </section>

  {#if mountedRows.length > 0}
    <section class="part">
      <h3>Eingehängt</h3>
      <ul class="rows">
        {#each mountedRows as row (row.host.alias.toLowerCase())}
          {@render shareRow(row)}
        {/each}
      </ul>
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
      <ul class="rows">
        {#each shareRows as row (row.host.alias.toLowerCase())}
          {@render shareRow(row)}
        {/each}
      </ul>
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
