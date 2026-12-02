<script>
  import { ICONS } from '../icons.js';

  let { name, size = 16, filled = false, label = '' } = $props();

  const elements = $derived(ICONS[name] ?? []);
</script>

<!-- Linien-Symbol aus dem eigenen Satz (icons.js) in currentColor; »filled« füllt für gemerkte Zustände (Stern, Lesezeichen). -->
<svg
  class="icon"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill={filled ? 'currentColor' : 'none'}
  stroke="currentColor"
  stroke-width="1.75"
  stroke-linecap="round"
  stroke-linejoin="round"
  role={label ? 'img' : undefined}
  aria-label={label || undefined}
  aria-hidden={label ? undefined : 'true'}
>
  {#each elements as el, i (i)}
    <svelte:element this={el.tag} {...el.attrs} />
  {/each}
</svg>

<style>
  .icon {
    flex-shrink: 0;
  }
</style>
