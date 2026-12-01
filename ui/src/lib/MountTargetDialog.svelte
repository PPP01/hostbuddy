<script>
  import { untrack } from 'svelte';
  import { KIND } from './mountTarget.js';

  // Eigenes Mount-Ziel (#9) setzen oder auf den Standard zurückstellen.
  // request: { entry, label, current: { target, shared } | null, kind, mounted } oder null (geschlossen).
  // onDone(saved): Dialog schließen; nach Erfolg lädt der Aufrufer neu.
  let { request = null, api, onDone } = $props();

  let value = $state('');
  let shared = $state(false);
  let error = $state('');
  let busy = $state(false);
  let dialogEl = $state();
  let inputEl = $state();

  const isSsh = $derived(request?.kind === KIND.SSH || request?.kind === KIND.SSH_FOLDER);

  // Beim Öffnen vorbelegen; Fokus-Rückgabe an den Auslöser beim Schließen.
  $effect(() => {
    if (!request) return;
    untrack(() => {
      value = request.current?.target ?? '';
      shared = request.current?.shared ?? false;
      error = '';
      busy = false;
    });
    const previous = untrack(() => document.activeElement);
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  });

  $effect(() => {
    if (request && inputEl) inputEl.focus();
  });

  async function save(target, withShared) {
    busy = true;
    error = '';
    try {
      await api.setTarget(request.entry, target, withShared);
      onDone(true);
    } catch (err) {
      error = err.message || 'Ziel konnte nicht gespeichert werden.';
    } finally {
      busy = false;
    }
  }

  function onSubmit(e) {
    e.preventDefault();
    save(value.trim() === '' ? null : value.trim(), isSsh && shared);
  }

  // Fokusfalle über alle bedienbaren Elemente des Dialogs.
  function onDialogKeydown(e) {
    if (e.key !== 'Tab') return;
    const items = [...dialogEl.querySelectorAll('input, button:not(:disabled)')];
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  // Escape gehört allein diesem Dialog.
  function onKeydown(e) {
    if (!request || e.key !== 'Escape') return;
    e.stopPropagation();
    e.preventDefault();
    onDone(false);
  }
</script>

<svelte:window onkeydowncapture={onKeydown} />

{#if request}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && onDone(false)}>
    <div
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mount-target-title"
      tabindex="-1"
      bind:this={dialogEl}
      onkeydown={onDialogKeydown}
    >
      <h2 id="mount-target-title">Ziel für {request.label}</h2>
      <form onsubmit={onSubmit}>
        <label class="field">
          <span>Pfad im Home-Verzeichnis (leer = Standard)</span>
          <input type="text" bind:value bind:this={inputEl} placeholder="~/projekte/…" spellcheck="false" autocomplete="off" />
        </label>
        {#if isSsh}
          <label class="check">
            <input type="checkbox" bind:checked={shared} />
            <span>Auch für andere Benutzer und Container freigeben</span>
          </label>
          <p class="hint">
            Nötig, wenn Container oder Dienste unter einem anderen Benutzer zugreifen (z. B. Podman mit <code>--user</code>
            oder <code>--userns=keep-id</code>). Jeder Prozess auf diesem Rechner erhält dann die Rechte des SSH-Benutzers.
          </p>
        {/if}
        {#if error}
          <p class="error" role="alert">{error}</p>
        {/if}
        <div class="buttons">
          <button type="submit" class="primary" disabled={busy}>Speichern</button>
          <button type="button" disabled={busy || !request.current} onclick={() => save(null, false)}>Standard verwenden</button>
          <button type="button" onclick={() => onDone(false)}>Abbrechen</button>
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
    z-index: 30;
  }

  .dialog {
    outline: none;
    width: 100%;
    max-width: 480px;
    background: var(--card);
    color: var(--fg);
    border-radius: 8px;
    padding: 1.25rem;
    box-shadow: 0 10px 30px var(--shadow);
  }

  h2 {
    margin: 0 0 1rem;
    font-size: 1.1rem;
    overflow-wrap: anywhere;
  }

  form {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
    font-size: 0.9rem;
  }

  input[type='text'] {
    padding: 0.45rem 0.6rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--bg);
    color: var(--fg);
    font-family: monospace;
  }

  .check {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }

  .hint {
    margin: 0;
    font-size: 0.8rem;
    color: var(--muted);
  }

  .error {
    margin: 0;
    font-size: 0.85rem;
    color: var(--err-fg);
    background: var(--err-bg);
    padding: 0.45rem 0.6rem;
    border-radius: 4px;
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  button {
    padding: 0.5rem 0.8rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
  }

  button:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }

  button.primary {
    font-weight: 600;
    border-color: var(--fg);
  }

  input:focus-visible,
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
</style>
