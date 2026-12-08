<script>
  import { ICONS } from '../icons.js';
  import { statusIconOf } from '../mountTarget.js';
  import StatusDot from './StatusDot.svelte';

  // Art-Symbol mit Zustand statt Statuspunkt: Umriss gedämpft (nicht eingehängt), gefüllt grün (eingehängt),
  // linke Hälfte gefüllt (teilweise), grüner gestrichelter Umriss (wartet auf Zugriff, #15). info.outline (offene
  // Formen wie ⏻): nie gefüllt, eingehängt und teilweise nur grün.
  // icon ersetzt das Symbol der Art, wo ein anderes schon eingeführt ist (Kacheln im Überblick: Freigabe als SMB).
  // markIcon: Blitz statt Art-Symbol bei Einhängen bei Zugriff (#15); die Detailseite schaltet es ab.
  let { target, size = 16, icon = undefined, markIcon = true } = $props();

  const uid = $props.id();
  const info = $derived(statusIconOf(target, { markIcon, kindIcon: icon }));
  const elements = $derived(info ? (ICONS[info.icon] ?? []) : []);
</script>

{#if info}
  <span
    class="status-icon"
    class:mounted={info.state === 'mounted'}
    class:partial={info.state === 'partial'}
    class:waiting={info.state === 'waiting'}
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
        <svelte:element this={el.tag} {...el.attrs} fill="none" stroke-dasharray={info.state === 'waiting' ? '3 2.5' : undefined} />
      {/each}
      {#if (info.state === 'mounted' || info.state === 'partial') && !info.outline}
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
  <!-- Nur-Konfiguration-Hosts (#18) haben kein Art-Symbol und behalten den Punkt, mittig in Symbolbreite, damit die Namen mit den Zeilen darüber fluchten. -->
  <span class="dot-slot" style:width={`${size}px`}><StatusDot mounted={target.mounted} partial={target.partial} /></span>
{/if}

<style>
  .status-icon {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--gedaempft);
  }

  .dot-slot {
    display: inline-flex;
    justify-content: center;
    flex-shrink: 0;
  }

  .status-icon.mounted,
  .status-icon.partial,
  .status-icon.waiting {
    color: var(--status-ok);
  }
</style>
