<script>
  let {
    open = false,
    groups = [],
    keys = [],
    api,
    onClose,
    onCreated
  } = $props();

  let alias = $state('');
  let hostName = $state('');
  let user = $state('');
  let port = $state('');
  let identityFile = $state('');
  let group = $state('');
  let defaultPath = $state('');
  let submitting = $state(false);
  let error = $state('');

  function reset() {
    alias = '';
    hostName = '';
    user = '';
    port = '';
    identityFile = '';
    group = '';
    defaultPath = '';
    error = '';
  }

  async function handleSubmit(e) {
    e.preventDefault();
    submitting = true;
    error = '';
    try {
      const payload = {
        alias: alias.trim(),
        hostName: hostName.trim(),
        ...(user.trim() ? { user: user.trim() } : {}),
        ...(port.trim() ? { port: Number(port.trim()) } : {}),
        ...(identityFile ? { identityFile } : {}),
        ...(group ? { group } : {}),
        ...(defaultPath.trim() ? { defaultPath: defaultPath.trim() } : {})
      };
      await api.addHost(payload);
      reset();
      await onCreated();
      onClose();
    } catch (err) {
      error = err.message || 'Server konnte nicht angelegt werden.';
    } finally {
      submitting = false;
    }
  }
</script>

{#if open}
  <div class="backdrop" role="presentation">
    <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="new-srv-title">
      <h2 id="new-srv-title">Neuer Server</h2>
      <form onsubmit={handleSubmit}>
        <label>
          <span>Alias *</span>
          <input type="text" bind:value={alias} required disabled={submitting} placeholder="z. B. docker3" />
        </label>

        <label>
          <span>HostName / IP *</span>
          <input type="text" bind:value={hostName} required disabled={submitting} placeholder="192.168.1.10" />
        </label>

        <label>
          <span>User</span>
          <input type="text" bind:value={user} disabled={submitting} placeholder="optional" />
        </label>

        <label>
          <span>Port</span>
          <input type="number" min="1" max="65535" bind:value={port} disabled={submitting} placeholder="22" />
        </label>

        <label>
          <span>IdentityFile</span>
          <select bind:value={identityFile} disabled={submitting}>
            <option value="">Standard / ssh-agent</option>
            {#each keys as k}
              <option value={k}>{k}</option>
            {/each}
          </select>
        </label>

        <label>
          <span>Gruppe</span>
          <select bind:value={group} disabled={submitting}>
            <option value="">Ohne Gruppe</option>
            {#each groups as g}
              <option value={g}>{g}</option>
            {/each}
          </select>
        </label>

        <label>
          <span>Standardpfad</span>
          <input type="text" bind:value={defaultPath} disabled={submitting} placeholder="/docker-data" />
        </label>

        {#if error}
          <p class="error">{error}</p>
        {/if}

        <div class="actions">
          <button type="button" disabled={submitting} onclick={() => { reset(); onClose(); }}>
            Abbrechen
          </button>
          <button type="submit" class="primary" disabled={submitting}>
            Anlegen
          </button>
        </div>
      </form>
    </div>
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: var(--backdrop);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1rem;
    z-index: 20;
  }

  .dialog {
    width: 100%;
    max-width: 420px;
    background: var(--card);
    color: var(--fg);
    border-radius: 8px;
    padding: 1.25rem;
    box-shadow: 0 10px 30px var(--shadow);
  }

  h2 {
    margin: 0 0 1rem;
    font-size: 1.15rem;
  }

  form {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
  }

  label {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    font-size: 0.85rem;
    color: var(--muted);
  }

  input,
  select {
    padding: 0.4rem 0.5rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    font-size: 0.9rem;
    background: var(--card);
    color: var(--fg);
  }

  .error {
    margin: 0;
    color: var(--err-fg);
    background: var(--err-bg);
    padding: 0.45rem 0.6rem;
    border-radius: 4px;
    font-size: 0.85rem;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
    margin-top: 0.5rem;
  }

  button {
    padding: 0.4rem 0.8rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
  }

  button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-fg);
  }
</style>
