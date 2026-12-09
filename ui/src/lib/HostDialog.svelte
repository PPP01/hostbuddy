<script>
  import { untrack } from 'svelte';
  import Dialog from './parts/Dialog.svelte';
  import Button from './parts/Button.svelte';
  import GroupSelect from './GroupSelect.svelte';
  import FieldError from './parts/FieldError.svelte';
  import { SSH_OPTIONS, formFromHost, groupPayload, hostErrorField, optionSources, optionsFromForm } from './hostForm.js';

  // host = null: neuen Server anlegen; sonst den Host bearbeiten (inkl. Umbenennen).
  let {
    open = false,
    host = null,
    groups = [],
    keys = [],
    api,
    onClose,
    onSaved
  } = $props();

  const listId = `ssh-options-${Math.random().toString(36).slice(2, 9)}`;
  let rowId = 0;

  let alias = $state('');
  let hostName = $state('');
  let user = $state('');
  let portInput = $state('');
  let identityFile = $state('');
  let initialIdentityFile = '';
  let extra = $state([]);
  let remote = $state(true);
  let configOnly = $state(false);
  let group = $state('');
  let newGroupName = $state('');
  let submitting = $state(false);
  // Fehler als { field, message }: field ist alias, hostName, user, port, identityFile, group, extra:<Zeilen-id>
  // oder null (unten im Dialog).
  let error = $state(null);
  const errorId = `${listId}-error`;

  const editing = $derived(host !== null);

  // Gehört der Fehler zu diesem Feld? Dann markiert und mit der Meldung verknüpft.
  const errorAt = (field) => error?.field === field;
  const invalid = (field) => (errorAt(field) ? 'true' : undefined);
  const describedBy = (field) => (errorAt(field) ? errorId : undefined);
  // Eine Änderung am Feld nimmt dessen Fehler weg; die Meldung gehört zur alten Eingabe.
  function clearError(field) {
    if (errorAt(field)) error = null;
  }

  // Beim Öffnen das Formular neu füllen (leer bzw. aus dem Host).
  $effect(() => {
    if (!open) return;
    untrack(() => {
      const form = formFromHost(host, keys);
      alias = form.alias;
      hostName = form.hostName;
      user = form.user;
      portInput = form.port;
      identityFile = form.identityFile;
      initialIdentityFile = form.identityFile;
      remote = form.remote;
      configOnly = form.configOnly;
      extra = form.extra.map((o) => ({ ...o, id: ++rowId }));
      group = host?.group ?? '';
      newGroupName = '';
      error = null;
    });
  });

  function addRow() {
    extra.push({ id: ++rowId, key: '', value: '' });
  }

  function removeRow(id) {
    extra = extra.filter((o) => o.id !== id);
    clearError(`extra:${id}`);
  }

  async function handleSubmit(e) {
    e.preventDefault();
    submitting = true;
    error = null;
    const form = { hostName, user, port: portInput, identityFile, extra };
    // Beim Bearbeiten nur bei neuem Schlüssel, sonst änderte ein bloßes Speichern das SSH-Verhalten.
    const formOpts = { addIdentitiesOnly: !editing || identityFile !== initialIdentityFile };
    try {
      const options = optionsFromForm(form, formOpts);
      const groupPart = groupPayload(group, newGroupName);
      const result = editing
        ? await api.updateHost({ alias: host.alias, newAlias: alias.trim(), options, remote, configOnly, ...groupPart })
        : await api.addHost({ alias: alias.trim(), options, remote, configOnly, ...groupPart });
      await onSaved({ oldAlias: host?.alias, newAlias: alias.trim(), note: result?.note ?? '' });
      onClose();
    } catch (err) {
      error = {
        field: hostErrorField(err, optionSources(form, formOpts)),
        message: err.message || (editing ? 'Server konnte nicht gespeichert werden.' : 'Server konnte nicht angelegt werden.')
      };
    } finally {
      submitting = false;
    }
  }
</script>

<Dialog
  {open}
  title={editing ? `${host.alias} bearbeiten` : 'Neuer Server'}
  onClose={() => onClose()}
  busy={submitting}
  onsubmit={handleSubmit}
  width={520}
>
  <label>
    <span>Alias *</span>
    <input
      type="text"
      bind:value={alias}
      required
      disabled={submitting}
      placeholder="z. B. docker3"
      aria-invalid={invalid('alias')}
      aria-describedby={describedBy('alias')}
      oninput={() => clearError('alias')}
    />
  </label>
  {#if errorAt('alias')}<FieldError id={errorId} message={error.message} />{/if}

  <label>
    <span>HostName / IP</span>
    <input
      type="text"
      bind:value={hostName}
      disabled={submitting}
      placeholder="192.168.1.10"
      aria-invalid={invalid('hostName')}
      aria-describedby={describedBy('hostName')}
      oninput={() => clearError('hostName')}
    />
    <small>Leer lassen, wenn der Alias selbst der Hostname ist.</small>
  </label>
  {#if errorAt('hostName')}<FieldError id={errorId} message={error.message} />{/if}

  <label>
    <span>User</span>
    <input
      type="text"
      bind:value={user}
      disabled={submitting}
      placeholder="optional"
      aria-invalid={invalid('user')}
      aria-describedby={describedBy('user')}
      oninput={() => clearError('user')}
    />
  </label>
  {#if errorAt('user')}<FieldError id={errorId} message={error.message} />{/if}

  <label>
    <span>Port</span>
    <input
      type="number"
      min="1"
      max="65535"
      bind:value={portInput}
      disabled={submitting}
      placeholder="22"
      aria-invalid={invalid('port')}
      aria-describedby={describedBy('port')}
      oninput={() => clearError('port')}
    />
  </label>
  {#if errorAt('port')}<FieldError id={errorId} message={error.message} />{/if}

  <label>
    <span>IdentityFile</span>
    <select
      bind:value={identityFile}
      disabled={submitting}
      aria-invalid={invalid('identityFile')}
      aria-describedby={describedBy('identityFile')}
      onchange={() => clearError('identityFile')}
    >
      <option value="">Standard / ssh-agent</option>
      {#each keys as k}
        <option value={k}>{k}</option>
      {/each}
    </select>
  </label>
  {#if errorAt('identityFile')}<FieldError id={errorId} message={error.message} />{/if}

  <GroupSelect
    {groups}
    bind:choice={group}
    bind:newName={newGroupName}
    disabled={submitting}
    invalid={errorAt('group')}
    describedBy={describedBy('group')}
    onedit={() => clearError('group')}
  />
  {#if errorAt('group')}<FieldError id={errorId} message={error.message} />{/if}

  <div class="remote">
    <label class="checkbox">
      <input type="checkbox" bind:checked={configOnly} disabled={submitting} />
      Nur Konfiguration (kein Server, z. B. für git)
    </label>
    <small>Der Eintrag bleibt in der SSH-Konfiguration, HostBuddy bietet dafür aber keine Server-Aktionen an.</small>
  </div>

  <!-- Bei »Nur Konfiguration« ohne Bedeutung: der Wert bleibt erhalten, falls der Haken wieder entfällt. -->
  {#if !configOnly}
    <div class="remote">
      <label class="checkbox">
        <input type="checkbox" bind:checked={remote} disabled={submitting} />
        VS Code Remote anbieten
      </label>
      <small>Ausschalten, wenn der Server kein VS Code Remote erlaubt, etwa bei Shared Hosting.</small>
    </div>
  {/if}

  <fieldset>
    <legend>Weitere Optionen</legend>
    <datalist id={listId}>
      {#each SSH_OPTIONS as o}
        <option value={o}></option>
      {/each}
    </datalist>
    {#each extra as row (row.id)}
      {@const field = `extra:${row.id}`}
      <div class="row">
        <input
          type="text"
          list={listId}
          bind:value={row.key}
          disabled={submitting}
          placeholder="Option"
          aria-label="Option"
          aria-invalid={invalid(field)}
          aria-describedby={describedBy(field)}
          oninput={() => clearError(field)}
        />
        <input
          type="text"
          bind:value={row.value}
          disabled={submitting}
          placeholder="Wert"
          aria-label="Wert"
          aria-invalid={invalid(field)}
          aria-describedby={describedBy(field)}
          oninput={() => clearError(field)}
        />
        <Button label="Entfernen" size="sm" variant="ghost" disabled={submitting} onclick={() => removeRow(row.id)} />
      </div>
      {#if errorAt(field)}<FieldError id={errorId} message={error.message} />{/if}
    {/each}
    <div>
      <Button label="Option hinzufügen" size="sm" disabled={submitting} onclick={addRow} />
    </div>
  </fieldset>

  {#if error && error.field === null}<FieldError id={errorId} message={error.message} />{/if}

  {#snippet footer()}
    <Button label="Abbrechen" disabled={submitting} onclick={() => onClose()} />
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

  small {
    font-size: 0.78rem;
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

  .remote {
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

  fieldset {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }

  legend {
    padding: 0;
    margin-bottom: 0.25rem;
    font-size: 0.85rem;
    color: var(--gedaempft);
  }

  .row {
    display: grid;
    grid-template-columns: 1fr 1fr auto;
    gap: 0.4rem;
    align-items: center;
  }

  .row input {
    min-width: 0;
  }

  [aria-invalid='true'] {
    border-color: var(--fehler);
  }
</style>
