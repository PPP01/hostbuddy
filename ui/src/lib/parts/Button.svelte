<script>
  import Icon from './Icon.svelte';

  // Knopf nach Bausteine-Spec: 32 px (md) oder 28 px (sm), Radius 7 px. `iconOnly` ist quadratisch und
  // braucht `label` als Namen. `disabled` setzt nur aria-disabled, damit der Fokus bleibt, wenn eine Aktion startet.
  // `expanded` (optional) setzt aria-expanded für Knöpfe, die einen Bereich auf- und zuklappen.
  let { variant = 'normal', size = 'md', icon = '', iconOnly = false, label, ariaLabel, disabled = false, title, type = 'button', expanded, onclick } = $props();
</script>

<button
  {type}
  class="btn {variant}"
  class:sm={size === 'sm'}
  class:icon-only={iconOnly}
  {title}
  aria-label={ariaLabel ?? (iconOnly ? label : undefined)}
  aria-disabled={disabled ? 'true' : undefined}
  aria-expanded={expanded}
  onclick={(e) => {
    // aria-disabled sperrt weder Klick noch Absenden von selbst.
    if (disabled) return e.preventDefault();
    onclick?.(e);
  }}
>
  {#if icon}<Icon name={icon} size={size === 'sm' ? 14 : 16} />{/if}
  {#if !iconOnly}{label}{/if}
</button>

<style>
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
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

  button.sm {
    height: 28px;
    padding: 0 9px;
    font-size: 12.5px;
  }

  button.icon-only {
    width: 32px;
    padding: 0;
  }

  button.sm.icon-only {
    width: 28px;
  }

  button.primary {
    background: var(--akzent);
    border-color: var(--akzent);
    color: #fff;
  }

  button.ghost {
    background: transparent;
    border-color: transparent;
    color: var(--gedaempft);
  }

  button.danger {
    background: transparent;
    border-color: var(--fehler);
    color: var(--fehler);
  }

  button:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 2px;
  }

  button[aria-disabled='true'] {
    opacity: 0.45;
    cursor: not-allowed;
  }
</style>
