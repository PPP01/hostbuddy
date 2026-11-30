<script>
  // Fehlermarke »!« einer Zeile; ohne Text nichts.
  let { text } = $props();
</script>

{#if text}
  <span class="err-mark" title={text} role="img" aria-label={`Fehler: ${text}`}>!</span>
{/if}

<style>
  .err-mark {
    padding: 0 0.4rem;
    border-radius: 999px;
    background: var(--err-bg);
    color: var(--err-fg);
    font-weight: 700;
    font-size: 0.8rem;
  }
</style>
