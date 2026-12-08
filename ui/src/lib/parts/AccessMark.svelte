<script>
  import { accessMarkOf } from '../mountTarget.js';
  import Icon from './Icon.svelte';

  // Kennzeichen »wird bei Zugriff eingehängt« (#15) im Mount-Balken der Detailseite, wo das Zustandssymbol Host bzw.
  // Ordner bleibt (in Listen ist das Symbol selbst der Blitz). Pausiert (nach dem Aushängen) gedämpft.
  let { target } = $props();

  const mark = $derived(accessMarkOf(target));
</script>

{#if mark}
  <span class="access-mark" class:paused={mark.paused} title={mark.title}><Icon name="onAccess" size={14} />{mark.text}</span>
{/if}

<style>
  .access-mark {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
    font-size: 12px;
    color: var(--akzenttext);
  }

  .paused {
    color: var(--gedaempft);
  }
</style>
