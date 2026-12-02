<script>
  // Abzeichen »Fehler« einer Zeile; ohne Text nichts.
  let { text } = $props();
</script>

{#if text}
  <span class="badge" title={text} role="img" aria-label={`Fehler: ${text}`}>Fehler</span>
{/if}

<style>
  .badge {
    display: inline-flex;
    align-items: center;
    height: 20px;
    padding: 0 7px;
    border-radius: 999px;
    background: var(--fehlerflaeche);
    color: var(--fehler);
    font-size: 11.5px;
    font-weight: 600;
  }
</style>
