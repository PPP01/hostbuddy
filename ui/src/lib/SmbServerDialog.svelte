<script>
  import Dialog from './parts/Dialog.svelte';
  import Button from './parts/Button.svelte';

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

  function cancel() {
    reset();
    onClose();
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

<Dialog {open} title="Neuer SMB-Server" onClose={cancel} busy={submitting} onsubmit={handleSubmit}>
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

  {#snippet footer()}
    <Button label="Abbrechen" disabled={submitting} onclick={cancel} />
    <Button type="submit" variant="primary" label="Anlegen" disabled={submitting} />
  {/snippet}
</Dialog>

<style>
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
</style>
