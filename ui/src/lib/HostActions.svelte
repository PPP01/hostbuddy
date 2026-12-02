<script>
  import ActionBar from './parts/ActionBar.svelte';
  import Button from './parts/Button.svelte';
  import ErrorCard from './parts/ErrorCard.svelte';
  import { hostLineHidesError } from './viewModel.js';

  // Knöpfe, Hinweis und Fehler eines Ziels (Eintrag oder Ordner, auch »/«).
  // hostLine: Host-Zeile der Listenansicht – ohne Ordnerfehler (der steht an der Teilmount-Zeile).
  // panelHead: Kopf der rechten Ansicht – zeigt wie der Host-Kopf Hinweis und Fehler, auch für einen Ordner.
  // children: eigene Bedienelemente statt der Knopfleiste (Aktionsreihe, Favoritenzeile); Hinweis und Fehler
  // stehen darunter in voller Breite.
  let { target, actions, detail = '', size = 'sm', hostLine = false, panelHead = false, children } = $props();

  const st = $derived(actions.stateFor(target.alias));
  const error = $derived(hostLine && hostLineHidesError(target, st) ? null : actions.visibleError(target, { panelHead }));
  const note = $derived(actions.visibleNote(target, { panelHead }));
  // »Erneut versuchen« und »Trotzdem lösen« treffen den Ordner, dessen Aushängen fehlschlug, sonst den Host.
  const retryOpts = $derived(st.failedPath ? { path: st.failedPath } : {});

  let root = $state();

  // Der »Schließen«-Knopf verschwindet mit der Meldung; der Fokus geht an den Block der Aktionen, statt auf die
  // Seite zurückzufallen. Bewusst nicht an einen Knopf: ein gehaltenes Enter löste sonst z. B. »Aushängen« aus.
  function dismiss() {
    actions.dismiss(target.alias);
    root?.focus();
  }
</script>

<div class="host-actions" class:own={children} bind:this={root} tabindex="-1">
  {#if children}
    {@render children()}
  {:else}
    <ActionBar keys={target.actions} busy={st.busy} {detail} {size} onRun={(key) => actions.runAt(target, key)} />
  {/if}

  <!-- Der Hinweis gehört dem Kopf, nicht den Ordnerzeilen darunter. -->
  {#if note}
    <p class="note-warn">{note}</p>
  {/if}

  {#if error}
    <!-- Schließt die Meldung für den ganzen Server: auch das »Fehler«-Abzeichen in der Serverliste verschwindet. -->
    <ErrorCard {error} onDismiss={dismiss}>
      {#if st.failedAction}
        <Button size="sm" icon="reload" label="Erneut versuchen" disabled={st.busy} onclick={() => actions.run(target.alias, 'unmount', retryOpts)} />
        {#if error.code === 'BUSY' || error.code === 'TIMEOUT'}
          <Button
            variant="danger"
            size="sm"
            icon="unmount"
            label="Trotzdem lösen"
            disabled={st.busy}
            onclick={() => actions.run(target.alias, 'lazyUnmount', retryOpts)}
          />
          <span class="hint">Der Ordner wird sofort getrennt, offene Dateien können Daten verlieren.</span>
        {/if}
      {/if}
    </ErrorCard>
  {/if}
</div>

<style>
  .host-actions {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    align-items: flex-end;
  }

  .host-actions.own {
    align-items: stretch;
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

  .host-actions :global(.err) {
    align-self: stretch;
  }

  .hint {
    font-size: 0.8rem;
    color: var(--muted);
  }
</style>
