<script>
  import { untrack } from 'svelte';
  import Dialog from './parts/Dialog.svelte';
  import Button from './parts/Button.svelte';
  import { DEFAULT_SETTINGS, CODE_MODES, RECENT_LIMITS, mountResultText } from './viewModel.js';

  // mountBase: Basisverzeichnis (gespeicherte Form); migration: offener Umzug { from } oder null (#8).
  let { open = false, settings, mountBase = '~/mnt', migration = null, api, onClose, onChanged } = $props();

  let baseValue = $state('~/mnt');
  let moving = $state(false);
  let baseError = $state('');
  let results = $state([]);

  // Beim Öffnen das gespeicherte Basisverzeichnis vorbelegen und alte Ergebnisse vergessen. Nur `open` zählt: das
  // Neuladen nach einem Umzug ändert mountBase und darf die gerade gezeigten Ergebnisse nicht wieder leeren.
  $effect(() => {
    if (!open) return;
    untrack(() => {
      baseValue = mountBase;
      baseError = '';
      results = [];
    });
  });

  // Wechsel bzw. erneuter Versuch: Ergebnisse anzeigen, danach die Ansicht neu laden.
  async function runMove(call) {
    if (moving) return;
    moving = true;
    baseError = '';
    try {
      const res = await call();
      results = res.results ?? [];
      await onChanged();
    } catch (err) {
      baseError = err.message || 'Basisverzeichnis konnte nicht geändert werden.';
    } finally {
      moving = false;
    }
  }

  function submitBase(e) {
    e.preventDefault();
    runMove(() => api.setMountBase(baseValue.trim()));
  }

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
      key: 'recentLimit',
      legend: 'Einträge unter ›Zuletzt‹',
      options: RECENT_LIMITS.map((n) => ({ value: n, label: String(n) }))
    }
  ];

  let shown = $state({ ...DEFAULT_SETTINGS });
  let busy = $state(false);
  let error = $state('');

  // Ein Neuladen der Liste überschreibt die Anzeige erst nach der laufenden Anfrage.
  $effect(() => {
    const incoming = { ...settings };
    if (!busy) shown = incoming;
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
</script>

<Dialog {open} title="Einstellungen" {onClose} busy={moving}>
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

  <fieldset class="base" aria-busy={moving}>
    <legend>Basisverzeichnis für Mounts</legend>
    <form class="base-form" onsubmit={submitBase}>
      <input
        type="text"
        bind:value={baseValue}
        aria-label="Basisverzeichnis für Mounts"
        spellcheck="false"
        autocomplete="off"
        disabled={moving}
      />
      <button type="submit" disabled={moving}>Übernehmen</button>
    </form>
    {#if moving}
      <p class="status" role="status">Ziehe um …</p>
    {/if}
    {#if baseError}
      <p class="error" role="alert">{baseError}</p>
    {/if}
    {#if results.length > 0}
      <ul class="results">
        {#each results as r (r.key + (r.from ?? ''))}
          <li class:problem={r.status !== 'moved'}>{r.label}: {mountResultText(r)}</li>
        {/each}
      </ul>
    {/if}
    {#if migration?.from?.length}
      <p class="pending">Noch nicht umgezogen: Mounts in {migration.from.join(', ')}</p>
      <button type="button" disabled={moving} onclick={() => runMove(() => api.retryMountBase())}>Erneut versuchen</button>
    {/if}
  </fieldset>

  {#if error}
    <p class="error" role="alert">{error}</p>
  {/if}

  {#snippet footer()}
    <Button variant="primary" label="Fertig" onclick={onClose} />
  {/snippet}
</Dialog>

<style>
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

  fieldset.base {
    flex-direction: column;
    flex-wrap: nowrap;
    align-items: stretch;
  }

  .base-form {
    display: flex;
    gap: 0.5rem;
  }

  .base-form input {
    flex: 1;
    min-width: 0;
    padding: 0.35rem 0.5rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--bg);
    color: var(--fg);
    font-family: monospace;
  }

  .base button {
    padding: 0.35rem 0.7rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    cursor: pointer;
    align-self: flex-start;
  }

  .base button:disabled {
    cursor: progress;
    opacity: 0.6;
  }

  .status,
  .pending {
    margin: 0;
    font-size: 0.85rem;
    color: var(--muted);
  }

  .results {
    margin: 0;
    padding-left: 1.1rem;
    font-size: 0.85rem;
  }

  .results .problem {
    color: var(--err-fg);
  }

  .error {
    margin: 0 0 0.75rem;
    padding: 0.45rem 0.6rem;
    border-radius: 4px;
    background: var(--err-bg);
    color: var(--err-fg);
    font-size: 0.85rem;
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
