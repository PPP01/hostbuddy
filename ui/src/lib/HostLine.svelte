<script>
  import { KIND } from './mountTarget.js';
  import MountLine from './MountLine.svelte';
  import FavoriteList from './FavoriteList.svelte';
  import FolderBrowser from './FolderBrowser.svelte';
  import SmbServerPanel from './SmbServerPanel.svelte';

  // Zeile der Listenansicht: den Kopf zeichnet MountLine, hier steht nur der aufklappbare Bereich der Art –
  // beim SSH-Host Favoriten und Ordnerbaum, beim SMB-Server die Freigaben; Freigabe und Teilmount haben keinen.
  // host: der echte Eintrag; target: sein Ziel (bei einer Teilmount-Zeile aus »Eingehängt« der Ordner).
  let {
    host,
    target,
    disabled = false,
    actions,
    buttonStyle = 'both',
    api,
    handle,
    smb = [],
    editMode = false,
    onSmbLoad,
    onSmbRemove,
    onSmbAutoLoad,
    menuExtra = []
  } = $props();

  let favoritesOpen = $state(false);
  let browserOpen = $state(false);
  let sharesOpen = $state(false);

  const line = $derived({ target, host, actions, buttonStyle, handle, menuExtra });
  const favoriteCount = $derived(host.favorites?.length ?? 0);
</script>

{#snippet browserButton()}
  <button
    type="button"
    class="btn-sm edit-fav"
    title="Favoriten bearbeiten"
    aria-expanded={browserOpen}
    onclick={() => (browserOpen = !browserOpen)}
  >
    ★ Favoriten
  </button>
{/snippet}

{#snippet hostArea()}
  {#if favoriteCount > 0}
    <div class="fav-section">
      <button type="button" class="btn-sm fav-toggle" aria-expanded={favoritesOpen} onclick={() => (favoritesOpen = !favoritesOpen)}>
        {favoritesOpen ? '▾' : '▸'} {favoriteCount} {favoriteCount === 1 ? 'Favorit' : 'Favoriten'}
      </button>
      {#if favoritesOpen}
        <FavoriteList {host} {actions} {buttonStyle} {disabled} />
      {/if}
    </div>
  {/if}
  {#if browserOpen}
    <div class="browser-area">
      {#key host.alias}
        <FolderBrowser {host} {api} {actions} {buttonStyle} {disabled} startOpen />
      {/key}
    </div>
  {/if}
{/snippet}

{#snippet sharesButton()}
  <button type="button" class="btn-sm edit-fav" aria-expanded={sharesOpen} onclick={() => (sharesOpen = !sharesOpen)}>
    Freigaben
  </button>
{/snippet}

{#snippet sharesArea()}
  {#if sharesOpen}
    <div class="browser-area">
      {#key host.alias}
        <SmbServerPanel
          {host}
          {target}
          {smb}
          {buttonStyle}
          {disabled}
          {editMode}
          {actions}
          onLoad={onSmbLoad}
          onRemove={onSmbRemove}
          onAutoLoad={onSmbAutoLoad}
        />
      {/key}
    </div>
  {/if}
{/snippet}

{#if target.kind === KIND.SSH}
  <MountLine {...line} expandButton={browserButton} expand={hostArea} />
{:else if target.kind === KIND.SMB_SERVER}
  <MountLine {...line} expandButton={sharesButton} expand={sharesArea} />
{:else}
  <MountLine {...line} />
{/if}

<style>
  .fav-section,
  .browser-area {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    padding: 0.3rem 0.75rem 0.5rem;
  }

  .fav-toggle,
  .edit-fav {
    align-self: flex-start;
  }
</style>
