<script>
  import { mountTarget } from './mountTarget.js';
  import MountRow from './MountRow.svelte';

  let { host, actions, buttonStyle = 'both', disabled = false } = $props();

  const favorites = $derived(host.favorites ?? []);

  // Der rohe Pfad (auch »/«) geht unverändert an actions.run; das Target von »/« ist der ganze Host.
  const unfavorite = (path) => actions.run(host.alias, 'favorite', { path, favorite: false });
</script>

{#if favorites.length === 0}
  <p class="empty">Noch keine Favoriten – im Ordnerbrowser mit ★ setzen.</p>
{:else}
  <ul class="favorites">
    {#each favorites as path (path)}
      <MountRow
        target={mountTarget(host, path)}
        {host}
        {actions}
        {path}
        label={path}
        mono
        {buttonStyle}
        {disabled}
        favorite={{ on: true, removeOnly: true, onToggle: () => unfavorite(path) }}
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
