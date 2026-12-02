<script>
  import PopupMenu from './PopupMenu.svelte';
  import Icon from './parts/Icon.svelte';

  let { group, disabled = false, editMode = false, api, onRefresh, onError, handle, children } = $props();

  let collapsed = $state(false);
  let renaming = $state(false);
  let newName = $state('');
  let busy = $state(false);

  // Zuklappen: optimistisch, Speicherungen laufen hintereinander.
  let pending = 0;
  let latest = 0;
  let chain = Promise.resolve();

  $effect(() => {
    const server = group.collapsed === true;
    if (pending === 0) collapsed = server;
  });

  $effect(() => {
    if (!editMode) renaming = false;
  });

  function toggle() {
    const previous = collapsed;
    const next = !previous;
    const mine = ++latest;
    const name = group.name;
    collapsed = next;
    pending++;
    chain = chain.then(async () => {
      let failure = '';
      try {
        await api.setGroupCollapsed(name, next);
      } catch (err) {
        if (mine === latest) collapsed = previous;
        failure = err.message || 'Zustand konnte nicht gespeichert werden.';
      } finally {
        pending--;
      }
      // Erst wenn keine weitere Änderung ansteht, die Liste neu laden (hält `group.collapsed` aktuell).
      if (pending === 0) {
        try {
          await onRefresh();
        } catch {
          // Ein fehlgeschlagenes Neuladen ist kein Fehler des Zuklappens.
        }
      }
      // Erst neu laden, dann melden: onRefresh() leert sonst die Meldung wieder.
      if (failure) onError(failure);
    });
  }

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

  async function mutate(fn) {
    busy = true;
    try {
      await fn();
      await onRefresh();
    } catch (err) {
      onError(err.message);
    } finally {
      busy = false;
    }
  }

  const title = $derived(group.name || 'Ohne Gruppe');
  const menuItems = $derived([
    { label: 'Umbenennen', disabled: disabled || busy, onSelect: startRename },
    { label: 'Löschen', disabled: disabled || busy, onSelect: () => mutate(() => api.deleteGroup(group.name)) }
  ]);
</script>

<section class="group">
  <header>
    {#if editMode}
      <!-- Im Bearbeiten-Modus sind alle Gruppen aufgeklappt; vor dem Namen steht der Gruppen-Griff (nur benannte Gruppen). -->
      {@render handle?.()}
      <span class="title">
        <span class="name">{title}</span>
        <span class="count">({group.hosts.length})</span>
      </span>
    {:else}
      <button
        type="button"
        class="toggle"
        aria-expanded={!collapsed}
        title={collapsed ? 'Gruppe aufklappen' : 'Gruppe zuklappen'}
        aria-label={`Gruppe ${title} ${collapsed ? 'aufklappen' : 'zuklappen'}`}
        onclick={toggle}
      >
        <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={14} />
        <span class="name">{title}</span>
        <span class="count">({group.hosts.length})</span>
      </button>
    {/if}

    {#if group.name && editMode}
      {#if renaming}
        <form class="rename" onsubmit={submitRename}>
          <input type="text" bind:value={newName} maxlength="40" required disabled={busy} aria-label="Neuer Name der Gruppe" />
          <button type="submit" disabled={busy}>Speichern</button>
          <button type="button" disabled={busy} onclick={() => (renaming = false)}>Abbrechen</button>
        </form>
      {:else}
        <PopupMenu icon="more" label="" title={`Menü der Gruppe ${group.name}`} items={menuItems} />
      {/if}
    {/if}
  </header>

  {#if editMode || !collapsed}
    {#if !editMode && group.hosts.length === 0}
      <p class="empty">Keine Server in dieser Gruppe.</p>
    {:else}
      <div class="body">
        {@render children?.()}
      </div>
    {/if}
  {/if}
</section>

<style>
  .group {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  header {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  /* Gruppenkopf nach Kombi (.grp): klein, Großbuchstaben, gesperrt, gedämpft. */
  .toggle,
  .title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 8px 6px 4px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--gedaempft);
    font: inherit;
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  .toggle {
    cursor: pointer;
  }

  .toggle:hover {
    color: var(--text);
  }

  .toggle:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: -2px;
  }

  .count {
    font-weight: 500;
  }

  .rename {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    align-items: center;
  }

  .rename input {
    padding: 0.25rem 0.45rem;
    border: 1px solid var(--linie);
    border-radius: 4px;
    background: var(--flaeche);
    color: var(--text);
  }

  .rename button {
    padding: 0.25rem 0.55rem;
    border: 1px solid var(--linie);
    border-radius: 4px;
    background: var(--flaeche-2);
    color: var(--text);
    cursor: pointer;
    font-size: 0.8rem;
  }

  .rename button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .body {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .empty {
    margin: 0 0 0 0.4rem;
    font-size: 0.85rem;
    color: var(--gedaempft);
  }
</style>
