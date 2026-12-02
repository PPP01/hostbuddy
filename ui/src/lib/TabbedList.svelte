<script>
  import { untrack } from 'svelte';
  import { readSetting, writeSetting } from './settings.js';
  import {
    TABS,
    initialTab,
    resolveEntries,
    filterGroups,
    matchesQuery,
    smbShareNames,
    favoriteItems,
    reorderFavorites,
    mountedItems,
    rowTarget
  } from './viewModel.js';
  import MountedSection from './MountedSection.svelte';
  import SortableLayout from './SortableLayout.svelte';
  import PinIcon from './parts/PinIcon.svelte';
  import Button from './parts/Button.svelte';
  import Icon from './parts/Icon.svelte';
  import EntryList from './EntryList.svelte';

  // row(host, handle, menuExtra, path) zeichnet eine Zeile im Reiterinhalt, mountedRow(host, target) eine im Bereich
  // »Eingehängt« (host: der echte Eintrag, target: sein Ziel, bei Teilmounts der Ordner).
  let { view, smb = [], editMode = false, disabled = false, api, onRefresh, onError, onToggleEdit, row, mountedRow } = $props();

  const uid = $props.id();

  // Gewählter Reiter: nur eine ausdrückliche Wahl wird gemerkt; ohne sie entscheidet initialTab.
  function loadTab() {
    try {
      return readSetting(localStorage, 'tab');
    } catch {
      return null;
    }
  }

  function saveTab(id) {
    try {
      writeSetting(localStorage, 'tab', id);
    } catch {
      /* Speicher nicht verfügbar – Reiter gilt nur für diese Sitzung */
    }
  }

  // Startreiter einmalig beim Einblenden; spätere Änderungen an den gepinnten Einträgen wechseln den Reiter nicht.
  let tab = $state(initialTab(loadTab(), untrack(() => view.favorites.filter((e) => e.level === 1).length)));
  // Suchbegriff: bleibt beim Reiterwechsel stehen, wird nicht gespeichert.
  let query = $state('');
  let tabEls = $state([]);

  // Beim Einschalten des Bearbeiten-Modus auf »Alle« wechseln (ohne zu speichern); danach bleibt der Reiterwechsel frei.
  let wasEditing = false;
  $effect(() => {
    const editing = editMode;
    untrack(() => {
      if (editing && !wasEditing) tab = 'all';
      wasEditing = editing;
    });
  });

  // Eingabe für »Gruppe anlegen« in der Bearbeiten-Leiste; endet der Modus, verschwindet sie samt Eingabe.
  let showGroupInput = $state(false);
  let newGroupName = $state('');

  function closeGroupInput() {
    showGroupInput = false;
    newGroupName = '';
  }

  $effect(() => {
    if (!editMode) untrack(closeGroupInput);
  });

  async function createGroup(e) {
    e?.preventDefault();
    const name = newGroupName.trim();
    if (!name) return;
    try {
      await api.createGroup(name);
      closeGroupInput();
      await refreshQuietly();
    } catch (err) {
      onError(err.message);
    }
  }

  const filtering = $derived(query.trim() !== '');
  const mounted = $derived(mountedItems(view.groups, smb));

  // Links stehen nur gepinnte Einträge (Stufe 1); Stufe 2 (nur Stern) erscheint im rechten Panel.
  const pinnedEntries = $derived(view.favorites.filter((e) => e.level === 1));
  const pinnedRows = $derived(resolveEntries(pinnedEntries, view.groups, smb));
  const pinnedVisible = $derived(favoriteItems(pinnedRows.filter((r) => matchesQuery(r.host, query, smbShareNames(r.host, smb), r.path))));

  const recentRows = $derived(resolveEntries(view.recent, view.groups, smb));
  // Gleiches ID-Schema wie bei den Favoriten; der Zeitpunkt steht als Tooltip am Eintrag.
  const recentVisible = $derived(
    favoriteItems(recentRows.filter((r) => matchesQuery(r.host, query))).map((item) => ({
      ...item,
      title: `Eingehängt am ${new Date(item.entry.at).toLocaleString('de-DE')}`
    }))
  );

  const allView = $derived(filtering ? { ...view, groups: filterGroups(view.groups, query, smb) } : view);

  function select(id) {
    tab = id;
    saveTab(id);
  }

  function onTabKeydown(e, index) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = (index + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length;
    select(TABS[next].id);
    tabEls[next]?.focus();
  }

  function onQueryKeydown(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    query = '';
  }

  async function refreshQuietly() {
    try {
      await onRefresh();
    } catch {
      // Ein fehlgeschlagenes Neuladen meldet App selbst.
    }
  }

  // Erst neu laden, dann melden: ein gelungenes Neuladen leert die Fehlermeldung in App.
  async function mutate(task, message) {
    try {
      await task();
    } catch (err) {
      await refreshQuietly();
      onError(err?.message || message);
      return;
    }
    await refreshQuietly();
  }

  // Gesendet wird die Liste der gepinnten Einträge: ausgeblendete Einträge behalten ihre Position (gleiche Menge für den Server).
  function reorder(visibleEntries) {
    return mutate(
      () => api.setFavoritesOrder(reorderFavorites(pinnedEntries, visibleEntries)),
      'Die Reihenfolge der gepinnten Einträge konnte nicht gespeichert werden.'
    );
  }

  const recentMenu = (entry) => [
    {
      label: 'Aus Verlauf entfernen',
      onSelect: () => mutate(() => api.deleteRecent(entry), 'Der Eintrag konnte nicht entfernt werden.')
    }
  ];

  function clearRecent() {
    mutate(() => api.clearRecent(), 'Der Verlauf konnte nicht geleert werden.');
  }
</script>

{#snippet pinnedRow(item, handle)}
  {@render row(item.host, handle, undefined, item.path)}
{/snippet}

{#snippet recentRow(item)}
  {@render row(item.host, undefined, recentMenu(item.entry))}
{/snippet}

<div class="tabbed">
  <!-- »Eingehängt« steht über Filter und Reitern und ist von beiden deutlich abgesetzt; ungefiltert in allen Reitern. -->
  {#if mounted.length > 0}
    <div class="mounted-block">
      <MountedSection hosts={mounted}>
        {#each mounted as item (item.key)}
          {@render mountedRow(item.host, rowTarget(item))}
        {/each}
      </MountedSection>
    </div>
  {/if}

  <input
    class="filter"
    type="search"
    placeholder="Filtern…"
    aria-label="Server filtern"
    autocomplete="off"
    spellcheck="false"
    bind:value={query}
    onkeydown={onQueryKeydown}
  />

  <div class="tabrow">
  <div class="tabs" role="tablist" aria-label="Serverlisten">
    {#each TABS as t, i (t.id)}
      <button
        type="button"
        role="tab"
        id={`${uid}-tab-${t.id}`}
        aria-selected={tab === t.id}
        aria-controls={`${uid}-panel`}
        tabindex={tab === t.id ? 0 : -1}
        class:active={tab === t.id}
        bind:this={tabEls[i]}
        onclick={() => select(t.id)}
        onkeydown={(e) => onTabKeydown(e, i)}
      >
        {#if t.icon === 'pin'}<PinIcon />{/if}
        {t.label}
      </button>
    {/each}
  </div>
  </div>

  {#if tab === 'all' && !editMode}
    <div class="sort-btn"><Button size="sm" icon="drag" label="Sortieren" {disabled} onclick={onToggleEdit} /></div>
  {/if}

  {#if editMode}
    <div class="editbar">
      <span class="editlabel"><Icon name="drag" size={14} />Gruppen sortieren</span>
      {#if showGroupInput}
        <form class="new-group" onsubmit={createGroup}>
          <!-- svelte-ignore a11y_autofocus -->
          <input
            type="text"
            bind:value={newGroupName}
            placeholder="Name der Gruppe"
            aria-label="Name der neuen Gruppe"
            maxlength="40"
            autofocus
            onkeydown={(e) => e.key === 'Escape' && closeGroupInput()}
          />
          <Button size="sm" variant="primary" label="Anlegen" onclick={createGroup} />
          <Button size="sm" variant="ghost" label="Abbrechen" onclick={closeGroupInput} />
        </form>
      {:else}
        <Button size="sm" icon="add" label="Gruppe anlegen" {disabled} onclick={() => (showGroupInput = true)} />
      {/if}
      <div class="editend"><Button size="sm" variant="primary" label="Fertig" onclick={onToggleEdit} /></div>
    </div>
  {/if}

  <div class="panel" role="tabpanel" id={`${uid}-panel`} aria-labelledby={`${uid}-tab-${tab}`}>
    {#if tab === 'pinned'}
      <EntryList
        items={pinnedVisible}
        sortable={!filtering}
        emptyText={pinnedRows.length === 0
          ? 'Noch nichts gepinnt – im rechten Panel oder per Rechtsklick pinnen.'
          : 'Keine Treffer.'}
        onReorder={reorder}
        row={pinnedRow}
      />
    {:else if tab === 'recent'}
      <EntryList
        items={recentVisible}
        emptyText={recentRows.length === 0 ? 'Noch nichts über die App eingehängt.' : 'Keine Treffer.'}
        row={recentRow}
      />
      {#if view.recent.length > 0}
        <button type="button" class="clear" onclick={clearRecent}>Verlauf leeren</button>
      {/if}
    {:else if filtering && allView.groups.length === 0}
      <p class="empty">Keine Treffer.</p>
    {:else}
      <SortableLayout view={allView} editMode={editMode && !filtering} {disabled} {api} {onRefresh} {onError} {row} />
    {/if}
  </div>
</div>

<style>
  .tabbed {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .mounted-block {
    padding-bottom: 1rem;
    border-bottom: 2px solid var(--line);
  }

  .filter {
    width: 100%;
    box-sizing: border-box;
    padding: 0.4rem 0.6rem;
    border: 1px solid var(--btn-line);
    border-radius: 6px;
    background: var(--card);
    color: var(--fg);
    font: inherit;
  }

  .filter:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .tabrow {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-top: -0.5rem;
    border-bottom: 1px solid var(--line);
  }

  .tabs {
    display: flex;
    gap: 0.25rem;
    flex: 1;
    min-width: 0;
  }

  .sort-btn {
    align-self: flex-end;
    margin-top: -0.5rem;
  }

  .editbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border-radius: 10px;
    background: var(--akzentflaeche);
  }

  .editlabel {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    font-weight: 500;
    color: var(--akzenttext);
  }

  .editend {
    margin-left: auto;
  }

  .new-group {
    display: flex;
    gap: 6px;
    align-items: center;
  }

  .new-group input {
    height: 28px;
    box-sizing: border-box;
    padding: 0 8px;
    border: 1px solid var(--linie);
    border-radius: 7px;
    background: var(--flaeche);
    color: var(--text);
    font: inherit;
    font-size: 12.5px;
  }

  .tabs button {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.35rem 0.7rem;
    border: 1px solid transparent;
    border-bottom: 0;
    border-radius: 6px 6px 0 0;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    font: inherit;
    margin-bottom: -1px;
  }

  .tabs button.active {
    border-color: var(--line);
    background: var(--card);
    color: var(--fg);
    font-weight: 600;
  }

  .tabs button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .panel {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  /* Der globale Leertext (theme.css) ist kleiner; hier bleibt die Listenschrift. */
  .empty {
    margin: 0;
    padding: 0.5rem 0.4rem;
    color: var(--muted);
    font-size: inherit;
  }

  .clear {
    align-self: flex-start;
    padding: 0.25rem 0.6rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
    font-size: 0.85rem;
  }
</style>
