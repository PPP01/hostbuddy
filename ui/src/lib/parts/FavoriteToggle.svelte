<script>
  // Stern-Schalter. removeOnly: der Stern kann nur entfernen (Favoritenliste), daher ohne aria-pressed.
  let { on, label, disabled = false, removeOnly = false, onToggle } = $props();

  const title = $derived(on || removeOnly ? 'Favorit entfernen' : 'Als Favorit setzen');
</script>

<button
  type="button"
  class:on={on || removeOnly}
  {title}
  aria-label={removeOnly ? `Favorit entfernen: ${label}` : `Favorit: ${label}`}
  aria-pressed={removeOnly ? undefined : on}
  {disabled}
  onclick={onToggle}
>
  <span aria-hidden="true">{on || removeOnly ? '★' : '☆'}</span>
</button>

<style>
  button {
    padding: 0.15rem 0.4rem;
    border: 0;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    font-size: 1rem;
  }

  button.on {
    color: var(--accent);
  }

  button:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
</style>
