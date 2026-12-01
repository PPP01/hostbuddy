<script>
  import PinIcon from './PinIcon.svelte';

  // Pin-Schalter: aus = blass, an = Akzentfarbe (wie der Anker), damit der Zustand sofort erkennbar ist.
  let { on, label, disabled = false, onToggle } = $props();
</script>

<button
  type="button"
  class:on
  title={on ? 'Nicht mehr pinnen' : 'Pinnen'}
  aria-label={`Pinnen: ${label}`}
  aria-pressed={on}
  {disabled}
  onclick={onToggle}
>
  <PinIcon />
</button>

<style>
  button {
    display: inline-flex;
    align-items: center;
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
