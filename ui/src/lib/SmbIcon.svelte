<script>
  let { size = '1.25em', decorative = false } = $props();
</script>

<!-- Stilisiertes Linien-Symbol: Ordner, darunter ein Netzwerkanschluss. Nur Konturen in currentColor. -->
<svg
  class="smb-icon"
  style:height={size}
  style:width={`calc(${size} * 0.923)`}
  viewBox="0 0 24 26"
  fill="none"
  stroke="currentColor"
  stroke-width="1.5"
  stroke-linecap="round"
  stroke-linejoin="round"
  role={decorative ? undefined : 'img'}
  aria-label={decorative ? undefined : 'SMB-Freigabe'}
  aria-hidden={decorative ? 'true' : undefined}
>
  {#if !decorative}
    <title>SMB-Freigabe</title>
  {/if}
  <!-- Ordner: Lasche oben links (Oberkante y 2.5, 45°-Schräge bis zum Körper bei y 6.5), Körper bis y 16.5 -->
  <path d="M2.5 15V4A1.5 1.5 0 0 1 4 2.5H7L11 6.5H20A1.5 1.5 0 0 1 21.5 8V15A1.5 1.5 0 0 1 20 16.5H4A1.5 1.5 0 0 1 2.5 15Z" />
  <!-- Steg von der Ordnerunterkante zum Verbinder; der Verbinder sitzt mittig auf der Linie (y 22.5), die Linie läuft links und rechts hinein -->
  <path d="M12 16.5V20.25" />
  <rect x="9.75" y="20.25" width="4.5" height="4.5" rx="0.8" />
  <path d="M1.5 22.5H9.75M14.25 22.5H22.5" />
</svg>

<style>
  .smb-icon {
    flex-shrink: 0;
    vertical-align: -0.25em;
  }
</style>
