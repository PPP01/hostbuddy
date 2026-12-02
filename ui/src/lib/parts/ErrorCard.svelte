<script>
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import { friendlyError } from '../viewModel.js';

  // Fehlerkarte: verständlicher Titel und Hinweis, Rohtext einklappbar, Knöpfe über den Slot, »Schließen«.
  let { error, onDismiss, children } = $props();

  const friendly = $derived(friendlyError(error));
</script>

<div class="err" role="alert">
  <Icon name="error" size={16} />
  <div class="body">
    <strong>{friendly.title}</strong>
    {#if friendly.hint}<span class="muted">{friendly.hint}</span>{/if}
    {#if error.text}
      <details>
        <summary class="muted">Technische Meldung</summary>
        <span class="mono muted">{error.text}</span>
      </details>
    {/if}
    <div class="line">
      {@render children?.()}
      <Button variant="ghost" size="sm" label="Schließen" onclick={onDismiss} />
    </div>
  </div>
</div>

<style>
  .err {
    display: flex;
    gap: 12px;
    padding: 12px 14px;
    border-radius: 10px;
    background: var(--fehlerflaeche);
    color: var(--text);
    text-align: left;
  }

  .err > :global(.icon) {
    margin-top: 2px;
    color: var(--fehler);
  }

  .body {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }

  .muted {
    color: var(--gedaempft);
    font-size: 13px;
  }

  summary {
    font-size: 12.5px;
    color: var(--gedaempft);
    cursor: pointer;
  }

  .mono {
    display: block;
    margin-top: 4px;
    font-family: var(--font-mono);
    font-size: 12.5px;
    overflow-wrap: anywhere;
  }

  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
</style>
