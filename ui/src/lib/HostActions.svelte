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

  let root = $state();

  // Der ✕-Knopf verschwindet mit der Meldung; der Fokus geht an den Block der Aktionen, statt auf die
  // Seite zurückzufallen. Bewusst nicht an einen Knopf: ein gehaltenes Enter löste sonst z. B. »Aushängen« aus.
  function dismiss() {
    actions.dismiss(target.alias);
    root?.focus();
  }
</script>

<div class="host-actions" bind:this={root} tabindex="-1">
  <ActionBar keys={target.actions} busy={st.busy} {detail} {buttonStyle} onRun={(key) => actions.runAt(target, key)} />

  <!-- Der Hinweis gehört dem Kopf, nicht den Ordnerzeilen darunter. -->
  {#if note}
    <p class="note-warn">{note}</p>
  {/if}

  {#if error}
    <div class="error-box" role="alert">
      <div class="error-head">
        <span title={error.text}>{errorText}</span>
        <!-- Schließt die Meldung für den ganzen Server: auch das »!« in der Serverliste verschwindet. -->
        <button
          type="button"
          class="dismiss"
          aria-label="Fehlermeldung schließen"
          title="Fehlermeldung schließen"
          onclick={dismiss}>✕</button
        >
      </div>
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

  .host-actions:focus {
    outline: none;
  }

  .host-actions:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 4px;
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

  .error-head {
    display: flex;
    align-items: flex-start;
    gap: 0.5rem;
  }

  .error-head span {
    flex: 1;
  }

  .dismiss {
    flex: none;
    padding: 0 0.2rem;
    border: none;
    border-radius: 3px;
    background: none;
    color: inherit;
    font: inherit;
    line-height: 1.2;
    cursor: pointer;
  }

  .dismiss:hover {
    background: color-mix(in srgb, currentColor 15%, transparent);
  }

  .dismiss:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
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
