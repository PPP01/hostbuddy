<script>
  let {
    host,
    groupName,
    groups,
    disabled = false,
    api,
    onRefresh
  } = $props();

  let defaultPathInput = $state('');
  let busy = $state(false);
  let errorMsg = $state('');
  let errorCode = $state('');
  let noteMsg = $state('');

  $effect(() => {
    defaultPathInput = host.defaultPath ?? '';
  });

  const endpointLabel = $derived.by(() => {
    const userPart = host.user ? `${host.user}@` : '';
    const hostPart = host.hostName || host.alias;
    const portPart = host.port && host.port !== 22 ? `:${host.port}` : '';
    return `${userPart}${hostPart}${portPart}`;
  });

  async function runAction(fn) {
    busy = true;
    errorMsg = '';
    errorCode = '';
    noteMsg = '';
    try {
      const res = await fn();
      if (res?.note) {
        noteMsg = res.note;
      }
      await onRefresh();
    } catch (err) {
      errorMsg = err.message || 'Unbekannter Fehler';
      errorCode = err.code || '';
    } finally {
      busy = false;
    }
  }

  function handleMountToggle() {
    if (host.mounted) {
      runAction(() => api.unmount(host.alias, false));
    } else {
      runAction(() => api.mount(host.alias));
    }
  }

  function handleLazyUnmount() {
    runAction(() => api.unmount(host.alias, true));
  }

  function handleOpen(kind) {
    runAction(() => api.open(host.alias, kind));
  }

  function handleGroupChange(e) {
    const nextGroup = e.currentTarget.value;
    runAction(() => api.setHostGroup(host.alias, nextGroup));
  }

  function handlePathBlur() {
    if (defaultPathInput === (host.defaultPath ?? '')) return;
    runAction(() => api.setDefaultPath(host.alias, defaultPathInput));
  }

  function handlePathKeydown(e) {
    if (e.key === 'Enter') {
      e.currentTarget.blur();
    }
  }
</script>

<div class="host-row">
  <div class="host-main">
    <span class="dot" class:mounted={host.mounted} title={host.mounted ? 'Eingehängt' : 'Nicht eingehängt'}></span>
    <div class="host-info">
      <strong class="alias">{host.alias}</strong>
      <span class="endpoint">{endpointLabel}</span>
    </div>
  </div>

  <div class="host-controls">
    <label class="field-inline">
      <span>Standardpfad</span>
      <input
        type="text"
        bind:value={defaultPathInput}
        placeholder="/pfad"
        disabled={disabled || busy}
        onblur={handlePathBlur}
        onkeydown={handlePathKeydown}
      />
    </label>

    <label class="field-inline">
      <span>Gruppe</span>
      <select value={groupName} disabled={disabled || busy} onchange={handleGroupChange}>
        <option value="">Ohne Gruppe</option>
        {#each groups as g}
          <option value={g}>{g}</option>
        {/each}
      </select>
    </label>
  </div>

  <div class="host-actions">
    <button type="button" class="primary" disabled={busy} onclick={handleMountToggle}>
      {host.mounted ? 'Aushängen' : 'Einhängen'}
    </button>

    {#if host.mounted}
      <button type="button" disabled={busy} onclick={() => handleOpen('code')}>
        In VS Code öffnen
      </button>
      <button type="button" disabled={busy} onclick={() => handleOpen('files')}>
        Dateimanager
      </button>
    {/if}

    <span class="remote-wrap">
      <button type="button" disabled={busy} onclick={() => handleOpen('remote')}>
        Per Remote-SSH öffnen
      </button>
      {#if !host.defaultPath}
        <span class="hint">Ohne Standardpfad öffnet VS Code ein leeres Fenster</span>
      {/if}
    </span>
  </div>

  {#if noteMsg}
    <p class="note">{noteMsg}</p>
  {/if}

  {#if errorMsg}
    <div class="error-box">
      <span class="error-text">{errorMsg}</span>
      {#if errorCode === 'BUSY'}
        <div class="lazy-box">
          <button type="button" class="danger" disabled={busy} onclick={handleLazyUnmount}>
            Trotzdem lösen (verzögert)
          </button>
          <span class="hint">Der Ordner wird sofort getrennt, offene Dateien können Daten verlieren.</span>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .host-row {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.75rem;
    border: 1px solid #d5dbe3;
    border-radius: 6px;
    background: #fff;
  }

  .host-main {
    display: flex;
    align-items: center;
    gap: 0.6rem;
  }

  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #9aa5b1;
    flex-shrink: 0;
  }

  .dot.mounted {
    background: #1f9d55;
  }

  .host-info {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: baseline;
  }

  .endpoint {
    color: #52606d;
    font-size: 0.9rem;
    font-family: monospace;
  }

  .host-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
  }

  .field-inline {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    font-size: 0.85rem;
    color: #3e4c59;
  }

  .field-inline input,
  .field-inline select {
    padding: 0.25rem 0.45rem;
    border: 1px solid #cbd2d9;
    border-radius: 4px;
    font-size: 0.85rem;
  }

  .host-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }

  .remote-wrap {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
  }

  .hint {
    font-size: 0.8rem;
    color: #616e7c;
  }

  .note {
    margin: 0;
    font-size: 0.85rem;
    color: #8d2b0b;
    background: #fff4e5;
    padding: 0.35rem 0.5rem;
    border-radius: 4px;
  }

  .error-box {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    font-size: 0.85rem;
    color: #9b1c1c;
    background: #fde8e8;
    padding: 0.45rem 0.6rem;
    border-radius: 4px;
  }

  .lazy-box {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  button {
    padding: 0.35rem 0.65rem;
    border: 1px solid #cbd2d9;
    border-radius: 4px;
    background: #f8fafc;
    cursor: pointer;
    font-size: 0.85rem;
  }

  button.primary {
    background: #1d4ed8;
    border-color: #1d4ed8;
    color: #fff;
  }

  button.danger {
    background: #b91c1c;
    border-color: #b91c1c;
    color: #fff;
  }

  button:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
</style>
