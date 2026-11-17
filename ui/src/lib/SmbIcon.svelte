<script>
  let { size = '1em', decorative = false } = $props();
</script>

<svg
  class="smb-icon"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.7"
  stroke-linecap="round"
  stroke-linejoin="round"
  role={decorative ? undefined : 'img'}
  aria-label={decorative ? undefined : 'SMB-Freigabe'}
  aria-hidden={decorative ? 'true' : undefined}
>
  {#if decorative}<title>SMB-Freigabe</title>{/if}
  <!-- Ordner links, Verbindungslinie zu zwei Punkten rechts -->
  <path d="M2 7a1.5 1.5 0 0 1 1.5-1.5H7l1.6 2H14A1.5 1.5 0 0 1 15.5 9v7.5A1.5 1.5 0 0 1 14 18H3.5A1.5 1.5 0 0 1 2 16.5z" />
  <path d="M15.5 12.5H18M18 7.5v10M18 7.5h1.5M18 17.5h1.5" />
  <circle cx="21" cy="7.5" r="1.2" fill="currentColor" />
  <circle cx="21" cy="17.5" r="1.2" fill="currentColor" />
</svg>

<style>
  .smb-icon {
    flex-shrink: 0;
    vertical-align: -0.125em;
  }
</style>
