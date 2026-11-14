<script>
  let { hosts, children } = $props();
</script>

{#if hosts.length > 0}
  <section class="mounted">
    <h2><span class="dot" aria-hidden="true">●</span> Eingehängt ({hosts.length})</h2>
    <div class="body">
      {@render children?.()}
    </div>
  </section>
{/if}

<style>
  .mounted {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  h2 {
    margin: 0;
    padding: 0.25rem 0.4rem;
    font-size: 1rem;
  }

  .dot {
    color: var(--ok);
  }

  .body {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }
</style>
