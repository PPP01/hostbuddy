<script>
  import { createApi } from './lib/api.js';
  import { DEFAULT_SETTINGS, resolveTheme, effectiveView, findEntry, resolveSelection, smbEntries, withFavorites, targetInfo, needsLogin, loginErrorText, NARROW_QUERY } from './lib/viewModel.js';
  import ListView from './lib/ListView.svelte';
  import ColumnsView from './lib/ColumnsView.svelte';
  import { createHostActions } from './lib/hostActions.svelte.js';
  import NewServerDialog from './lib/NewServerDialog.svelte';
  import SmbServerDialog from './lib/SmbServerDialog.svelte';
  import LoginDialog from './lib/LoginDialog.svelte';
  import SettingsDialog from './lib/SettingsDialog.svelte';
  import PopupMenu from './lib/PopupMenu.svelte';
  import CodeOpenDialog from './lib/CodeOpenDialog.svelte';
  import MountTargetDialog from './lib/MountTargetDialog.svelte';
  import ContextMenu from './lib/ContextMenu.svelte';
  import { closeContextMenu } from './lib/contextMenu.svelte.js';

  const api = createApi();

  let view = $state({ groups: [], favorites: [], persistent: [], targets: [], mountBase: '~/mnt', mountBaseMigration: null, recent: [], complete: true, codeOpened: false, settings: { ...DEFAULT_SETTINGS } });
  let keys = $state([]);
  let loading = $state(true);
  let globalError = $state('');
  let newGroupName = $state('');
  let showNewServer = $state(false);
  let showSettings = $state(false);
  let showSmbServer = $state(false);
  let smb = $state([]);
  let login = $state(null);
  let showGroupInput = $state(false);
  let editMode = $state(false);
  // Auswahl der Spaltenansicht: { alias, path?, server } oder null (siehe resolveSelection/selectionMark).
  let selection = $state(null);
  let narrow = $state(false);
  let serverCodeOpened = false;

  // `codeOpened` gilt nur aufwärts: ein spätes, älteres Neuladen setzt es nicht zurück.
  // Gestartete Aufrufe abzüglich fehlgeschlagener: bleibt einer übrig (laufend oder gelungen),
  // setzt ein Fehler den Wert nicht zurück.
  let codeStarts = 0;
  let codeFailures = 0;
  let codeRequest = $state(null);
  // Eigenes Mount-Ziel (#9): offene Anfrage des Ziel-Dialogs oder null.
  let targetRequest = $state(null);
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
    findHost: (alias) => findEntry(view.groups, smbHostEntries, alias),
    isConfigComplete: () => view.complete,
    findMountTarget: (entry) => targetInfo(view.targets, entry),
    onEditTarget: (req) => (targetRequest = req),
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
        favorites: hostsData.favorites ?? [],
        persistent: hostsData.persistent ?? [],
        targets: hostsData.targets ?? [],
        recent: hostsData.recent ?? [],
        codeOpened: view.codeOpened || serverCodeOpened,
        settings: { ...DEFAULT_SETTINGS, ...(hostsData.settings ?? {}) }
      };
      keys = keysData;
      smb = smbData.servers ?? [];
      if (selection && !resolveSelection(view.groups, smbHostEntries, selection)) selection = null;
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
  function onSmbLoad(server) {
    return guarded(`load:${server.host}`, async () => {
      try {
        await api.smbShares(server.host);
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

  // Neuer SMB-Server: Freigaben laden.
  async function handleSmbServerCreated(host) {
    await refresh();
    await onSmbLoad({ host });
  }

  // Wirft bei falschen Zugangsdaten, damit der Dialog offen bleibt und die Meldung zeigt.
  async function submitLogin(creds) {
    const req = login;
    if (!req) return;
    let note = '';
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
    // Nach dem Neuladen setzen: refresh() leert globalError.
    if (note) globalError = note;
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

  async function setTheme(theme) {
    try {
      await api.setSettings({ theme });
      await refresh();
    } catch (err) {
      globalError = err.message || 'Farbschema konnte nicht gespeichert werden.';
    }
  }

  function endEditMode() {
    editMode = false;
    showGroupInput = false;
    newGroupName = '';
  }

  function toggleEditMode() {
    if (editMode) endEditMode();
    else editMode = true;
  }

  // Unvollständig gelesene Konfiguration: Änderungen sind gesperrt, der Bearbeiten-Modus endet.
  $effect(() => {
    if (!view.complete) endEditMode();
  });

  async function handleCreateGroup(e) {
    e.preventDefault();
    const name = newGroupName.trim();
    if (!name) return;
    try {
      await api.createGroup(name);
      newGroupName = '';
      showGroupInput = false;
      await refresh();
    } catch (err) {
      globalError = err.message;
    }
  }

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
    const mql = window.matchMedia(NARROW_QUERY);
    const apply = () => (narrow = mql.matches);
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

<main class:wide={effectiveView(view.settings.view, narrow) === 'columns'}>
  <header class="topbar">
    <h1>HostDock</h1>
    <div class="topbar-actions">
      {#if showGroupInput}
        <form class="new-group" onsubmit={handleCreateGroup}>
          <!-- svelte-ignore a11y_autofocus -->
          <input
            type="text"
            bind:value={newGroupName}
            placeholder="Name der Gruppe"
            aria-label="Name der neuen Gruppe"
            maxlength="40"
            autofocus
            onkeydown={(e) => e.key === 'Escape' && ((showGroupInput = false), (newGroupName = ''))}
          />
          <button type="submit">Anlegen</button>
          <button type="button" onclick={() => ((showGroupInput = false), (newGroupName = ''))}>Abbrechen</button>
        </form>
      {/if}
      <PopupMenu
        label="☰"
        title="Menü"
        items={[
          {
            type: 'row',
            label: 'Farbschema',
            buttons: [
              { label: '☀', title: 'Hell', active: view.settings.theme === 'light', onSelect: () => setTheme('light') },
              { label: '☾', title: 'Dunkel', active: view.settings.theme === 'dark', onSelect: () => setTheme('dark') },
              { label: '◐', title: 'Wie das System', active: view.settings.theme === 'system', onSelect: () => setTheme('system') }
            ]
          },
          { label: '✎ Bearbeiten', checked: editMode, disabled: !view.complete, onSelect: toggleEditMode },
          { label: '＋ Neuer Server', disabled: !view.complete, onSelect: () => (showNewServer = true) },
          { label: '＋ SMB-Server', onSelect: () => (showSmbServer = true) },
          ...(editMode
            ? [{ label: 'Gruppe anlegen', disabled: !view.complete, onSelect: () => (showGroupInput = true) }]
            : []),
          { label: '⚙ Einstellungen', onSelect: () => (showSettings = true) }
        ]}
      />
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
  {:else if view.groups.length === 0 && smb.length === 0 && !editMode}
    <p class="status">Keine Hosts gefunden.</p>
  {:else}
    {#if effectiveView(view.settings.view, narrow) === 'columns'}
      <ColumnsView
        {view}
        {actions}
        buttonStyle={view.settings.buttons}
        disabled={!view.complete}
        {editMode}
        {api}
        onRefresh={refresh}
        onError={(msg) => (globalError = msg)}
        smb={smbServers}
        {onSmbLoad}
        {onSmbRemove}
        {onSmbAutoLoad}
        bind:selection
      />
    {:else}
      <ListView
        {view}
        {actions}
        buttonStyle={view.settings.buttons}
        disabled={!view.complete}
        {editMode}
        {api}
        onRefresh={refresh}
        onError={(msg) => (globalError = msg)}
        smb={smbServers}
        {onSmbLoad}
        {onSmbRemove}
        {onSmbAutoLoad}
      />
    {/if}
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

  <NewServerDialog
    open={showNewServer}
    groups={namedGroups}
    {keys}
    {api}
    onClose={() => (showNewServer = false)}
    onCreated={refresh}
  />

  <SmbServerDialog
    open={showSmbServer}
    {api}
    onClose={() => (showSmbServer = false)}
    onCreated={handleSmbServerCreated}
  />

  <LoginDialog request={login} onSubmit={submitLogin} onRemove={removeLogin} onCancel={() => (login = null)} />

  <CodeOpenDialog request={codeRequest} defaultMode={view.settings.codeOpen} onChoose={settleCodeRequest} />

  <MountTargetDialog
    request={targetRequest}
    {api}
    onDone={(saved) => {
      targetRequest = null;
      if (saved) refresh();
    }}
  />

  <ContextMenu />
</main>

<style>
  :global(body) {
    margin: 0;
    font-family: system-ui, -apple-system, sans-serif;
    background: var(--page-bg);
    color: var(--fg);
  }

  main {
    max-width: 1100px;
    margin: 0 auto;
    padding: 1rem;
    box-sizing: border-box;
    min-height: 100vh;
    background: var(--bg);
    border-inline: 1px solid var(--line);
    box-shadow: 0 0 40px -10px var(--shadow);
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  main.wide {
    max-width: 1600px;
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
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--card);
    color: var(--fg);
  }

  button {
    padding: 0.4rem 0.75rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
  }

  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .warning {
    padding: 0.7rem 0.9rem;
    border-radius: 6px;
    background: var(--warn-bg);
    color: var(--warn-fg);
    border: 1px solid var(--warn-line);
  }

  .error {
    padding: 0.7rem 0.9rem;
    border-radius: 6px;
    background: var(--err-bg);
    color: var(--err-fg);
  }

  .status {
    color: var(--muted);
  }
</style>
