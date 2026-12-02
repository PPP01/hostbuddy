<script>
  import Icon from './Icon.svelte';
  import { markAction, markState } from '../viewModel.js';

  // Pin-Schalter für Hosts und SMB-Server (nur Pinnen an/aus): Lesezeichen, Akzentfläche wenn gepinnt.
  let { target, actions, disabled = false } = $props();

  const pinned = $derived(markState(target).level === 1);
</script>

<button
  type="button"
  class:on={pinned}
  aria-pressed={pinned}
  aria-disabled={disabled ? 'true' : undefined}
  title={`${pinned ? 'Nicht mehr pinnen' : 'Pinnen'}: ${target.label}`}
  onclick={() => !disabled && actions.runAt(target, ...markAction(target, pinned ? 0 : 1))}
>
  <Icon name="pinned" size={16} filled={pinned} />{pinned ? 'Pinned' : 'Pinnen'}
</button>

<style>
  button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 12px;
    border-radius: 7px;
    border: 1px solid var(--linie);
    background: var(--flaeche-2);
    color: var(--text);
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
  }

  button.on {
    border-color: transparent;
    background: var(--akzentflaeche);
    color: var(--akzenttext);
  }

  button[aria-disabled='true'] {
    opacity: 0.45;
    cursor: not-allowed;
  }
</style>
