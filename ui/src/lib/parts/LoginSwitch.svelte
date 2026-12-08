<script>
  import { persistAction } from '../viewModel.js';
  import Switch from './Switch.svelte';

  // Schalter »Beim Login einhängen«; ohne Anker-Möglichkeit (canPersist) nichts, ebenso bei Einhängen bei Zugriff
  // (#15): beides zugleich geht nicht, das Kennzeichen »bei Zugriff« daneben sagt es.
  let { target, actions, disabled = false } = $props();
</script>

{#if persistAction(target) && !target.onAccess}
  <Switch
    checked={!!target.persistent}
    label="Beim Login einhängen"
    {disabled}
    onToggle={() => actions.runAt(target, ...persistAction(target))}
  />
{/if}
