<script>
  import { tick } from 'svelte';
  import { createApi } from './lib/api.js';
  import { DEFAULT_SETTINGS, resolveTheme, findEntry, resolveSelection, findHostInGroups, smbEntries, withFavorites, mountedItems, targetInfo, needsLogin, loginErrorText } from './lib/viewModel.js';
  import { smbServerAlias } from './lib/mountTarget.js';
  import MountStrip from './lib/MountStrip.svelte';
  import ColumnsView from './lib/ColumnsView.svelte';
  import { createHostActions } from './lib/hostActions.svelte.js';
  import HostDialog from './lib/HostDialog.svelte';
  import SmbServerDialog from './lib/SmbServerDialog.svelte';
  import LoginDialog from './lib/LoginDialog.svelte';
  import SettingsDialog from './lib/SettingsDialog.svelte';
  import PopupMenu from './lib/PopupMenu.svelte';
  import Button from './lib/parts/Button.svelte';
  import ErrorCard from './lib/parts/ErrorCard.svelte';
  import Icon from './lib/parts/Icon.svelte';
  import CodeOpenDialog from './lib/CodeOpenDialog.svelte';
  import MountTargetDialog from './lib/MountTargetDialog.svelte';
  import { createOpenings } from './lib/openings.js';
  import ContextMenu from './lib/ContextMenu.svelte';
  import { closeContextMenu } from './lib/contextMenu.svelte.js';

  const api = createApi();

  let view = $state({ groups: [], configOnly: [], favorites: [], persistent: [], targets: [], mountBase: '~/mnt', mountBaseMigration: null, recent: [], complete: true, codeOpened: false, settings: { ...DEFAULT_SETTINGS } });
  let keys = $state([]);
  let loading = $state(true);
  let globalError = $state('');
  // Hinweis des Servers nach einer Anmeldung (z. B. Ordner nicht gefunden) – kein Fehler, bleibt bis »Schließen«.
  let globalNote = $state('');
  // Dialog für SSH-Hosts: editHost = null legt neu an, sonst wird dieser Host bearbeitet.
  let showHostDialog = $state(false);
  let editHost = $state(null);
  let showSettings = $state(false);
  let showSmbServer = $state(false);
  // Zu bearbeitender SMB-Server; null = neuen anlegen.
  let editSmb = $state(null);
  let smb = $state([]);
  let login = $state(null);
  let editMode = $state(false);
  // Auswahl der Spaltenansicht: { alias, path?, server } oder null (siehe resolveSelection/selectionMark).
  let selection = $state(null);
  // Suchfeld der Seitenleiste: per Lupe in der Kopfzeile ein- und ausblenden, startet ausgeblendet.
  let searchOpen = $state(false);
  // Suchbegriff des Felds in der Kopfzeile; gefiltert wird in der Seitenleiste (TabbedList).
  let query = $state('');
  let lensEl = $state();
  let searchEl = $state();
  // Breite der Seitenleiste (von ColumnsView gemessen): Stift und Lupe stehen rechtsbündig über ihr.
  let sideWidth = $state(0);
  let serverCodeOpened = false;

  // `codeOpened` gilt nur aufwärts: ein spätes, älteres Neuladen setzt es nicht zurück.
  // Gestartete Aufrufe abzüglich fehlgeschlagener: bleibt einer übrig (laufend oder gelungen),
  // setzt ein Fehler den Wert nicht zurück.
  let codeStarts = 0;
  let codeFailures = 0;
  let codeRequest = $state(null);
  // Eigenes Mount-Ziel (#9): offene Anfrage des Ziel-Dialogs oder null.
  let targetRequest = $state(null);
  const targetOpenings = createOpenings();
  let resolveCodeRequest = null;

  function settleCodeRequest(mode) {
    const resolve = resolveCodeRequest;
    resolveCodeRequest = null;
    codeRequest = null;
    resolve?.(mode);
  }

  // Erster Klick: kein Dialog (undefined). Danach ein Promise; ein älteres offenes wird mit null beendet.
  function askCodeMode(alias, path) {
    if (!view.codeOpened) {
      // Sofort markieren: ein zweiter Klick im selben Tick darf nicht ebenfalls als erster gelten.
      view.codeOpened = true;
      return undefined;
    }
    settleCodeRequest(null);
    return new Promise((resolve) => {
      resolveCodeRequest = resolve;
      codeRequest = { alias, path };
    });
  }

  const actions = createHostActions(api, () => refresh(), {
    askCodeMode,
    onLogin: (req) => (login = buildLoginRequest(req)),
    findHost: (alias) => findEntry(view.groups, smbHostEntries, alias, view.configOnly),
    isConfigComplete: () => view.complete,
    findMountTarget: (entry) => targetInfo(view.targets, entry),
    onEditTarget: (req) => (targetRequest = { ...req, no: targetOpenings.open() }),
    mountBase: () => view.mountBase,
    onCodeOpenStarted: () => {
      codeStarts++;
      view.codeOpened = true;
    },
    onCodeOpenFailed: () => {
      codeFailures++;
      if (codeStarts === codeFailures && !serverCodeOpened) view.codeOpened = false;
    }
  });

  const smbServers = $derived(withFavorites(smb.map((s) => ({ ...s, shares: s.shares ?? [] })), view.favorites, view.persistent));
  const smbHostEntries = $derived(smbEntries(smbServers));
  const mounted = $derived(mountedItems(view.groups, smbServers));
  // Spaltenansicht sichtbar (nicht beim Laden und nicht ohne jeden Host); nur dann gibt es Stift und Lupe.
  const columnsShown = $derived(
    !loading && (view.groups.length > 0 || view.configOnly.length > 0 || smb.length > 0 || editMode)
  );

  const namedGroups = $derived(
    view.groups.filter((g) => g.name !== '').map((g) => g.name)
  );

  async function refresh() {
    try {
      // Ein SMB-Fehler darf die SSH-Liste nie blockieren.
      const [hostsData, keysData, smbData] = await Promise.all([
        api.hosts(),
        api.keys(),
        api.smb().catch(() => ({ servers: [] }))
      ]);
      serverCodeOpened = serverCodeOpened || Boolean(hostsData.codeOpened);
      view = {
        ...hostsData,
        configOnly: hostsData.configOnly ?? [],
        favorites: hostsData.favorites ?? [],
        persistent: hostsData.persistent ?? [],
        targets: hostsData.targets ?? [],
        recent: hostsData.recent ?? [],
        codeOpened: view.codeOpened || serverCodeOpened,
        settings: { ...DEFAULT_SETTINGS, ...(hostsData.settings ?? {}) }
      };
      keys = keysData;
      smb = smbData.servers ?? [];
      if (selection && !resolveSelection(view.groups, smbHostEntries, selection, view.configOnly)) selection = null;
      // Jedes Neuladen kommt hier vorbei: veraltete Aushänge-Fehler endgültig verwerfen.
      actions.discardStale();
      globalError = '';
    } catch (err) {
      globalError = err.message || 'Daten konnten nicht geladen werden.';
    } finally {
      loading = false;
    }
  }

  // Reichert eine Login-Anfrage mit Serverdaten aus dem lokalen Zustand an.
  function buildLoginRequest(req) {
    if (req.kind === 'smb') {
      const server = smb.find((s) => s.host === req.host);
      return {
        kind: 'smb',
        mode: req.mode,
        host: req.host,
        share: req.share ?? null,
        user: req.user ?? server?.user ?? '',
        domain: req.domain ?? server?.domain ?? '',
        hasPassword: req.hasPassword ?? server?.hasPassword ?? false,
        error: req.error || '',
        ...(req.persistent ? { persistent: true } : {})
      };
    }
    // SSH
    return {
      kind: 'ssh',
      mode: req.mode,
      alias: req.alias,
      ...(req.path ? { path: req.path } : {}),
      hasPassword: req.hasPassword ?? false,
      error: req.error || '',
      ...(req.persistent ? { persistent: true } : {})
    };
  }

  // Einfache Doppelklick-Sperre je Aktion und Server.
  const smbBusy = new Set();
  async function guarded(key, task) {
    if (smbBusy.has(key)) return;
    smbBusy.add(key);
    try {
      await task();
    } finally {
      smbBusy.delete(key);
    }
  }

  // Freigaben laden; fehlen Zugangsdaten, erscheint der Anmeldedialog.
  function onSmbLoad(server, creds) {
    return guarded(`load:${server.host}`, async () => {
      try {
        await api.smbShares(server.host, creds);
        await refresh();
      } catch (err) {
        if (needsLogin(err)) {
          login = buildLoginRequest({ kind: 'smb', mode: 'auth', host: server.host, share: null, error: loginErrorText(err) });
        } else {
          globalError = err.message || 'Freigaben konnten nicht geladen werden.';
        }
      }
    });
  }

  // Stilles Laden beim Auswählen: nie ein Anmeldedialog; das Panel zeigt Hinweis oder Fehler.
  async function onSmbAutoLoad(server) {
    const key = `load:${server.host}`;
    if (smbBusy.has(key)) return null;
    smbBusy.add(key);
    try {
      await api.smbShares(server.host);
      await refresh();
      return null;
    } catch (err) {
      if (needsLogin(err)) return { login: true };
      return { message: err.message || 'Freigaben konnten nicht geladen werden.' };
    } finally {
      smbBusy.delete(key);
    }
  }

  function onSmbRemove(server) {
    return guarded(`remove:${server.host}`, async () => {
      try {
        await api.removeSmbServer(server.host);
        await refresh();
      } catch (err) {
        globalError = err.message || 'Server konnte nicht entfernt werden.';
      }
    });
  }

  function openSmbDialog(server) {
    editSmb = server;
    showSmbServer = true;
  }

  // Nach dem Umbenennen zeigt die Auswahl auf den neuen Host, sonst spränge die Ansicht weg.
  async function handleSmbServerSaved({ oldHost, newHost, note }) {
    if (selection?.alias === smbServerAlias(oldHost)) {
      const alias = smbServerAlias(newHost);
      selection = { ...selection, alias, server: alias };
    }
    globalNote = note;
    await refresh();
  }

  function openHostDialog(host) {
    editHost = host;
    showHostDialog = true;
  }

  // Nach dem Umbenennen zeigt die Auswahl auf den neuen Alias, sonst spränge die Ansicht weg.
  async function handleHostSaved({ oldAlias, newAlias, note }) {
    if (oldAlias && oldAlias !== newAlias && selection?.alias === oldAlias) selection = { ...selection, alias: newAlias };
    globalNote = note;
    await refresh();
  }

  // Fremden Host in die eigene Datei holen, dann den Bearbeiten-Dialog öffnen. Fehler landen in globalError.
  function onAdoptHost(host) {
    return guarded(`adopt:${host.alias}`, async () => {
      try {
        await api.adoptHost(host.alias);
      } catch (err) {
        globalError = err.message || 'Server konnte nicht übernommen werden.';
        return;
      }
      await refresh();
      const adopted = findHostInGroups(view.groups, host.alias, view.configOnly);
      if (adopted) openHostDialog(adopted);
    });
  }

  // Nur-Konfiguration umschalten (#18); die Auswahl bleibt, der Host wechselt nur die Liste.
  function onSetConfigOnly(host, configOnly) {
    return guarded(`configOnly:${host.alias}`, async () => {
      try {
        await api.setConfigOnly(host.alias, configOnly);
        await refresh();
      } catch (err) {
        // Erst neu laden (leert die Meldung), dann melden.
        await refresh();
        globalError = err.message || 'Die Kennzeichnung konnte nicht geändert werden.';
      }
    });
  }

  function onDeleteHost(host) {
    return guarded(`delete:${host.alias}`, async () => {
      try {
        const result = await api.deleteHost(host.alias);
        globalNote = result?.note ?? '';
        await refresh();
      } catch (err) {
        globalError = err.message || 'Server konnte nicht entfernt werden.';
      }
    });
  }

  // Neuer SMB-Server: Freigaben laden, mit dem eingegebenen Passwort (falls vorhanden).
  async function handleSmbServerCreated(host, creds) {
    await refresh();
    await onSmbLoad({ host }, creds);
  }

  // Wirft bei falschen Zugangsdaten, damit der Dialog offen bleibt und die Meldung zeigt.
  async function submitLogin(creds) {
    const req = login;
    if (!req) return;
    let note = '';
    globalNote = '';
    try {
      if (req.mode === 'store') {
        // Passwort im Schlüsselbund ablegen
        if (req.kind === 'smb') {
          await api.setSmbPassword({ host: req.host, password: creds.password, user: creds.user, domain: creds.domain });
        } else {
          await api.setHostPassword(req.alias, creds.password);
        }
      } else if (req.kind === 'smb') {
        // SMB-Authentifizierung
        if (req.share) {
          note = (await api.smbMount(req.host, req.share, creds))?.note ?? '';
        } else {
          note = (await api.smbShares(req.host, creds))?.note ?? '';
        }
      } else {
        // SSH-Authentifizierung
        note = (await api.mount(req.alias, { password: creds.password, save: creds.save }, req.path))?.note ?? '';
      }
    } catch (err) {
      if (needsLogin(err)) throw err;
      login = null;
      globalError = err.message || 'Anmeldung fehlgeschlagen.';
      return;
    }
    login = null;
    await refresh();
    globalNote = note;
  }

  async function removeLogin() {
    const req = login;
    if (!req) return;
    try {
      if (req.kind === 'smb') {
        await api.deleteSmbPassword(req.host);
      } else {
        await api.deleteHostPassword(req.alias);
      }
    } catch (err) {
      // Kein Neuladen nach Fehler: refresh() würde globalError löschen.
      login = null;
      globalError = err.message || 'Passwort konnte nicht entfernt werden.';
      return;
    }
    login = null;
    await refresh();
  }

  function endEditMode() {
    editMode = false;
  }

  // Lupe an: Feld fokussieren (ausdrücklich, denn autofocus greift nicht, solange die Lupe den Fokus hat).
  // Lupe aus: Suchbegriff leeren, sonst filterte ein unsichtbarer Begriff weiter.
  async function toggleSearch() {
    searchOpen = !searchOpen;
    if (!searchOpen) {
      query = '';
      return;
    }
    await tick();
    searchEl?.focus();
  }

  // Escape leert erst den Suchbegriff und schließt danach die Suche; der Fokus geht zurück auf die Lupe.
  async function onQueryKeydown(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    if (query !== '') {
      query = '';
      return;
    }
    toggleSearch();
    await tick();
    lensEl?.focus();
  }

  function toggleEditMode() {
    if (editMode) endEditMode();
    else editMode = true;
  }

  // Unvollständig gelesene Konfiguration: Änderungen sind gesperrt, der Bearbeiten-Modus endet.
  $effect(() => {
    if (!view.complete) endEditMode();
  });

  $effect(() => {
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.theme = resolveTheme(view.settings.theme, mql.matches);
    };
    apply();
    mql.addEventListener('change', apply);
    return () => mql.removeEventListener('change', apply);
  });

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

<!-- Das Browser-Kontextmenü erscheint nie. Elemente mit eigenem Menü haben vorher mit stopPropagation übernommen. -->
<svelte:window
  oncontextmenu={(e) => {
    e.preventDefault();
    closeContextMenu();
  }}
/>

<main>
  <header class="hdr">
    <!-- Über der Seitenleiste: links Logo und Name (führen zum Überblick), rechtsbündig zu ihrem Inhalt
         Stift (Gruppen sortieren) und Lupe (Suchfeld). Abzug von der Spaltenbreite: Innenabstand der Kopfzeile
         links (16 px), Innenabstand (12 px) und Trennlinie (1 px) der Seitenleiste rechts. -->
    <div class="hdr-side" style:width={columnsShown && sideWidth > 0 ? `${sideWidth - 29}px` : undefined}>
      {#if searchOpen && columnsShown}
        <!-- Bei offener Suche steht das Feld an der Stelle von Logo und Namen. -->
        <label class="hdr-search">
          <Icon name="search" size={16} />
          <input
            type="search"
            placeholder="Server suchen …"
            aria-label="Server suchen"
            autocomplete="off"
            spellcheck="false"
            bind:this={searchEl}
            bind:value={query}
            onkeydown={onQueryKeydown}
          />
        </label>
      {:else}
        <button type="button" class="brand" title="Zum Überblick" onclick={() => (selection = null)}>
          <span class="logo"><Icon name="logo" size={16} /></span>HostBuddy
        </button>
      {/if}
      {#if columnsShown}
        <div class="hdr-tools">
          <button
            type="button"
            class="tool"
            class:on={editMode}
            title={editMode ? 'Sortieren beenden' : 'Gruppen sortieren'}
            aria-label="Gruppen sortieren"
            aria-pressed={editMode}
            aria-disabled={view.complete ? undefined : 'true'}
            onclick={() => view.complete && toggleEditMode()}
          >
            <Icon name="edit" size={16} />
          </button>
          <button
            type="button"
            class="tool"
            class:on={searchOpen}
            title={searchOpen ? 'Suche ausblenden' : 'Server suchen'}
            aria-label="Suchfeld"
            aria-expanded={searchOpen}
            bind:this={lensEl}
            onclick={toggleSearch}
          >
            <Icon name="search" size={16} />
          </button>
        </div>
      {/if}
    </div>
    <div class="hdr-actions">
      <PopupMenu
        icon="add"
        label="Server"
        named
        title="Server hinzufügen"
        items={[
          { label: 'SSH-Server …', icon: 'host', disabled: !view.complete, onSelect: () => openHostDialog(null) },
          { label: 'SMB-Server …', icon: 'smb', onSelect: () => openSmbDialog(null) }
        ]}
      />
      <Button variant="ghost" iconOnly icon="settings" label="Einstellungen" title="Einstellungen" onclick={() => (showSettings = true)} />
    </div>
  </header>

  {#if !view.complete || globalError || globalNote}
    <div class="messages">
      {#if !view.complete}
        <div class="notice" role="alert">
          <Icon name="error" size={16} />
          <span>Die SSH-Konfiguration konnte nicht vollständig gelesen werden. Änderungen sind gesperrt.</span>
        </div>
      {/if}

      {#if globalError}
        <!-- Ohne erfundenen Titel: die Meldung selbst ist der Text, nur bekannte Muster werden übersetzt. -->
        <ErrorCard error={{ text: globalError, code: '' }} fallbackTitle="" onDismiss={() => (globalError = '')} />
      {/if}

      {#if globalNote}
        <div class="notice note" role="status">
          <span>{globalNote}</span>
          <Button variant="ghost" size="sm" label="Schließen" onclick={() => (globalNote = '')} />
        </div>
      {/if}
    </div>
  {/if}

  {#if !loading}
    <MountStrip
      items={mounted}
      {actions}
      {selection}
      onSelect={(target) => (selection = { alias: target.alias, path: target.path, server: target.server })}
    />
  {/if}

  {#if loading}
    <p class="status">Lade Serverliste…</p>
  {:else if !columnsShown}
    <p class="status">Keine Hosts gefunden.</p>
  {:else}
    <ColumnsView
      {view}
      {actions}
      disabled={!view.complete}
      {editMode}
      {api}
      onRefresh={refresh}
      onError={(msg) => (globalError = msg)}
      onToggleEdit={toggleEditMode}
      smb={smbServers}
      {onSmbLoad}
      {onSmbRemove}
      onSmbEdit={openSmbDialog}
      {onSmbAutoLoad}
      onEditHost={openHostDialog}
      {onDeleteHost}
      {onSetConfigOnly}
      {onAdoptHost}
      {query}
      bind:selection
      bind:sideWidth
    />
  {/if}

  <SettingsDialog
    open={showSettings}
    settings={view.settings}
    mountBase={view.mountBase}
    migration={view.mountBaseMigration}
    {api}
    onClose={() => (showSettings = false)}
    onChanged={refresh}
  />

  <HostDialog
    open={showHostDialog}
    host={editHost}
    groups={namedGroups}
    {keys}
    {api}
    onClose={() => (showHostDialog = false)}
    onSaved={handleHostSaved}
  />

  <SmbServerDialog
    open={showSmbServer}
    server={editSmb}
    groups={namedGroups}
    {api}
    onClose={() => (showSmbServer = false)}
    onCreated={handleSmbServerCreated}
    onSaved={handleSmbServerSaved}
  />

  <LoginDialog request={login} onSubmit={submitLogin} onRemove={removeLogin} onCancel={() => (login = null)} />

  <CodeOpenDialog request={codeRequest} defaultMode={view.settings.codeOpen} onChoose={settleCodeRequest} />

  <MountTargetDialog
    request={targetRequest}
    {api}
    onAccessAvailable={view.onAccessAvailable === true}
    home={view.home ?? null}
    onDone={(saved, no) => {
      // Nur die Öffnung schließen, zu der das Ergebnis gehört (ein spätes »fertig« trifft sonst einen neuen Dialog).
      if (targetOpenings.isCurrent(no)) {
        targetOpenings.close();
        targetRequest = null;
      }
      if (saved) refresh();
    }}
  />

  <ContextMenu />
</main>

<style>
  :global(body) {
    margin: 0;
    background: var(--grund);
    color: var(--text);
  }

  /* Randlos wie Kombi: die App füllt das Fenster. Kopfzeile und Leiste stehen fest, darunter scrollen
     Seitenleiste und Inhalt jeweils für sich (ColumnsView). */
  main {
    box-sizing: border-box;
    height: 100vh;
    background: var(--grund);
    display: flex;
    flex-direction: column;
  }

  .hdr {
    display: flex;
    flex: none;
    align-items: center;
    gap: 12px;
    padding: 10px 16px;
    background: var(--flaeche);
    border-bottom: 1px solid var(--linie);
  }

  .messages {
    display: flex;
    flex: none;
    flex-direction: column;
    gap: 8px;
    padding: 12px 16px;
    border-bottom: 1px solid var(--linie);
  }

  .hdr-side {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  /* Suchfeld nach Kombi (.search), so hoch wie Stift und Lupe; füllt den Platz von Logo und Namen. */
  .hdr-search {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    box-sizing: border-box;
    padding: 0 10px;
    border: 1px solid var(--linie);
    border-radius: 8px;
    background: var(--grund);
    color: var(--gedaempft);
  }

  .hdr-search:focus-within {
    outline: 2px solid var(--akzent);
    outline-offset: -1px;
  }

  .hdr-search input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    outline: none;
  }

  .hdr-tools {
    margin-left: auto;
    display: flex;
    gap: 4px;
  }

  .tool {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--gedaempft);
    cursor: pointer;
  }

  .tool:hover {
    background: var(--flaeche-2);
    color: var(--text);
  }

  .tool.on {
    background: var(--akzentflaeche);
    color: var(--akzenttext);
  }

  .tool:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: -2px;
  }

  .tool[aria-disabled='true'] {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-weight: 700;
    font-size: 16px;
    letter-spacing: -0.01em;
    cursor: pointer;
  }

  .brand:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 3px;
  }

  .logo {
    width: 26px;
    height: 26px;
    border-radius: 7px;
    background: var(--akzent);
    display: flex;
    align-items: center;
    justify-content: center;
    color: #fff;
  }

  .hdr-actions {
    margin-left: auto;
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .notice {
    display: flex;
    gap: 12px;
    padding: 12px 14px;
    border-radius: 10px;
    background: var(--warn-bg);
    color: var(--warn-fg);
    border: 1px solid var(--warn-line);
  }

  .notice > :global(.icon) {
    margin-top: 2px;
  }

  .notice.note {
    align-items: center;
    justify-content: space-between;
  }

  .status {
    margin: 0;
    padding: 24px 28px;
    color: var(--gedaempft);
  }
</style>
