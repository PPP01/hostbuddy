<script>
  import { persistAction } from '../viewModel.js';
  import Switch from './Switch.svelte';

  // Schalter »Beim Login einhängen«; ohne Anker-Möglichkeit (canPersist) nichts.
  let { target, actions, disabled = false } = $props();
</script>

{#if persistAction(target)}
  <Switch
    checked={!!target.persistent}
    label="Beim Login einhängen"
    {disabled}
    onToggle={() => actions.runAt(target, ...persistAction(target))}
  />
{/if}
