<script>
  import { persistAction } from '../viewModel.js';

  // Schalter »Beim Login einhängen«; ohne Anker-Möglichkeit (canPersist) nichts.
  let { target, actions, disabled = false } = $props();
</script>

{#if persistAction(target)}
  <button
    type="button"
    class="switch"
    class:on={target.persistent}
    role="switch"
    aria-checked={!!target.persistent}
    aria-disabled={disabled ? 'true' : undefined}
    onclick={() => !disabled && actions.runAt(target, ...persistAction(target))}
  >
    <span class="trk" aria-hidden="true"></span>Beim Login einhängen
  </button>
{/if}

<style>
  .switch {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--text);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }

  .trk {
    position: relative;
    flex: none;
    width: 32px;
    height: 18px;
    border-radius: 999px;
    background: var(--linie);
  }

  .trk::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: #fff;
  }

  .on .trk {
    background: var(--akzent);
  }

  .on .trk::after {
    left: 16px;
  }

  .switch[aria-disabled='true'] {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .switch:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 3px;
    border-radius: 4px;
  }
</style>
