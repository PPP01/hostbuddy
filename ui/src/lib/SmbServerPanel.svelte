<script>
  import { onMount, untrack } from 'svelte';
  import { endpointLabel, targetMenuItems, smbServerRows, smbBrowserOpenByDefault, smbPanelSections } from './viewModel.js';
  import { mountTarget } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import HostActions from './HostActions.svelte';
  import SmbIcon from './SmbIcon.svelte';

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
    <button
      type="button"
      class="star"
      class:on={row.favorite}
      title={row.favorite ? 'Favorit entfernen' : 'Als Favorit setzen'}
      aria-label={`Favorit: ${row.name}`}
      aria-pressed={row.favorite}
      onclick={() => actions.run(row.host.alias, 'pin', { pinned: !row.favorite })}
    >
      {row.favorite ? '★' : '☆'}
    </button>
    <button
      type="button"
      class="star anchor"
      class:on={row.host.persistent}
      title={row.host.persistent ? 'Nicht mehr dauerhaft' : 'Dauerhaft einhängen (bei jeder Anmeldung)'}
      aria-label={`Dauerhaft: ${row.name}`}
      aria-pressed={row.host.persistent}
      onclick={() => actions.run(row.host.alias, 'persist', { persistent: !row.host.persistent, mounted: row.host.mounted })}
    >
      <span aria-hidden="true">⚓&#xFE0E;</span>
    </button>
    <span class="dot" class:mounted={row.mounted} title={row.mounted ? 'Eingehängt' : 'Nicht eingehängt'}></span>
    <span class="name">{row.name}</span>
    {#if row.host.persistent}<span class="persist-mark" role="img" title="Wird bei der Anmeldung eingehängt" aria-label="dauerhaft">⚓&#xFE0E;</span>{/if}
    <HostActions host={row.host} {actions} {buttonStyle} detail={row.name} />
    {#if row.mounted && (row.host.linkPath || row.host.mountpoint)}
      <span class="mountpoint">Eingehängt unter <code>{row.host.linkPath ?? row.host.mountpoint}</code></span>
    {/if}
  </li>
{/snippet}

<div class="panel">
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <h2 oncontextmenu={serverMenu}>
    <span class="dot big" class:mounted={host.mounted} title={host.mounted ? 'Eingehängt' : 'Nicht eingehängt'}></span>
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
    <p class="note" role="status">Lade Freigaben…</p>
  {:else if loginHint}
    <p class="note" role="status">Anmeldung nötig – mit ↻ laden.</p>
  {/if}
  {#if loadError}
    <p class="err" role="alert">{loadError}</p>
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

  .mountpoint {
    flex-basis: 100%;
    padding-left: 2rem;
    font-size: 0.8rem;
    color: var(--muted);
    overflow-wrap: anywhere;
  }

  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--muted);
    flex-shrink: 0;
  }

  .dot.big {
    width: 12px;
    height: 12px;
  }

  .dot.mounted {
    background: var(--ok);
  }

  .star {
    padding: 0.15rem 0.4rem;
    border: 0;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    font-size: 1rem;
  }

  .star.on {
    color: var(--accent);
  }

  /* Anker: aus = blass, an = kräftiges Blau, damit der Zustand sofort erkennbar ist. */
  .star.anchor {
    opacity: 0.4;
  }

  .star.anchor.on {
    color: var(--accent);
    opacity: 1;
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

  .small[aria-disabled='true'] {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .small.danger {
    color: var(--err-fg);
  }

  .note {
    padding: 0.35rem 0.5rem;
    border-radius: 4px;
    background: var(--warn-bg);
    color: var(--warn-fg);
    font-size: 0.85rem;
  }

  .err {
    padding: 0.35rem 0.5rem;
    border-radius: 4px;
    background: var(--err-bg);
    color: var(--err-fg);
    font-size: 0.85rem;
  }

  .empty {
    color: var(--muted);
    font-size: 0.9rem;
  }

  .persist-mark {
    color: var(--accent);
    font-size: 0.9rem;
    flex-shrink: 0;
  }
</style>
