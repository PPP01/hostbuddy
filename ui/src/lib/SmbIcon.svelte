<script>
  let { size = '1em' } = $props();
</script>

<svg
  class="smb-icon"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.8"
  stroke-linecap="round"
  stroke-linejoin="round"
  role="img"
  aria-label="SMB-Freigabe"
>
  <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 14z" />
  <path d="M12 15.5V19M7 19h10" />
</svg>

<style>
  .smb-icon {
    flex-shrink: 0;
    vertical-align: -0.125em;
  }
</style>
