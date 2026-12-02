<script>
  import Icon from './Icon.svelte';
</script>

<span class="persist-mark" title="Wird beim Login eingehängt"><Icon name="login" size={16} label="Beim Login" /></span>

<style>
  .persist-mark {
    display: inline-flex;
    color: var(--akzenttext);
    flex-shrink: 0;
  }
</style>
