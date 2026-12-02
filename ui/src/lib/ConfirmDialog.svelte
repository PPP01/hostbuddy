<script>
  import Dialog from './parts/Dialog.svelte';
  import Button from './parts/Button.svelte';

  // Rückfrage vor einer folgenreichen Aktion. Der Fokus startet auf »Abbrechen«, damit Enter nichts auslöst.
  let { open = false, title, text, confirmLabel, danger = false, onConfirm, onCancel } = $props();
</script>

<Dialog {open} {title} onClose={onCancel} width={420}>
  <p class="text">{text}</p>
  {#snippet footer()}
    <Button label="Abbrechen" onclick={onCancel} />
    <Button variant={danger ? 'danger' : 'primary'} label={confirmLabel} onclick={onConfirm} />
  {/snippet}
</Dialog>

<style>
  .text {
    margin: 0;
    font-size: 13.5px;
    line-height: 1.5;
  }
</style>
