<script>
  // Statuspunkt: sm 8 px (Baum), md 10 px (Zeilen), lg 12 px (Panelkopf).
  // partial (halb grün/grau): nicht selbst, aber etwas darunter eingehängt; hat Vorrang vor mounted.
  let { mounted, partial = false, size = 'md' } = $props();

  const text = $derived(partial ? 'Teilweise eingehängt' : mounted ? 'Eingehängt' : 'Nicht eingehängt');
</script>

<span class="dot {size}" class:mounted={mounted && !partial} class:partial role="img" title={text} aria-label={text}></span>

<style>
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--muted);
    flex-shrink: 0;
  }

  .dot.sm {
    width: 8px;
    height: 8px;
  }

  .dot.lg {
    width: 12px;
    height: 12px;
  }

  .dot.mounted {
    background: var(--ok);
  }

  .dot.partial {
    background: linear-gradient(90deg, var(--ok) 50%, var(--muted) 50%);
  }
</style>
