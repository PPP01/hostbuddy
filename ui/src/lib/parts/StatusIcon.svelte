<script>
  import { ICONS } from '../icons.js';
  import { statusIconOf } from '../mountTarget.js';
  import StatusDot from './StatusDot.svelte';

  // Art-Symbol mit Zustand statt Statuspunkt: Umriss gedämpft (nicht eingehängt), gefüllt grün (eingehängt),
  // linke Hälfte gefüllt (teilweise). Nur-Konfiguration-Hosts (#18) haben kein Art-Symbol und behalten den Punkt.
  let { target, size = 16 } = $props();

  const uid = $props.id();
  const info = $derived(statusIconOf(target));
  const elements = $derived(info ? (ICONS[info.icon] ?? []) : []);
</script>

{#if info}
  <span
    class="status-icon"
    class:mounted={info.state === 'mounted'}
    class:partial={info.state === 'partial'}
    role="img"
    title={info.label}
    aria-label={info.label}
  >
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {#each elements as el, i (i)}
        <svelte:element this={el.tag} {...el.attrs} fill="none" />
      {/each}
      {#if info.state !== 'unmounted'}
        {#if info.state === 'partial'}
          <clipPath id={`${uid}-half`}><rect x="0" y="0" width="12" height="24" /></clipPath>
        {/if}
        <g clip-path={info.state === 'partial' ? `url(#${uid}-half)` : undefined}>
          {#each elements as el, i (i)}
            <svelte:element this={el.tag} {...el.attrs} fill="currentColor" />
          {/each}
        </g>
      {/if}
    </svg>
  </span>
{:else}
  <StatusDot mounted={target.mounted} partial={target.partial} />
{/if}

<style>
  .status-icon {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--gedaempft);
  }

  .status-icon.mounted,
  .status-icon.partial {
    color: var(--status-ok);
  }
</style>
