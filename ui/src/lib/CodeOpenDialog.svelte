<script>
  import { untrack } from 'svelte';
  import { orderedCodeModes } from './viewModel.js';

  let { request = null, defaultMode = 'replace', onChoose } = $props();

  const modes = $derived(orderedCodeModes(defaultMode));
  let dialogEl = $state();

  // Fokus-Rückgabe nur an die Anfrage gebunden: merken beim Öffnen, zurückgeben beim Schließen.
  $effect(() => {
    if (!request) return;
    const previous = untrack(() => document.activeElement);
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  });

  // Fokus auf den Standardknopf, sobald der Dialog im DOM steht.
  $effect(() => {
    if (request && dialogEl) dialogEl.querySelector('button')?.focus();
  });

  // Fokusfalle: Tab und Umschalt+Tab kreisen innerhalb der Knöpfe.
  function onDialogKeydown(e) {
    if (e.key !== 'Tab') return;
    const buttons = [...dialogEl.querySelectorAll('button')];
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    } else if (!buttons.includes(document.activeElement)) {
      e.preventDefault();
      first.focus();
    }
  }

  // Capture-Phase am Fenster: Escape gehört allein diesem Dialog und erreicht keinen anderen Handler.
  function onKeydown(e) {
    if (!request || e.key !== 'Escape') return;
    e.stopPropagation();
    e.preventDefault();
    onChoose(null);
  }
</script>

<svelte:window onkeydowncapture={onKeydown} />

{#if request}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && onChoose(null)}>
    <div
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="code-open-title"
      tabindex="-1"
      bind:this={dialogEl}
      onkeydown={onDialogKeydown}
    >
      <h2 id="code-open-title">{request.path || request.alias} öffnen in …</h2>
      <div class="choices">
        {#each modes as m, i (m.value)}
          <button type="button" class:primary={i === 0} onclick={() => onChoose(m.value)}>
            {m.label}{i === 0 ? ' (Standard)' : ''}
          </button>
        {/each}
      </div>
    </div>
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: var(--backdrop);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1rem;
    z-index: 30;
  }

  .dialog {
    outline: none;
    width: 100%;
    max-width: 420px;
    background: var(--card);
    color: var(--fg);
    border-radius: 8px;
    padding: 1.25rem;
    box-shadow: 0 10px 30px var(--shadow);
  }

  h2 {
    margin: 0 0 1rem;
    font-size: 1.1rem;
    overflow-wrap: anywhere;
  }

  .choices {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  button {
    padding: 0.5rem 0.8rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
    text-align: left;
  }

  button.primary {
    font-weight: 600;
    border-color: var(--fg);
  }
</style>
