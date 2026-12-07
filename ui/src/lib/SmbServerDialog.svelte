<script>
  import Dialog from './parts/Dialog.svelte';
  import Button from './parts/Button.svelte';
  import GroupSelect from './GroupSelect.svelte';
  import { groupPayload } from './hostForm.js';

  let { open = false, groups = [], api, onClose, onCreated } = $props();

  let host = $state('');
  let user = $state('');
  let domain = $state('');
  // Das Passwort lebt nur im Dialog: es wird beim Absenden und Schließen geleert.
  let password = $state('');
  let savePassword = $state(true);
  // Vorauswahl: die Gruppe »Samba«, falls es sie schon gibt.
  const defaultGroup = $derived(groups.includes('Samba') ? 'Samba' : '');
  let group = $state('');
  let newGroupName = $state('');
  $effect(() => {
    if (open) group = defaultGroup;
  });
  let submitting = $state(false);
  let error = $state('');

  function reset() {
    host = '';
    user = '';
    domain = '';
    password = '';
    savePassword = true;
    newGroupName = '';
    error = '';
  }

  function cancel() {
    reset();
    onClose();
  }

  // Bei SMB ist der Benutzer Pflicht, sobald ein Passwort eingegeben ist (wie im LoginDialog).
  const userRequired = $derived(password.length > 0);

  async function handleSubmit(e) {
    e.preventDefault();
    submitting = true;
    error = '';
    const name = host.trim();
    // Ohne Passwort bleibt alles beim Alten (kein creds-Argument).
    const creds = password ? { password, save: Boolean(savePassword) } : undefined;
    password = '';
    try {
      await api.addSmbServer({ host: name, user: user.trim(), domain: domain.trim(), ...groupPayload(group, newGroupName) });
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
    await (creds ? onCreated(name, creds) : onCreated(name));
  }
</script>

<Dialog {open} title="Neuer SMB-Server" onClose={cancel} busy={submitting} onsubmit={handleSubmit}>
  <label>
    <span>Host / IP *</span>
    <input type="text" bind:value={host} required disabled={submitting} placeholder="z. B. nas.local" />
  </label>

  <label>
    <span>Benutzer{userRequired ? ' *' : ''}</span>
    <input type="text" bind:value={user} required={userRequired} disabled={submitting} placeholder="optional" autocomplete="off" />
  </label>

  <label>
    <span>Domain</span>
    <input type="text" bind:value={domain} disabled={submitting} placeholder="optional" autocomplete="off" />
  </label>

  <label>
    <span>Passwort</span>
    <input type="password" bind:value={password} disabled={submitting} placeholder="optional" autocomplete="off" />
  </label>

  <GroupSelect {groups} bind:choice={group} bind:newName={newGroupName} disabled={submitting} />

  <label class="checkbox">
    <input type="checkbox" bind:checked={savePassword} disabled={submitting} />
    Im Schlüsselbund speichern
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
    color: var(--gedaempft);
  }

  input {
    padding: 0.4rem 0.5rem;
    border: 1px solid var(--linie);
    border-radius: 4px;
    font-size: 0.9rem;
    background: var(--flaeche);
    color: var(--text);
  }

  label.checkbox {
    flex-direction: row;
    align-items: center;
    gap: 0.5rem;
    color: var(--text);
  }

  label.checkbox input {
    width: auto;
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
