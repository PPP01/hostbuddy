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
  <title>SMB-Freigabe</title>
  <!-- Ordner mit Lasche oben links (y 2.75 bis 16) -->
  <path d="M2.5 14.5V4.25a1.5 1.5 0 0 1 1.5-1.5H8.5l2 2.25H20a1.5 1.5 0 0 1 1.5 1.5V14.5a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5Z" />
  <!-- Steg von der Ordnerunterkante zum Verbinder; der Verbinder steht mit seiner Unterkante auf der Linie (y 24.5) -->
  <path d="M12 16V20" />
  <rect x="9" y="20" width="6" height="4.5" rx="0.5" />
  <path d="M1.5 24.5H22.5" />
</svg>

<style>
  .smb-icon {
    flex-shrink: 0;
    vertical-align: -0.25em;
  }
</style>
