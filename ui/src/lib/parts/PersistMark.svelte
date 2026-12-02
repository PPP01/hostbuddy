<script>
  import Icon from './Icon.svelte';

  // Kennzeichen »wird beim Login eingehängt«: in der Seitenleiste nur das Symbol, in Zeilen der Detailansicht
  // mit Text (`labeled`, »beim Login«).
  let { labeled = false } = $props();
</script>

<span class="persist-mark" class:labeled title="Wird beim Login eingehängt"
  >{#if labeled}<Icon name="login" size={14} />beim Login{:else}<Icon name="login" size={16} label="Beim Login" />{/if}</span
>

<style>
  .persist-mark {
    display: inline-flex;
    color: var(--akzenttext);
    flex-shrink: 0;
  }

  .labeled {
    align-items: center;
    gap: 5px;
    font-size: 12px;
  }
</style>
