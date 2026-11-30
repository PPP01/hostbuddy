<script>
  // Anker-Schalter: aus = blass, an = kräftiges Blau, damit der Zustand sofort erkennbar ist.
  let { on, label, disabled = false, onToggle } = $props();
</script>

<button
  type="button"
  class:on
  title={on ? 'Nicht mehr dauerhaft' : 'Dauerhaft einhängen (bei jeder Anmeldung)'}
  aria-label={`Dauerhaft: ${label}`}
  aria-pressed={on}
  {disabled}
  onclick={onToggle}
>
  <span aria-hidden="true">⚓&#xFE0E;</span>
</button>

<style>
  button {
    padding: 0.15rem 0.4rem;
    border: 0;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    font-size: 1rem;
    opacity: 0.4;
  }

  button.on {
    color: var(--accent);
    opacity: 1;
  }

  button:disabled {
    cursor: not-allowed;
  }

  button.on:disabled {
    opacity: 0.55;
  }
</style>
