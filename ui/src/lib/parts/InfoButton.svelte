<script>
  import Icon from './Icon.svelte';

  // ⓘ neben einer Beschriftung: blendet den Hinweistext (id `controls`) ein und wieder aus. Hinweise sind zuerst
  // ausgeblendet, damit der Dialog kurz bleibt; Warnungen und Sperrgründe stehen immer da und brauchen keinen Knopf.
  let { open = $bindable(false), label, controls } = $props();
</script>

<button
  type="button"
  class="info"
  class:open
  aria-label={`Hinweis zu »${label}«`}
  aria-expanded={open}
  aria-controls={controls}
  title={open ? 'Hinweis ausblenden' : 'Hinweis anzeigen'}
  onclick={() => (open = !open)}
>
  <Icon name="info" size={16} />
</button>

<style>
  .info {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--gedaempft);
    cursor: pointer;
  }

  .info:hover,
  .info.open {
    color: var(--akzenttext);
  }

  .info:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 1px;
  }
</style>
