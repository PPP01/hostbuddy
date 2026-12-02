<script>
  // Statuspunkt nach Spec: 8 px, Ring; eingehängt gefüllt, teilweise halb gefüllt, sonst leer.
  // partial (nicht selbst, aber etwas darunter eingehängt) hat Vorrang vor mounted.
  // `size` bleibt für die bisherigen Aufrufer ohne Wirkung (die Spec kennt nur 8 px).
  let { mounted, partial = false } = $props();

  const text = $derived(partial ? 'Teilweise eingehängt' : mounted ? 'Eingehängt' : 'Nicht eingehängt');
</script>

<span class="dot" class:mounted={mounted && !partial} class:partial role="img" title={text} aria-label={text}></span>

<style>
  .dot {
    box-sizing: border-box;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    border: 1.5px solid var(--gedaempft);
    background: transparent;
    flex-shrink: 0;
  }

  .dot.mounted {
    background: var(--status-ok);
    border-color: var(--status-ok);
  }

  .dot.partial {
    background: linear-gradient(90deg, var(--status-ok) 50%, transparent 50%);
    border-color: var(--status-ok);
  }
</style>
