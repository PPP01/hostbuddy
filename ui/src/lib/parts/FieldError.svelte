<script>
  // Fehlermeldung direkt unter dem Eingabefeld, zu dem sie gehört (oder unten im Dialog, wenn sie keines hat).
  // Das Feld verweist per aria-describedby auf `id` und trägt aria-invalid.
  let { id = undefined, message = '' } = $props();
</script>

{#if message}
  <p class="field-error" {id} role="alert">{message}</p>
{/if}

<style>
  .field-error {
    margin: 0;
    padding: 0.45rem 0.6rem;
    border-radius: 4px;
    background: var(--fehlerflaeche);
    color: var(--fehler);
    font-size: 0.85rem;
  }
</style>
