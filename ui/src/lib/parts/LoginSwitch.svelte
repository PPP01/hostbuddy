<script>
  import { persistAction, persistReason } from '../viewModel.js';
  import Switch from './Switch.svelte';

  // Schalter »Beim Login einhängen«; ohne Anker-Möglichkeit (canPersist) nichts. Bei Einhängen bei Zugriff (#15)
  // gesperrt, mit sichtbarem Grund.
  let { target, actions, disabled = false } = $props();
</script>

{#if persistAction(target)}
  <Switch
    checked={!!target.persistent}
    label="Beim Login einhängen"
    disabled={disabled || !!target.onAccess}
    reason={persistReason(target)}
    onToggle={() => actions.runAt(target, ...persistAction(target))}
  />
{/if}
