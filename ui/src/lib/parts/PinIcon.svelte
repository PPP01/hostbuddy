<script>
  let { size = '1em' } = $props();
</script>

<!-- Stecknadel als Linien-Symbol in currentColor (wie SmbIcon): Kopf, Nadelkörper und Spitze. -->
<svg
  class="pin-icon"
  style:height={size}
  style:width={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.5"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <path d="M9 3.5H15L14 9L17.5 12.5V14H6.5V12.5L10 9L9 3.5Z" />
  <path d="M12 14V21" />
</svg>

<style>
  .pin-icon {
    flex-shrink: 0;
    vertical-align: -0.125em;
  }
</style>
