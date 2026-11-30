<script>
  let { open = false, api, onClose, onCreated } = $props();

  let host = $state('');
  let user = $state('');
  let domain = $state('');
  let submitting = $state(false);
  let error = $state('');

  function reset() {
    host = '';
    user = '';
    domain = '';
    error = '';
  }

  async function handleSubmit(e) {
    e.preventDefault();
    submitting = true;
    error = '';
    const name = host.trim();
    try {
      await api.addSmbServer({ host: name, user: user.trim(), domain: domain.trim() });
    } catch (err) {
      error = err.message || 'Server konnte nicht angelegt werden.';
      return;
    } finally {
      submitting = false;
    }
    // Die Folgeaktion (Freigaben laden) gehört nicht mehr zum Absenden: Ein erneut geöffneter
    // Dialog darf sich nicht vom Ende dieser Aktion entsperren lassen.
    reset();
    onClose();
    await onCreated(name);
  }
</script>

{#if open}
  <div class="backdrop" role="presentation">
    <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="smb-srv-title">
      <h2 id="smb-srv-title">Neuer SMB-Server</h2>
      <form onsubmit={handleSubmit}>
        <label>
          <span>Host / IP *</span>
          <input type="text" bind:value={host} required disabled={submitting} placeholder="z. B. nas.local" />
        </label>

        <label>
          <span>Benutzer</span>
          <input type="text" bind:value={user} disabled={submitting} placeholder="optional" autocomplete="off" />
        </label>

        <label>
          <span>Domain</span>
          <input type="text" bind:value={domain} disabled={submitting} placeholder="optional" autocomplete="off" />
        </label>

        {#if error}
          <p class="error" role="alert">{error}</p>
        {/if}

        <div class="actions">
          <button type="button" disabled={submitting} onclick={() => { reset(); onClose(); }}>Abbrechen</button>
          <button type="submit" class="primary" disabled={submitting}>Anlegen</button>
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

  input {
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
