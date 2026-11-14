<script>
  import { ACTIONS } from './viewModel.js';

  let { action, buttonStyle = 'both', onclick, disabled = false, primary = false } = $props();

  const def = $derived(ACTIONS[action]);
</script>

<button
  type="button"
  class:primary
  class:icon-only={buttonStyle === 'icon'}
  title={def.title}
  aria-label={def.title}
  {disabled}
  {onclick}
>
  {#if buttonStyle !== 'text'}<span class="icon" aria-hidden="true">{def.icon}</span>{/if}
  {#if buttonStyle !== 'icon'}<span class="label">{def.label}</span>{/if}
</button>

<style>
  button {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.3rem 0.6rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
    font-size: 0.85rem;
    white-space: nowrap;
  }

  button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-fg);
  }

  button:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
</style>
