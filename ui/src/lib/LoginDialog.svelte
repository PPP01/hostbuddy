<script>
  import { tick } from 'svelte';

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

  // Nach dem ersten Absenden zählt nur noch der Fehler des aktuellen Versuchs.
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
  const titleId = 'login-dialog-title';
</script>

{#if request}
  <div class="backdrop" role="presentation">
    <div class="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <h2 id={titleId}>{dialogTitle}</h2>
      {#if request.share}
        <p class="hint">Freigabe »{request.share}«</p>
      {/if}
      {#if isStore && request.hasPassword}
        <p class="hint saved">Ein Passwort ist gespeichert.</p>
      {/if}
      <form onsubmit={handleSubmit}>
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
          <!-- svelte-ignore a11y_autofocus -->
          <input
            type="password"
            bind:this={passwordInput}
            bind:value={password}
            disabled={submitting}
            autocomplete="off"
            autofocus
            required={isStore}
          />
        </label>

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

        {#if shownError}
          <p class="error" role="alert">{shownError}</p>
        {/if}

        <div class="actions">
          {#if isStore}
            <button type="button" disabled={submitting} onclick={cancel}>Abbrechen</button>
            {#if request.hasPassword}
              <button type="button" class="danger" disabled={submitting} onclick={handleRemove}>Entfernen</button>
            {/if}
            <button type="submit" class="primary" disabled={submitting}>Speichern</button>
          {:else}
            <button type="button" disabled={submitting} onclick={cancel}>Abbrechen</button>
            <button type="submit" class="primary" disabled={submitting}>Anmelden</button>
          {/if}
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
    margin: 0 0 0.5rem;
    font-size: 1.15rem;
  }

  .hint {
    margin: 0 0 0.75rem;
    color: var(--muted);
    font-size: 0.9rem;
  }

  .hint.saved {
    color: var(--ok);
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

  label.checkbox {
    flex-direction: row;
    align-items: center;
    gap: 0.5rem;
    color: var(--fg);
  }

  label.checkbox input {
    width: auto;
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

  button:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-fg);
  }

  button.danger {
    background: var(--err-fg);
    border-color: var(--err-fg);
    color: var(--card);
  }
</style>
