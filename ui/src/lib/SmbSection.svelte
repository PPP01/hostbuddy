<script>
  import ActionButton from './ActionButton.svelte';
  import { needsLogin, smbEndpoint, smbShareKey } from './viewModel.js';

  let { smb = [], buttonStyle = 'both', editMode = false, disabled = false, api, onRefresh, onError, onLogin } = $props();

  let busy = $state({});

  async function run(key, task) {
    if (busy[key]) return;
    busy[key] = true;
    try {
      await task();
    } finally {
      delete busy[key];
    }
  }

  function loginRequest(server, share, err) {
    return {
      host: server.host,
      share,
      user: server.user ?? '',
      domain: server.domain ?? '',
      error: err.code === 'AUTH_FAILED' ? err.message : ''
    };
  }

  function loadShares(server) {
    return run(`s:${smbShareKey(server.host, '')}`, async () => {
      try {
        await api.smbShares(server.host);
        await onRefresh();
      } catch (err) {
        if (needsLogin(err)) onLogin(loginRequest(server, null, err));
        else onError(err.message || 'Freigaben konnten nicht geladen werden.');
      }
    });
  }

  function mountShare(server, share) {
    return run(smbShareKey(server.host, share.name), async () => {
      try {
        const res = await api.smbMount(server.host, share.name);
        await onRefresh();
        if (res?.note) onError(res.note);
      } catch (err) {
        if (needsLogin(err)) onLogin(loginRequest(server, share.name, err));
        else onError(err.message || 'Einhängen fehlgeschlagen.');
      }
    });
  }

  function unmountShare(server, share) {
    return run(smbShareKey(server.host, share.name), async () => {
      try {
        await api.smbUnmount(server.host, share.name);
        await onRefresh();
      } catch (err) {
        onError(err.message || 'Aushängen fehlgeschlagen.');
      }
    });
  }

  function openShare(server, share) {
    return run(smbShareKey(server.host, share.name), async () => {
      try {
        await api.smbOpen(server.host, share.name);
      } catch (err) {
        onError(err.message || 'Dateimanager konnte nicht geöffnet werden.');
      }
    });
  }

  function removeServer(server) {
    return run(`r:${smbShareKey(server.host, '')}`, async () => {
      try {
        await api.removeSmbServer(server.host);
        await onRefresh();
      } catch (err) {
        onError(err.message || 'Server konnte nicht entfernt werden.');
      }
    });
  }
</script>

{#if smb.length > 0 || editMode}
  <section class="smb" aria-labelledby="smb-title">
    <h2 id="smb-title">SMB-Freigaben</h2>
    {#each smb as server (server.host)}
      <div class="server">
        <div class="head">
          <strong class="name">{server.host}</strong>
          <span class="endpoint">{smbEndpoint(server)}</span>
          <span class="spacer"></span>
          <button
            type="button"
            class="small"
            title="Freigaben laden"
            aria-label="Freigaben von {server.host} laden"
            aria-disabled={disabled ? 'true' : undefined}
            onclick={() => !disabled && loadShares(server)}>↻</button
          >
          {#if editMode}
            <button
              type="button"
              class="small"
              aria-label="Server {server.host} entfernen"
              aria-disabled={disabled ? 'true' : undefined}
              onclick={() => !disabled && removeServer(server)}>Entfernen</button
            >
          {/if}
        </div>
        {#if server.shares.length === 0}
          <p class="empty">Noch keine Freigaben geladen – mit ↻ laden.</p>
        {:else}
          <ul>
            {#each server.shares as share (share.name)}
              <li>
                <span class="dot" class:on={share.mounted} role="img" aria-label={share.mounted ? 'Eingehängt' : 'Nicht eingehängt'}>
                  {share.mounted ? '●' : '○'}
                </span>
                <span class="share">{share.name}</span>
                <span class="spacer"></span>
                {#if share.mounted}
                  <ActionButton action="files" {buttonStyle} {disabled} detail={share.name} onclick={() => openShare(server, share)} />
                  <ActionButton action="unmount" {buttonStyle} {disabled} detail={share.name} onclick={() => unmountShare(server, share)} />
                {:else}
                  <ActionButton action="mount" {buttonStyle} {disabled} primary detail={share.name} onclick={() => mountShare(server, share)} />
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/each}
  </section>
{/if}

<style>
  .smb {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 0.75rem 1rem;
  }

  h2 {
    margin: 0 0 0.5rem;
    font-size: 1.05rem;
  }

  .server + .server {
    margin-top: 0.9rem;
  }

  .head,
  li {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .head {
    padding-bottom: 0.3rem;
    border-bottom: 1px solid var(--line);
  }

  .endpoint {
    color: var(--muted);
    font-size: 0.85rem;
  }

  .spacer {
    flex: 1;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  li {
    padding: 0.35rem 0;
  }

  .dot {
    color: var(--muted);
  }

  .dot.on {
    color: var(--ok);
  }

  .share {
    overflow-wrap: anywhere;
  }

  .empty {
    margin: 0.4rem 0 0;
    color: var(--muted);
    font-size: 0.9rem;
  }

  button.small {
    padding: 0.2rem 0.55rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
    font-size: 0.85rem;
  }

  button.small[aria-disabled='true'] {
    opacity: 0.55;
    cursor: not-allowed;
  }
</style>
