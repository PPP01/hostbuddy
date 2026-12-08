<script>
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import { friendlyError } from '../viewModel.js';

  // Fehlerkarte: verständlicher Titel und Hinweis, bei übersetzten Meldungen der Rohtext einklappbar, Knöpfe über
  // den Slot, »Schließen«. fallbackTitle: Titel für Unbekanntes; '' zeigt die Meldung selbst (globale Fehler).
  let { error, fallbackTitle, onDismiss, children } = $props();

  const friendly = $derived(friendlyError(error, { fallbackTitle }));
</script>

<div class="err">
  <Icon name="error" size={16} />
  <div class="body">
    <!-- Nur der Meldungstext wird angesagt, nicht der Behälter mit »Schließen« und den Knöpfen. -->
    <div class="msg" role="alert">
      {#if friendly.title}<strong>{friendly.title}</strong>{/if}
      {#if friendly.hint}<span class:muted={friendly.title}>{friendly.hint}</span>{/if}
    </div>
    {#if friendly.raw}
      <details>
        <summary class="muted">Technische Meldung</summary>
        <span class="mono muted">{friendly.raw}</span>
      </details>
    {/if}
    <div class="line">
      {@render children?.()}
      <!-- Mindestens 24×24 px Trefferfläche (WCAG 2.5.8); size sm ist 28 px hoch. -->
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

  .msg {
    display: flex;
    flex-direction: column;
    gap: 6px;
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
