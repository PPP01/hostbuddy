<script>
  import { mountTarget } from './mountTarget.js';
  import { pathActions } from './viewModel.js';
  import ActionBar from './parts/ActionBar.svelte';

  // path: roher Ordnerpfad eines SSH-Hosts (Favoriten-Zeile), sonst der Eintrag selbst.
  let { host, actions, path, buttonStyle = 'both', detail = '', disabled = false } = $props();

  const target = $derived(mountTarget(host, path));
  const keys = $derived(path === undefined ? target.actions : pathActions(host, path));
  const opts = $derived(path === undefined ? {} : { path });
  const st = $derived(actions.stateFor(host.alias));
  const error = $derived(actions.visibleError(target, path));
  const errorText = $derived(
    error?.code === 'BUSY' ? 'Der Ordner ist noch belegt (z. B. in VS Code geöffnet).' : error?.text
  );
</script>

<div class="host-actions">
  <ActionBar {keys} busy={st.busy} {disabled} {detail} {buttonStyle} onRun={(key) => actions.runFor(host, key, opts)} />

  <!-- Der Hinweis gehört dem Host, nicht den Ordnerzeilen darunter. -->
  {#if st.note && path === undefined}
    <p class="note-warn">{st.note}</p>
  {/if}

  {#if error}
    <div class="error-box" role="alert">
      <span title={error.text}>{errorText}</span>
      {#if st.failedAction}
        <div class="retry">
          <button type="button" class="btn" disabled={disabled || st.busy} onclick={() => actions.run(host.alias, 'unmount', st.failedPath ? { path: st.failedPath } : {})}>
            ↻ Erneut versuchen
          </button>
          {#if error.code === 'BUSY' || error.code === 'TIMEOUT'}
            <button type="button" class="btn danger" disabled={disabled || st.busy} onclick={() => actions.run(host.alias, 'lazyUnmount', st.failedPath ? { path: st.failedPath } : {})}>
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
