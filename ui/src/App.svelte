<script>
  import { createApi } from './lib/api.js';
  import GroupSection from './lib/GroupSection.svelte';
  import NewServerDialog from './lib/NewServerDialog.svelte';

  const api = createApi();

  let view = $state({ groups: [], complete: true });
  let keys = $state([]);
  let loading = $state(true);
  let globalError = $state('');
  let newGroupName = $state('');
  let showNewServer = $state(false);

  const namedGroups = $derived(
    view.groups.filter((g) => g.name !== '').map((g) => g.name)
  );

  async function refresh() {
    try {
      const [hostsData, keysData] = await Promise.all([api.hosts(), api.keys()]);
      view = hostsData;
      keys = keysData;
      globalError = '';
    } catch (err) {
      globalError = err.message || 'Daten konnten nicht geladen werden.';
    } finally {
      loading = false;
    }
  }

  async function handleCreateGroup(e) {
    e.preventDefault();
    const name = newGroupName.trim();
    if (!name) return;
    try {
      await api.createGroup(name);
      newGroupName = '';
      await refresh();
    } catch (err) {
      globalError = err.message;
    }
  }

  $effect(() => {
    refresh();
    const es = new EventSource('/api/events');
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        refresh();
      }
    };
    // Ein Fensterwechsel (Alt+Tab) löst nicht immer visibilitychange aus, focus schon.
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onVisibility);
    return () => {
      es.close();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onVisibility);
    };
  });
</script>

<main>
  <header class="topbar">
    <h1>ssh-mounter</h1>
    <div class="topbar-actions">
      <form class="new-group" onsubmit={handleCreateGroup}>
        <input
          type="text"
          bind:value={newGroupName}
          placeholder="Neue Gruppe"
          maxlength="40"
          disabled={!view.complete}
        />
        <button type="submit" disabled={!view.complete}>Gruppe anlegen</button>
      </form>
      <button type="button" class="primary" disabled={!view.complete} onclick={() => (showNewServer = true)}>
        Neuer Server
      </button>
    </div>
  </header>

  {#if !view.complete}
    <div class="warning" role="alert">
      Die SSH-Konfiguration konnte nicht vollständig gelesen werden. Änderungen sind gesperrt.
    </div>
  {/if}

  {#if globalError}
    <div class="error" role="alert">{globalError}</div>
  {/if}

  {#if loading}
    <p class="status">Lade Serverliste…</p>
  {:else if view.groups.length === 0}
    <p class="status">Keine Hosts gefunden.</p>
  {:else}
    <div class="groups">
      {#each view.groups as group, i (group.name)}
        <GroupSection
          {group}
          groups={namedGroups}
          index={i}
          totalNamed={namedGroups.length}
          disabled={!view.complete}
          {api}
          onRefresh={refresh}
          onError={(msg) => (globalError = msg)}
        />
      {/each}
    </div>
  {/if}

  <NewServerDialog
    open={showNewServer}
    groups={namedGroups}
    {keys}
    {api}
    onClose={() => (showNewServer = false)}
    onCreated={refresh}
  />
</main>

<style>
  :global(body) {
    margin: 0;
    font-family: system-ui, -apple-system, sans-serif;
    background: #f8fafc;
    color: #102a43;
  }

  main {
    max-width: 1100px;
    margin: 0 auto;
    padding: 1rem;
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .topbar {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
  }

  h1 {
    margin: 0;
    font-size: 1.4rem;
  }

  .topbar-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }

  .new-group {
    display: flex;
    gap: 0.4rem;
  }

  .new-group input {
    padding: 0.35rem 0.55rem;
    border: 1px solid #cbd2d9;
    border-radius: 4px;
  }

  button {
    padding: 0.4rem 0.75rem;
    border: 1px solid #cbd2d9;
    border-radius: 4px;
    background: #fff;
    cursor: pointer;
  }

  button.primary {
    background: #1d4ed8;
    border-color: #1d4ed8;
    color: #fff;
  }

  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .warning {
    padding: 0.7rem 0.9rem;
    border-radius: 6px;
    background: #fff4e5;
    color: #8d2b0b;
    border: 1px solid #f7c948;
  }

  .error {
    padding: 0.7rem 0.9rem;
    border-radius: 6px;
    background: #fde8e8;
    color: #9b1c1c;
  }

  .groups {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .status {
    color: #627d98;
  }
</style>
