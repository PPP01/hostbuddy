<script>
  let { size = '1.25em', decorative = false } = $props();
</script>

<!-- Orangefarbener Ordner mit zwei Blättern, darunter Netzwerkanschluss; Farben über CSS-Variablen (theme.css). -->
<svg
  class="smb-icon"
  style:height={size}
  style:width={`calc(${size} * 0.923)`}
  viewBox="0 0 24 26"
  role={decorative ? undefined : 'img'}
  aria-label={decorative ? undefined : 'SMB-Freigabe'}
  aria-hidden={decorative ? 'true' : undefined}
>
  <title>SMB-Freigabe</title>
  <!-- Rückwand mit Lasche oben links -->
  <path
    d="M2 7A1.5 1.5 0 0 1 3.5 5.5H8.2L10 7.5H20.5A1.5 1.5 0 0 1 22 9V18A1.5 1.5 0 0 1 20.5 19.5H3.5A1.5 1.5 0 0 1 2 18Z"
    fill="var(--smb-folder-light, #fbbf5a)"
  />
  <!-- zwei Blätter, leicht versetzt -->
  <rect x="5" y="3.2" width="11" height="10" rx="1" fill="var(--smb-paper, #f1f5f9)" stroke="var(--smb-paper-edge, #cbd5e1)" stroke-width="0.4" />
  <rect x="8" y="1.2" width="11" height="10" rx="1" fill="var(--smb-paper, #f1f5f9)" stroke="var(--smb-paper-edge, #cbd5e1)" stroke-width="0.4" />
  <!-- Vorderseite -->
  <path d="M2 10.5A1.5 1.5 0 0 1 3.5 9H20.5A1.5 1.5 0 0 1 22 10.5V18A1.5 1.5 0 0 1 20.5 19.5H3.5A1.5 1.5 0 0 1 2 18Z" fill="var(--smb-folder, #f08a1c)" />
  <!-- Anschluss: Steg, Verbinderblock, Leiste -->
  <rect x="11" y="19.5" width="2" height="2" fill="var(--smb-wire, #64748b)" />
  <rect x="8.5" y="21" width="7" height="2.2" rx="0.6" fill="var(--smb-wire, #64748b)" />
  <rect x="1" y="23.4" width="22" height="2" rx="1" style="fill: var(--smb-bar, currentColor); fill-opacity: var(--smb-bar-opacity, 0.75)" />
</svg>

<style>
  .smb-icon {
    flex-shrink: 0;
    vertical-align: -0.25em;
  }
</style>
