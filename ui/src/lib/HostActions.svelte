<script>
  import { failureApplies, hostActions } from './viewModel.js';
  import ActionButton from './ActionButton.svelte';

  let { host, actions, buttonStyle = 'both', detail = '' } = $props();

  const st = $derived(actions.stateFor(host.alias));
  const showError = $derived(st.error !== '' && failureApplies(host, st));
  const errorText = $derived(
    st.errorCode === 'BUSY' ? 'Der Ordner ist noch belegt (z. B. in VS Code geöffnet).' : st.error
  );

  // Ein Aushänge-Fehler gilt nur, solange der Server eingehängt ist – danach endgültig verwerfen.
  $effect(() => {
    if (!failureApplies(host, st) && !st.busy && st.failedAction !== '') actions.clear(host.alias);
  });
</script>

<div class="host-actions">
  <div class="buttons">
    {#each hostActions(host) as action (action)}
      <ActionButton
        {action}
        {buttonStyle}
        {detail}
        primary={action === 'mount'}
        disabled={st.busy}
        onclick={() => actions.runFor(host, action)}
      />
    {/each}
  </div>

  {#if st.note}
    <p class="note">{st.note}</p>
  {/if}

  {#if showError}
    <div class="error-box" role="alert">
      <span title={st.error}>{errorText}</span>
      {#if st.failedAction}
        <div class="retry">
          <button type="button" disabled={st.busy} onclick={() => actions.run(host.alias, 'unmount', st.failedPath ? { path: st.failedPath } : {})}>
            ↻ Erneut versuchen
          </button>
          {#if st.errorCode === 'BUSY' || st.errorCode === 'TIMEOUT'}
            <button type="button" class="danger" disabled={st.busy} onclick={() => actions.run(host.alias, 'lazyUnmount', st.failedPath ? { path: st.failedPath } : {})}>
              Trotzdem lösen
            </button>
            <span class="hint">Der Ordner wird sofort getrennt, offene Dateien können Daten verlieren.</span>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .host-actions {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    align-items: flex-end;
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    justify-content: flex-end;
  }

  .note {
    margin: 0;
    font-size: 0.85rem;
    color: var(--warn-fg);
    background: var(--warn-bg);
    padding: 0.35rem 0.5rem;
    border-radius: 4px;
  }

  .error-box {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    font-size: 0.85rem;
    color: var(--err-fg);
    background: var(--err-bg);
    padding: 0.45rem 0.6rem;
    border-radius: 4px;
  }

  .retry {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  .hint {
    font-size: 0.8rem;
    color: var(--muted);
  }

  button {
    padding: 0.3rem 0.6rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
    font-size: 0.85rem;
  }

  button.danger {
    background: var(--err-fg);
    border-color: var(--err-fg);
    color: var(--card);
  }

  button:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
</style>
