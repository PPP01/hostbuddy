<script>
  import { openSlots } from '../mountTarget.js';
  import ActionButton from '../ActionButton.svelte';
  import HostActions from '../HostActions.svelte';

  // Aktionsreihe der Detailansicht: immer dieselben Plätze (Code · Dateien · Remote · Terminal, SMB nur Code ·
  // Dateien); nicht Mögliches bleibt deaktiviert stehen. Hinweis und Fehler (mit »Erneut versuchen« und
  // »Trotzdem lösen«) zeigt HostActions darunter – wie im bisherigen Kopf der rechten Ansicht (panelHead).
  let { target, actions } = $props();

  const slots = $derived(openSlots(target));
  const busy = $derived(actions.stateFor(target.alias).busy);
  const waiting = $derived(slots.some((slot) => slot.disabled));
</script>

<HostActions {target} {actions} panelHead>
  <div class="action-row">
    {#each slots as slot (slot.key)}
      <ActionButton action={slot.key} size="md" disabled={busy || slot.disabled} onclick={() => actions.runAt(target, slot.key)} />
    {/each}
    {#if waiting}
      <span class="hint">Code und Dateien nach dem Einhängen</span>
    {/if}
  </div>
</HostActions>

<style>
  .action-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .hint {
    font-size: 12.5px;
    color: var(--gedaempft);
  }
</style>
