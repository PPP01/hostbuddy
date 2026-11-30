<script>
  // Statuspunkt: sm 8 px (Baum), md 10 px (Zeilen), lg 12 px (Panelkopf).
  let { mounted, size = 'md' } = $props();

  const text = $derived(mounted ? 'Eingehängt' : 'Nicht eingehängt');
</script>

<span class="dot {size}" class:mounted role="img" title={text} aria-label={text}></span>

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
</style>
