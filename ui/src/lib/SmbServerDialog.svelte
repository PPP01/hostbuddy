<script>
  import { untrack } from 'svelte';
  import Dialog from './parts/Dialog.svelte';
  import Button from './parts/Button.svelte';
  import GroupSelect from './GroupSelect.svelte';
  import { groupPayload } from './hostForm.js';

  // server = null: neuen Server anlegen; sonst den Server bearbeiten (inkl. Umbenennen, ohne Passwort).
  let { open = false, server = null, groups = [], api, onClose, onCreated, onSaved } = $props();

  const editing = $derived(server !== null);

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
  let submitting = $state(false);
  let error = $state('');

  // Leer (bzw. mit Vorauswahl) beim Anlegen, sonst mit den Werten des Servers inklusive seiner Gruppe.
  function reset() {
    host = server?.host ?? '';
    user = server?.user ?? '';
    domain = server?.domain ?? '';
    password = '';
    savePassword = true;
    group = server ? (server.group ?? '') : defaultGroup;
    newGroupName = '';
    error = '';
  }

  // Beim Öffnen das Formular neu füllen, damit es nichts vom letzten Mal zeigt.
  $effect(() => {
    if (open) untrack(reset);
  });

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
    // Merken: `editing` hängt an der Prop und kann sich während der awaits ändern.
    const isEdit = editing;
    // Ohne Passwort bleibt alles beim Alten (kein creds-Argument).
    const creds = !isEdit && password ? { password, save: Boolean(savePassword) } : undefined;
    if (!isEdit) password = '';
    try {
      if (isEdit) {
        const result = await api.updateSmbServer({
          host: server.host,
          newHost: name,
          user: user.trim(),
          domain: domain.trim(),
          ...groupPayload(group, newGroupName)
        });
        await onSaved({ oldHost: server.host, newHost: name, note: result?.note ?? '' });
        onClose();
      } else {
        await api.addSmbServer({ host: name, user: user.trim(), domain: domain.trim(), ...groupPayload(group, newGroupName) });
      }
    } catch (err) {
      error = err.message || (isEdit ? 'Server konnte nicht gespeichert werden.' : 'Server konnte nicht angelegt werden.');
      return;
    } finally {
      submitting = false;
    }
    if (isEdit) return;
    // Die Folgeaktion (Freigaben laden) gehört nicht mehr zum Absenden: Ein erneut geöffneter
    // Dialog darf sich nicht vom Ende dieser Aktion entsperren lassen.
    reset();
    onClose();
    await (creds ? onCreated(name, creds) : onCreated(name));
  }
</script>

<Dialog {open} title={editing ? `${server.host} bearbeiten` : 'Neuer SMB-Server'} onClose={cancel} busy={submitting} onsubmit={handleSubmit}>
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

  {#if !editing}
    <label>
      <span>Passwort</span>
      <input type="password" bind:value={password} disabled={submitting} placeholder="optional" autocomplete="off" />
    </label>
  {/if}

  <GroupSelect {groups} bind:choice={group} bind:newName={newGroupName} disabled={submitting} />

  {#if !editing}
    <label class="checkbox">
      <input type="checkbox" bind:checked={savePassword} disabled={submitting} />
      Im Schlüsselbund speichern
    </label>
  {/if}

  {#if error}
    <p class="error" role="alert">{error}</p>
  {/if}

  {#snippet footer()}
    <Button label="Abbrechen" disabled={submitting} onclick={cancel} />
    <Button type="submit" variant="primary" label={editing ? 'Speichern' : 'Anlegen'} disabled={submitting} />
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
