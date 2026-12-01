<script>
  import ActionBar from './parts/ActionBar.svelte';
  import { hostLineHidesError } from './viewModel.js';

  // Knöpfe, Hinweis und Fehler eines Ziels (Eintrag oder Ordner, auch »/«).
  // hostLine: Host-Zeile der Listenansicht – ohne Ordnerfehler (der steht an der Teilmount-Zeile).
  // panelHead: Kopf der rechten Ansicht – zeigt wie der Host-Kopf Hinweis und Fehler, auch für einen Ordner.
  let { target, actions, buttonStyle = 'both', detail = '', hostLine = false, panelHead = false } = $props();

  const st = $derived(actions.stateFor(target.alias));
  const error = $derived(hostLine && hostLineHidesError(target, st) ? null : actions.visibleError(target, { panelHead }));
  const note = $derived(actions.visibleNote(target, { panelHead }));
  const errorText = $derived(
    error?.code === 'BUSY' ? 'Der Ordner ist noch belegt (z. B. in VS Code geöffnet).' : error?.text
  );
  // »Erneut versuchen« und »Trotzdem lösen« treffen den Ordner, dessen Aushängen fehlschlug, sonst den Host.
  const retryOpts = $derived(st.failedPath ? { path: st.failedPath } : {});
</script>

<div class="host-actions">
  <ActionBar keys={target.actions} busy={st.busy} {detail} {buttonStyle} onRun={(key) => actions.runAt(target, key)} />

  <!-- Der Hinweis gehört dem Kopf, nicht den Ordnerzeilen darunter. -->
  {#if note}
    <p class="note-warn">{note}</p>
  {/if}

  {#if error}
    <div class="error-box" role="alert">
      <span title={error.text}>{errorText}</span>
      {#if st.failedAction}
        <div class="retry">
          <button type="button" class="btn" disabled={st.busy} onclick={() => actions.run(target.alias, 'unmount', retryOpts)}>
            ↻ Erneut versuchen
          </button>
          {#if error.code === 'BUSY' || error.code === 'TIMEOUT'}
            <button type="button" class="btn danger" disabled={st.busy} onclick={() => actions.run(target.alias, 'lazyUnmount', retryOpts)}>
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

  .host-actions :global(.action-bar) {
    justify-content: flex-end;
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

  .danger {
    background: var(--err-fg);
    border-color: var(--err-fg);
    color: var(--card);
  }
</style>
