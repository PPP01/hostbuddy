<script>
  import { ACTIONS } from './viewModel.js';

  let { action, buttonStyle = 'both', onclick, disabled = false, primary = false, detail = '' } = $props();

  const def = $derived(ACTIONS[action]);
  const title = $derived(detail ? `${def.title} – ${detail}` : def.title);
  const ariaLabel = $derived(detail ? `${def.label} – ${detail}` : def.title);

  // Kein `disabled`: der Knopf soll den Fokus behalten, wenn eine Aktion startet.
</script>

<button
  type="button"
  class="btn"
  class:primary
  class:icon-only={buttonStyle === 'icon'}
  {title}
  aria-label={ariaLabel}
  aria-disabled={disabled ? 'true' : undefined}
  onclick={(e) => !disabled && onclick?.(e)}
>
  {#if buttonStyle !== 'text'}<span class="icon" aria-hidden="true">{def.icon}</span>{/if}
  {#if buttonStyle !== 'icon'}<span class="label">{def.label}</span>{/if}
</button>

<style>
  button {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    white-space: nowrap;
  }

  button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-fg);
  }
</style>
