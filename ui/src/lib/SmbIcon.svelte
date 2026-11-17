<script>
  let { size = '1.25em', decorative = false } = $props();
</script>

<!-- Stilisiertes Linien-Symbol: Ordner mit zwei Blättern, darunter ein Netzwerkanschluss. Nur Konturen in currentColor. -->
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
  <!-- Ordner mit Lasche oben links -->
  <path d="M2.5 17.5V8a1.5 1.5 0 0 1 1.5-1.5H8l1.8 2H20a1.5 1.5 0 0 1 1.5 1.5v7.5A1.5 1.5 0 0 1 20 19H4a1.5 1.5 0 0 1-1.5-1.5Z" />
  <!-- zwei Blätter als offene Linienzüge, enden an der Ordneroberkante -->
  <path d="M11.5 8.5V4H16.5V8.5" />
  <path d="M14.5 4V1.8H19.5V8.5" />
  <!-- Netzwerkanschluss: Steg, Verbinder, Leiste -->
  <path d="M12 19V21" />
  <rect x="9.5" y="21" width="5" height="2" rx="0.5" />
  <path d="M1.5 25H22.5" />
</svg>

<style>
  .smb-icon {
    flex-shrink: 0;
    vertical-align: -0.25em;
  }
</style>
