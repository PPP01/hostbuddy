<script>
  import { favoriteAction } from './viewModel.js';
  import { mountTarget } from './mountTarget.js';
  import MountRow from './MountRow.svelte';

  let { host, actions, buttonStyle = 'both', disabled = false } = $props();

  const favorites = $derived(host.favorites ?? []);
</script>

{#if favorites.length === 0}
  <p class="empty">Noch keine Favoriten – im Ordnerbrowser mit ★ setzen.</p>
{:else}
  <ul class="favorites">
    {#each favorites as path (path)}
      {@const folder = mountTarget(host, path)}
      <!-- Jeder Pfad steht in favorites: der Stern entfernt den Favoriten. -->
      <MountRow
        target={folder}
        {actions}
        label={path}
        mono
        {buttonStyle}
        {disabled}
        favorite={{ on: true, removeOnly: true, onToggle: () => actions.runAt(folder, ...favoriteAction(folder)) }}
      />
    {/each}
  </ul>
{/if}

<style>
  .favorites {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }
</style>
