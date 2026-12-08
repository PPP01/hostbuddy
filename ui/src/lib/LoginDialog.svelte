<script>
  import { tick } from 'svelte';
  import Dialog from './parts/Dialog.svelte';
  import Button from './parts/Button.svelte';
  import FieldError from './parts/FieldError.svelte';

  // request = { kind: 'smb'|'ssh', mode: 'auth'|'store', host|alias, share?,
  //             user, domain, hasPassword, error, persistent? } oder null (geschlossen).
  // Das Passwort lebt nur hier im Zustand: es wird nach dem Absenden und beim Schließen gelöscht.
  let { request = null, onSubmit, onRemove, onCancel } = $props();

  let user = $state('');
  let domain = $state('');
  let password = $state('');
  let savePassword = $state(true);
  let submitting = $state(false);
  let localError = $state('');
  let attempted = $state(false);
  let passwordInput = $state();
  const uid = $props.id();
  const errorId = `${uid}-error`;

  const isSsh = $derived(request?.kind === 'ssh');
  const isStore = $derived(request?.mode === 'store');
  // Dauerhafte Mounts brauchen das gespeicherte Passwort: Häkchen gesetzt und gesperrt.
  const forceSave = $derived(request?.persistent === true);

  // Beim Öffnen (neue Anfrage) Felder vorbelegen; das Passwort startet immer leer.
  $effect(() => {
    if (request) {
      user = request.user ?? '';
      domain = request.domain ?? '';
      password = '';
      savePassword = true;
      localError = '';
      attempted = false;
    } else {
      password = '';
    }
  });

  // Nach dem ersten Absenden zählt nur noch der Fehler des aktuellen Versuchs. Er betrifft immer die Anmeldung und
  // steht deshalb unter dem Passwortfeld.
  const shownError = $derived(attempted ? localError : request?.error || '');

  // Bei SMB (beiden Modi): Benutzer ist Pflicht, sobald ein Passwort eingegeben ist.
  const userRequired = $derived(!isSsh && password.length > 0);

  async function handleSubmit(e) {
    e.preventDefault();
    const creds = {};
    if (!isSsh) {
      creds.user = user.trim();
      creds.domain = domain.trim();
    }
    creds.password = password;
    // Im Modus auth ist save immer ein Boolean (Häkchen); im Modus store entfällt save.
    if (!isStore) creds.save = forceSave || Boolean(savePassword);
    password = '';
    submitting = true;
    attempted = true;
    localError = '';
    try {
      await onSubmit(creds);
    } catch (err) {
      localError = err.message || 'Anmeldung fehlgeschlagen.';
    } finally {
      submitting = false;
      // Das Feld war beim Absenden gesperrt: nach einem Fehler sofort wieder tippbar machen.
      await tick();
      passwordInput?.focus();
    }
  }

  async function handleRemove() {
    submitting = true;
    try {
      await onRemove?.();
    } finally {
      submitting = false;
    }
  }

  function cancel() {
    password = '';
    onCancel();
  }

  const displayHost = $derived(request ? (request.host ?? request.alias ?? '') : '');
  const dialogTitle = $derived(
    request
      ? isStore
        ? `Passwort für ${displayHost}`
        : `Anmeldung bei ${displayHost}`
      : ''
  );
</script>

<Dialog open={request !== null} title={dialogTitle} onClose={cancel} busy={submitting} onsubmit={handleSubmit} initialFocus="input[type='password']">
  {#if request}
    {#if request.share}
      <p class="hint">Freigabe »{request.share}«</p>
    {/if}
    {#if isStore && request.hasPassword}
      <p class="hint saved">Ein Passwort ist gespeichert.</p>
    {/if}
    {#if !isSsh}
      <label>
        <span>Benutzer{userRequired ? ' *' : ''}</span>
        <input
          type="text"
          bind:value={user}
          disabled={submitting}
          autocomplete="off"
          required={userRequired}
        />
      </label>

      <label>
        <span>Domain</span>
        <input type="text" bind:value={domain} disabled={submitting} autocomplete="off" placeholder="optional" />
      </label>
    {/if}

    <label>
      <span>Passwort{isStore ? ' *' : ''}</span>
      <input
        type="password"
        bind:this={passwordInput}
        bind:value={password}
        disabled={submitting}
        autocomplete="off"
        required={isStore}
        aria-invalid={shownError ? 'true' : undefined}
        aria-describedby={shownError ? errorId : undefined}
      />
    </label>
    <FieldError id={errorId} message={shownError} />

    {#if !isStore}
      <label class="checkbox">
        <input
          type="checkbox"
          checked={forceSave || savePassword}
          onchange={(e) => (savePassword = e.currentTarget.checked)}
          disabled={submitting || forceSave}
        />
        Im Schlüsselbund speichern
      </label>
      {#if forceSave}
        <p class="hint">Für dauerhafte Mounts nötig</p>
      {/if}
    {/if}
  {/if}

  {#snippet footer()}
    {#if request}
      {#if isStore && request.hasPassword}
        <Button variant="danger" label="Entfernen" disabled={submitting} onclick={handleRemove} />
        <span class="spacer"></span>
      {/if}
      <Button label="Abbrechen" disabled={submitting} onclick={cancel} />
      <Button type="submit" variant="primary" label={isStore ? 'Speichern' : 'Anmelden'} disabled={submitting} />
    {/if}
  {/snippet}
</Dialog>

<style>
  .hint {
    margin: 0;
    color: var(--gedaempft);
    font-size: 0.9rem;
  }

  .hint.saved {
    color: var(--status-ok);
  }

  .spacer {
    flex: 1;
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

  [aria-invalid='true'] {
    border-color: var(--fehler);
  }
</style>
