<script>
  import { mountTarget } from './mountTarget.js';
  import MountRow from './MountRow.svelte';

  // Favoriten eines SSH-Hosts als Karte; Klick auf den Pfad öffnet die Detailansicht des Ordners (onSelect).
  let { host, actions, disabled = false, onSelect } = $props();

  const favorites = $derived(host.favorites ?? []);
</script>

{#if favorites.length === 0}
  <p class="empty">Noch keine Favoriten – Ordner unten im Ordnerbrowser merken.</p>
{:else}
  <ul class="favorites">
    {#each favorites as path (path)}
      <MountRow target={mountTarget(host, path)} {actions} label={path} mono {disabled} {onSelect} />
    {/each}
  </ul>
{/if}

<style>
  .favorites {
    list-style: none;
    margin: 0;
    padding: 0;
    background: var(--flaeche);
    border: 1px solid var(--linie);
    border-radius: 12px;
  }
</style>
