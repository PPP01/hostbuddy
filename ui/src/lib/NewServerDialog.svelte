<script>
  import { portFromInput } from './viewModel.js';
  import Dialog from './parts/Dialog.svelte';
  import Button from './parts/Button.svelte';
  import GroupSelect from './GroupSelect.svelte';
  import { groupPayload } from './hostForm.js';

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
  let portInput = $state('');
  let identityFile = $state('');
  let group = $state('');
  let newGroupName = $state('');
  let submitting = $state(false);
  let error = $state('');

  function reset() {
    alias = '';
    hostName = '';
    user = '';
    portInput = '';
    identityFile = '';
    group = '';
    newGroupName = '';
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
    try {
      const port = portFromInput(portInput);
      const payload = {
        alias: alias.trim(),
        hostName: hostName.trim(),
        ...(user.trim() ? { user: user.trim() } : {}),
        ...(port !== undefined ? { port } : {}),
        ...(identityFile ? { identityFile } : {}),
        ...groupPayload(group, newGroupName)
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

<Dialog {open} title="Neuer Server" onClose={cancel} busy={submitting} onsubmit={handleSubmit}>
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
    <input type="number" min="1" max="65535" bind:value={portInput} disabled={submitting} placeholder="22" />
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

  <GroupSelect {groups} bind:choice={group} bind:newName={newGroupName} disabled={submitting} />

  {#if error}
    <p class="error">{error}</p>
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
    color: var(--gedaempft);
  }

  input,
  select {
    padding: 0.4rem 0.5rem;
    border: 1px solid var(--linie);
    border-radius: 4px;
    font-size: 0.9rem;
    background: var(--flaeche);
    color: var(--text);
  }

  .error {
    margin: 0;
    color: var(--fehler);
    background: var(--fehlerflaeche);
    padding: 0.45rem 0.6rem;
    border-radius: 4px;
    font-size: 0.85rem;
  }
</style>
