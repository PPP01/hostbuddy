<script>
  import ActionButton from '../ActionButton.svelte';

  // Knopfleiste aus Aktionsschlüsseln (target.actions oder eine Auswahl davon).
  let { keys, busy = false, disabled = false, detail = '', buttonStyle = 'both', primaryKey = 'mount', onRun } = $props();
</script>

<div class="action-bar">
  {#each keys as key (key)}
    <ActionButton action={key} {buttonStyle} {detail} primary={key === primaryKey} disabled={disabled || busy} onclick={() => onRun(key)} />
  {/each}
</div>

<style>
  .action-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }
</style>
