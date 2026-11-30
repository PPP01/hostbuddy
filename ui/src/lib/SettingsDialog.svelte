<script>
  import { DEFAULT_SETTINGS, CODE_MODES, RECENT_LIMITS } from './viewModel.js';

  let { open = false, settings, api, onClose, onChanged } = $props();

  const GROUPS = [
    {
      key: 'view',
      legend: 'Ansicht',
      options: [
        { value: 'columns', label: 'Zwei Spalten' },
        { value: 'list', label: 'Liste' }
      ]
    },
    {
      key: 'buttons',
      legend: 'Button-Darstellung',
      options: [
        { value: 'both', label: 'Symbol + Text' },
        { value: 'icon', label: 'Nur Symbol' },
        { value: 'text', label: 'Nur Text' }
      ]
    },
    {
      key: 'theme',
      legend: 'Farbschema',
      options: [
        { value: 'system', label: 'Wie das System' },
        { value: 'light', label: 'Hell' },
        { value: 'dark', label: 'Dunkel' }
      ]
    },
    {
      key: 'codeOpen',
      legend: 'Standard beim Öffnen in VS Code',
      options: CODE_MODES
    },
    {
      key: 'mountedView',
      legend: 'Anzeige im Bereich ›Eingehängt‹',
      options: [
        { value: 'compact', label: 'Kompakt' },
        { value: 'single', label: 'Einzeln' }
      ]
    },
    {
      key: 'recentLimit',
      legend: 'Einträge unter ›Zuletzt‹',
      options: RECENT_LIMITS.map((n) => ({ value: n, label: String(n) }))
    }
  ];

  let shown = $state({ ...DEFAULT_SETTINGS });
  let busy = $state(false);
  let error = $state('');
  let dialogEl = $state();

  // Ein Neuladen der Liste überschreibt die Anzeige erst nach der laufenden Anfrage.
  $effect(() => {
    const incoming = { ...settings };
    if (!busy) shown = incoming;
  });

  $effect(() => {
    if (open) dialogEl?.focus();
  });

  // Beim Öffnen keinen alten Fehlertext zeigen.
  $effect(() => {
    if (open) error = '';
  });

  async function change(key, value) {
    if (busy || shown[key] === value) return;
    busy = true;
    error = '';
    shown[key] = value;
    try {
      await api.setSettings({ [key]: value });
      await onChanged();
    } catch (err) {
      error = err.message || 'Einstellung konnte nicht gespeichert werden.';
    } finally {
      busy = false;
    }
  }

  function onKeydown(e) {
    if (open && e.key === 'Escape') onClose();
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if open}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && onClose()}>
    <div
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-title"
      tabindex="-1"
      bind:this={dialogEl}
    >
      <h2 id="settings-title">Einstellungen</h2>

      {#each GROUPS as g (g.key)}
        <fieldset aria-busy={busy} class:busy>
          <legend>{g.legend}</legend>
          {#each g.options as o (o.value)}
            <label class="option">
              <input
                type="radio"
                name={g.key}
                value={o.value}
                checked={shown[g.key] === o.value}
                onclick={(e) => busy && e.preventDefault()}
                onchange={(e) => {
                  if (busy) e.currentTarget.checked = shown[g.key] === o.value;
                  else change(g.key, o.value);
                }}
              />
              <span>{o.label}</span>
            </label>
          {/each}
        </fieldset>
      {/each}

      {#if error}
        <p class="error" role="alert">{error}</p>
      {/if}

      <div class="actions">
        <button type="button" onclick={onClose}>Schließen</button>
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
    z-index: 20;
  }

  .dialog {
    width: 100%;
    max-width: 420px;
    background: var(--card);
    color: var(--fg);
    border-radius: 8px;
    padding: 1.25rem;
    box-shadow: 0 10px 30px var(--shadow);
    outline: none;
  }

  h2 {
    margin: 0 0 1rem;
    font-size: 1.15rem;
  }

  fieldset {
    margin: 0 0 0.9rem;
    padding: 0;
    border: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem 1.1rem;
  }

  legend {
    padding: 0;
    margin-bottom: 0.35rem;
    font-size: 0.85rem;
    color: var(--muted);
  }

  .option {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    cursor: pointer;
  }

  fieldset.busy .option {
    opacity: 0.6;
    cursor: progress;
  }

  .error {
    margin: 0 0 0.75rem;
    padding: 0.45rem 0.6rem;
    border-radius: 4px;
    background: var(--err-bg);
    color: var(--err-fg);
    font-size: 0.85rem;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
  }

  button {
    padding: 0.4rem 0.8rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
  }
</style>
