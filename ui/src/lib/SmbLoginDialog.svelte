<script>
  import { tick } from 'svelte';

  // request = { host, share|null, user, domain, error } oder null (geschlossen).
  // Das Passwort lebt nur hier im Zustand: es wird nach dem Absenden und beim Schließen gelöscht.
  let { request = null, onSubmit, onCancel } = $props();

  let user = $state('');
  let domain = $state('');
  let password = $state('');
  let submitting = $state(false);
  let localError = $state('');
  let attempted = $state(false);
  let passwordInput = $state();

  // Beim Öffnen (neue Anfrage) Felder vorbelegen; das Passwort startet immer leer.
  $effect(() => {
    if (request) {
      user = request.user ?? '';
      domain = request.domain ?? '';
      password = '';
      localError = '';
      attempted = false;
    } else {
      password = '';
    }
  });

  // Nach dem ersten Absenden zählt nur noch der Fehler des aktuellen Versuchs.
  const shownError = $derived(attempted ? localError : request?.error || '');

  async function handleSubmit(e) {
    e.preventDefault();
    const creds = { user: user.trim(), domain: domain.trim(), password };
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

  function cancel() {
    password = '';
    onCancel();
  }
</script>

{#if request}
  <div class="backdrop" role="presentation">
    <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="smb-login-title">
      <h2 id="smb-login-title">Anmeldung bei {request.host}</h2>
      {#if request.share}
        <p class="hint">Freigabe »{request.share}«</p>
      {/if}
      <form onsubmit={handleSubmit}>
        <label>
          <span>Benutzer</span>
          <input type="text" bind:value={user} disabled={submitting} autocomplete="off" />
        </label>

        <label>
          <span>Domain</span>
          <input type="text" bind:value={domain} disabled={submitting} autocomplete="off" placeholder="optional" />
        </label>

        <label>
          <span>Passwort</span>
          <!-- svelte-ignore a11y_autofocus -->
          <input type="password" bind:this={passwordInput} bind:value={password} disabled={submitting} autocomplete="off" autofocus />
        </label>

        {#if shownError}
          <p class="error" role="alert">{shownError}</p>
        {/if}

        <div class="actions">
          <button type="button" disabled={submitting} onclick={cancel}>Abbrechen</button>
          <button type="submit" class="primary" disabled={submitting}>Anmelden</button>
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
