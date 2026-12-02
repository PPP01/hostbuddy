<script>
  import { orderedCodeModes } from './viewModel.js';
  import Dialog from './parts/Dialog.svelte';
  import Button from './parts/Button.svelte';

  let { request = null, defaultMode = 'replace', onChoose } = $props();

  const modes = $derived(orderedCodeModes(defaultMode));
</script>

<!-- Der erste Knopf im Inhalt ist der Standard und bekommt den ersten Fokus. -->
<Dialog open={request !== null} title={request ? `${request.path || request.alias} öffnen in …` : ''} onClose={() => onChoose(null)}>
  <div class="choices">
    {#each modes as m, i (m.value)}
      <Button variant={i === 0 ? 'primary' : 'normal'} label={m.label + (i === 0 ? ' (Standard)' : '')} onclick={() => onChoose(m.value)} />
    {/each}
  </div>
</Dialog>

<style>
  .choices {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .choices :global(.btn) {
    justify-content: flex-start;
  }
</style>
