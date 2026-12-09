<script>
  import { untrack } from 'svelte';
  import { readSetting, writeSetting } from './settings.js';
  import {
    TABS,
    initialTab,
    resolveEntries,
    filterGroups,
    filterConfigOnly,
    matchesQuery,
    smbShareNames,
    favoriteItems,
    reorderFavorites,
    mutateAndRefresh,
    recentMenuExtra
  } from './viewModel.js';
  import SortableLayout from './SortableLayout.svelte';
  import Button from './parts/Button.svelte';
  import Icon from './parts/Icon.svelte';
  import EntryList from './EntryList.svelte';

  // row(host, handle, menuExtra, path, pinMark) zeichnet eine Zeile im Reiterinhalt; pinMark false blendet das
  // Pinned-Kennzeichen aus (im Reiter »Pinned« ist jeder Eintrag gepinnt).
  // query: Suchbegriff aus dem Suchfeld der Kopfzeile (App). Mit Suchbegriff stehen die Treffer aller drei Reiter
  // untereinander; ein Klick auf einen Reiter zeigt nur dessen Treffer.
  let {
    view,
    smb = [],
    editMode = false,
    disabled = false,
    api,
    onRefresh,
    onError,
    onToggleEdit,
    row,
    query = ''
  } = $props();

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
  let tabEls = $state([]);

  const filtering = $derived(query.trim() !== '');

  // Reiterfilter während der Suche, getrennt vom gemerkten Reiter: null = Treffer aller drei Reiter untereinander.
  // Jede neue Suche beginnt ohne Filter; nach der Suche gilt wieder der gemerkte Reiter.
  let searchTab = $state(null);
  $effect(() => {
    if (!filtering) untrack(() => (searchTab = null));
  });
  // Angezeigter Inhalt: ein Reiter oder null (alle Abschnitte).
  const current = $derived(filtering ? searchTab : tab);

  // Beim Einschalten des Bearbeiten-Modus auf »Alle« wechseln (ohne zu speichern); danach bleibt der Reiterwechsel frei.
  let wasEditing = false;
  $effect(() => {
    const editing = editMode;
    untrack(() => {
      if (editing && !wasEditing) {
        tab = 'all';
        if (filtering) searchTab = 'all';
      }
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

  // Links stehen nur gepinnte Einträge (Stufe 1); Stufe 2 (nur Stern) erscheint im rechten Panel.
  const pinnedEntries = $derived(view.favorites.filter((e) => e.level === 1));
  const pinnedRows = $derived(resolveEntries(pinnedEntries, view.groups, smb));
  const pinnedVisible = $derived(favoriteItems(pinnedRows.filter((r) => matchesQuery(r.host, query, smbShareNames(r.host, smb), r.path))));

  const recentRows = $derived(resolveEntries(view.recent, view.groups, smb));
  // Gleiches ID-Schema wie bei den Favoriten; der Zeitpunkt steht als Tooltip am Eintrag.
  const recentVisible = $derived(
    favoriteItems(recentRows.filter((r) => matchesQuery(r.host, query, smbShareNames(r.host, smb), r.path))).map((item) => ({
      ...item,
      title: `Eingehängt am ${new Date(item.entry.at).toLocaleString('de-DE')}`
    }))
  );

  const allView = $derived(filtering ? { ...view, groups: filterGroups(view.groups, query, smb) } : view);

  // Bereich »Nur Konfiguration« (#18): eingeklappt, solange nicht gesucht wird; nur lokaler Zustand.
  let configOnlyOpen = $state(false);
  const configOnlyVisible = $derived(filterConfigOnly(view.configOnly ?? [], query));
  const configOnlyShown = $derived(filtering || configOnlyOpen);

  // Ohne Suche: Reiter wählen und merken. Mit Suche: nur nach dem Reiter filtern, ein zweiter Klick hebt das auf.
  function select(id) {
    if (filtering) {
      searchTab = searchTab === id ? null : id;
      return;
    }
    tab = id;
    saveTab(id);
  }

  function onTabKeydown(e, index) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = (index + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length;
    if (filtering) searchTab = TABS[next].id;
    else select(TABS[next].id);
    tabEls[next]?.focus();
  }

  async function refreshQuietly() {
    try {
      await onRefresh();
    } catch {
      // Ein fehlgeschlagenes Neuladen meldet App selbst.
    }
  }

  // Erst neu laden, dann melden: ein gelungenes Neuladen leert die Fehlermeldung in App.
  const mutate = (task, message) => mutateAndRefresh(task, message, { onRefresh, onError });

  // Gesendet wird die Liste der gepinnten Einträge: ausgeblendete Einträge behalten ihre Position (gleiche Menge für den Server).
  function reorder(visibleEntries) {
    return mutate(
      () => api.setFavoritesOrder(reorderFavorites(pinnedEntries, visibleEntries)),
      'Die Reihenfolge der gepinnten Einträge konnte nicht gespeichert werden.'
    );
  }

  const recentMenu = (entry) => recentMenuExtra(view.recent, entry, { api, onRefresh, onError });

  function clearRecent() {
    mutate(() => api.clearRecent(), 'Der Verlauf konnte nicht geleert werden.');
  }
</script>

{#snippet pinnedRow(item, handle)}
  {@render row(item.host, handle, undefined, item.path, false)}
{/snippet}

{#snippet recentRow(item)}
  {@render row(item.host, undefined, recentMenu(item.entry))}
{/snippet}

{#snippet pinnedList()}
  <EntryList
    items={pinnedVisible}
    sortable={!filtering}
    emptyText={pinnedRows.length === 0
      ? 'Noch nichts gepinnt – in der Detailansicht oder per Rechtsklick pinnen.'
      : 'Keine Treffer.'}
    onReorder={reorder}
    row={pinnedRow}
  />
{/snippet}

{#snippet recentList()}
  <EntryList
    items={recentVisible}
    emptyText={recentRows.length === 0 ? 'Noch nichts über die App eingehängt.' : 'Keine Treffer.'}
    row={recentRow}
  />
{/snippet}

{#snippet allList()}
  {#if filtering && allView.groups.length === 0 && configOnlyVisible.length === 0}
    <p class="empty">Keine Treffer.</p>
  {:else}
    {#if !filtering || allView.groups.length > 0}
      <SortableLayout view={allView} editMode={editMode && !filtering} {disabled} {api} {onRefresh} {onError} {row} />
    {/if}
    {#if !editMode && configOnlyVisible.length > 0}
      <!-- Nicht Teil von Drag & Drop: die Hosts stehen nicht in den Gruppen. -->
      <section class="config-only">
        <header>
          <button
            type="button"
            class="toggle"
            aria-expanded={configOnlyShown}
            aria-controls={`${uid}-config-only`}
            title={configOnlyShown ? 'Bereich zuklappen' : 'Bereich aufklappen'}
            aria-label={`Nur Konfiguration ${configOnlyShown ? 'zuklappen' : 'aufklappen'}`}
            disabled={filtering}
            onclick={() => (configOnlyOpen = !configOnlyOpen)}
          >
            <Icon name={configOnlyShown ? 'chevronDown' : 'chevronRight'} size={14} />
            <span class="name">Nur Konfiguration</span>
            <span class="count">({configOnlyVisible.length})</span>
          </button>
        </header>
        {#if configOnlyShown}
          <div id={`${uid}-config-only`} class="body">
            {#each configOnlyVisible as host (host.alias)}
              {@render row(host)}
            {/each}
          </div>
        {/if}
      </section>
    {/if}
  {/if}
{/snippet}

<div class="tabbed">
  <div class="seg" role="tablist" aria-label="Serverlisten">
    {#each TABS as t, i (t.id)}
      <button
        type="button"
        role="tab"
        id={`${uid}-tab-${t.id}`}
        aria-selected={current === t.id}
        aria-controls={`${uid}-panel`}
        tabindex={current === t.id || (current === null && i === 0) ? 0 : -1}
        class:on={current === t.id}
        bind:this={tabEls[i]}
        onclick={() => select(t.id)}
        onkeydown={(e) => onTabKeydown(e, i)}
      >
        {t.label}
      </button>
    {/each}
  </div>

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

  <div
    class="panel"
    role="tabpanel"
    id={`${uid}-panel`}
    aria-labelledby={current ? `${uid}-tab-${current}` : undefined}
    aria-label={current ? undefined : 'Suchtreffer'}
  >
    {#if current === null}
      <!-- Suche ohne Reiterfilter: Treffer je Reiter untereinander; Abschnitte ohne Treffer entfallen. -->
      {@const allHits = allView.groups.length > 0 || configOnlyVisible.length > 0}
      {#if pinnedVisible.length === 0 && recentVisible.length === 0 && !allHits}
        <p class="empty">Keine Treffer.</p>
      {/if}
      {#if pinnedVisible.length > 0}
        <section class="hits">
          <h3><Icon name="pinned" size={14} filled />Pinned</h3>
          {@render pinnedList()}
        </section>
      {/if}
      {#if recentVisible.length > 0}
        <section class="hits">
          <h3><Icon name="recent" size={14} />Zuletzt</h3>
          {@render recentList()}
        </section>
      {/if}
      {#if allHits}
        <section class="hits">
          <h3><Icon name="host" size={14} />Alle</h3>
          {@render allList()}
        </section>
      {/if}
    {:else if current === 'pinned'}
      {@render pinnedList()}
    {:else if current === 'recent'}
      {@render recentList()}
      {#if view.recent.length > 0}
        <div class="clear"><Button size="sm" icon="close" label="Verlauf leeren" onclick={clearRecent} /></div>
      {/if}
    {:else}
      {@render allList()}
    {/if}
  </div>
</div>

<style>
  /* Füllt die Seitenleiste: Suche, Reiter und Bearbeiten-Leiste stehen fest, nur .panel scrollt. */
  .tabbed {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .seg,
  .editbar {
    flex: none;
  }

  /* Segment-Schalter nach Kombi (.seg). */
  .seg {
    display: flex;
    gap: 2px;
    padding: 3px;
    border-radius: 8px;
    background: var(--chip);
  }

  .seg button {
    flex: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 28px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--gedaempft);
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
  }

  .seg button.on {
    background: var(--flaeche-2);
    color: var(--text);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
  }

  .seg button:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: -2px;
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

  /* Einziger Scrollbereich der Seitenleiste. Der negative Rand schiebt ihn bis an deren Kanten, damit die
     Scrollleiste rechts außen sitzt; der Innenabstand gibt den Inhalt wieder auf die alte Breite zurück. */
  .panel {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    margin: 0 -12px;
    padding: 0 12px 12px;
    overflow-y: auto;
  }

  /* Abschnitte der Suche (Pinned, Zuletzt, Alle): Kopf wie im Überblick, aber in Textfarbe, damit er sich von
     den gedämpften Gruppenköpfen abhebt; ab dem zweiten Abschnitt mit Trennlinie. */
  .hits {
    display: flex;
    flex-direction: column;
  }

  .hits + .hits {
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid var(--linie);
  }

  .hits h3 {
    margin: 0 0 2px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 6px;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--text);
  }

  /* Der globale Leertext (theme.css) ist kleiner; hier bleibt die Listenschrift. */
  .empty {
    margin: 0;
    padding: 0.5rem 0.4rem;
    color: var(--gedaempft);
    font-size: inherit;
  }

  /* Kopf wie ein Gruppenkopf (GroupBlock). */
  .config-only {
    display: flex;
    flex-direction: column;
  }

  .config-only .toggle {
    display: inline-flex;
    align-items: center;
    align-self: flex-start;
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
    cursor: pointer;
  }

  .config-only .toggle:hover:not(:disabled) {
    color: var(--text);
  }

  .config-only .toggle:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: -2px;
  }

  .config-only .toggle:disabled {
    cursor: default;
  }

  .config-only .count {
    font-weight: 500;
  }

  /* Wie in den Gruppen (GroupBlock): die Hosts leicht eingerückt. */
  .config-only .body {
    display: flex;
    flex-direction: column;
    padding-left: 12px;
  }

  .clear {
    align-self: flex-start;
    margin-top: 4px;
  }
</style>
