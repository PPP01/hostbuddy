<script>
  // Allgemeiner Schalter (role="switch") mit Beschriftung. reason: sichtbarer Sperrgrund neben dem Schalter,
  // per aria-describedby mit ihm verknüpft.
  let { checked = false, label, disabled = false, reason = undefined, onToggle } = $props();

  const reasonId = $props.id();
</script>

<span class="wrap">
  <button
    type="button"
    class="switch"
    class:on={checked}
    role="switch"
    aria-checked={!!checked}
    aria-disabled={disabled ? 'true' : undefined}
    aria-describedby={reason ? reasonId : undefined}
    onclick={() => !disabled && onToggle()}
  >
    <span class="trk" aria-hidden="true"></span>{label}
  </button>
  {#if reason}<span class="reason" id={reasonId}>{reason}</span>{/if}
</span>

<style>
  .wrap {
    display: inline-flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
  }

  .reason {
    font-size: 12.5px;
    color: var(--gedaempft);
  }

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
