<script>
  import HostRow from './HostRow.svelte';

  let {
    group,
    groups,
    index,
    totalNamed,
    disabled = false,
    api,
    onRefresh,
    onError
  } = $props();

  let renaming = $state(false);
  let newName = $state('');
  let busy = $state(false);

  function startRename() {
    newName = group.name;
    renaming = true;
  }

  async function submitRename(e) {
    e.preventDefault();
    busy = true;
    try {
      await api.renameGroup(group.name, newName.trim());
      renaming = false;
      await onRefresh();
    } catch (err) {
      onError(err.message);
    } finally {
      busy = false;
    }
  }

  async function handleDelete() {
    busy = true;
    try {
      await api.deleteGroup(group.name);
      await onRefresh();
    } catch (err) {
      onError(err.message);
    } finally {
      busy = false;
    }
  }

  async function handleMove(delta) {
    busy = true;
    try {
      await api.moveGroup(group.name, delta);
      await onRefresh();
    } catch (err) {
      onError(err.message);
    } finally {
      busy = false;
    }
  }
</script>

<section class="group-section">
  <header class="group-header">
    {#if renaming}
      <form class="rename-form" onsubmit={submitRename}>
        <input type="text" bind:value={newName} maxlength="40" required disabled={busy} />
        <button type="submit" disabled={busy}>Speichern</button>
        <button type="button" disabled={busy} onclick={() => (renaming = false)}>Abbrechen</button>
      </form>
    {:else}
      <h2>{group.name || 'Ohne Gruppe'}</h2>
      {#if group.name}
        <div class="group-actions">
          <button type="button" disabled={disabled || busy} onclick={startRename}>Umbenennen</button>
          <button type="button" disabled={disabled || busy} onclick={handleDelete}>Löschen</button>
          <button type="button" disabled={disabled || busy || index === 0} onclick={() => handleMove(-1)}>
            Nach oben
          </button>
          <button type="button" disabled={disabled || busy || index >= totalNamed - 1} onclick={() => handleMove(1)}>
            Nach unten
          </button>
        </div>
      {/if}
    {/if}
  </header>

  {#if group.hosts.length === 0}
    <p class="empty">Keine Server in dieser Gruppe.</p>
  {:else}
    <div class="host-list">
      {#each group.hosts as host (host.alias)}
        <HostRow {host} groupName={group.name} {groups} {disabled} {api} {onRefresh} />
      {/each}
    </div>
  {/if}
</section>

<style>
  .group-section {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
    padding: 0.9rem;
    border-radius: 8px;
    background: #f1f5f9;
  }

  .group-header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
  }

  h2 {
    margin: 0;
    font-size: 1.05rem;
    color: #102a43;
  }

  .group-actions,
  .rename-form {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    align-items: center;
  }

  .rename-form input {
    padding: 0.25rem 0.45rem;
    border: 1px solid #cbd2d9;
    border-radius: 4px;
  }

  .group-actions button,
  .rename-form button {
    padding: 0.25rem 0.55rem;
    border: 1px solid #cbd2d9;
    border-radius: 4px;
    background: #fff;
    cursor: pointer;
    font-size: 0.8rem;
  }

  .group-actions button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .host-list {
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
  }

  .empty {
    margin: 0;
    font-size: 0.85rem;
    color: #627d98;
  }
</style>
