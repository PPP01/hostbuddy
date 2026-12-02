<script>
  import ActionButton from '../ActionButton.svelte';

  // Knopfleiste aus Aktionsschlüsseln (target.actions oder eine Auswahl davon).
  let { keys, busy = false, detail = '', size = 'sm', onRun } = $props();
</script>

<div class="action-bar">
  {#each keys as key (key)}
    <ActionButton action={key} {size} {detail} primary={key === 'mount'} disabled={busy} onclick={() => onRun(key)} />
  {/each}
</div>

<style>
  .action-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }
</style>
