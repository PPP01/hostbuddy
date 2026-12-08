<script>
  // Hinweis auf einen Automount aus /etc/fstab (#15) mit den Befehlen zum Umstieg; unit: Name der Unit.
  let { unit } = $props();
</script>

<p class="fstab">
  Automount aus /etc/fstab – dort entfernen, um ihn hier zu verwalten.<br />
  <span class="mono">sudo systemctl daemon-reload</span><br />
  <span class="mono">sudo systemctl stop {unit}</span> <span class="muted">oder neu starten</span>
</p>

<style>
  .fstab {
    margin: 6px 0 0;
    font-size: 12.5px;
  }

  .mono {
    font-family: var(--font-mono);
    font-size: 12.5px;
  }

  .muted {
    color: var(--gedaempft);
  }
</style>
