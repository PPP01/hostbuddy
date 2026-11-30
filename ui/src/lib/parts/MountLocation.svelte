<script>
  // »Eingehängt unter …« aus target.mountLocation (Link oder Mountpunkt); ohne Ort nichts.
  // Schrift und Einzug setzt die umgebende Zeile oder das Panel über die Klasse.
  let { target } = $props();
</script>

{#if target.mountLocation}
  <span class="mount-location">Eingehängt unter <code>{target.mountLocation}</code></span>
{/if}
