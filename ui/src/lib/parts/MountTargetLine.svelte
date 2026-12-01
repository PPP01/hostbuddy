<script>
  import { canSetTarget, defaultMountPath } from '../viewModel.js';

  // »Ziel: …« eines Eintrags mit Knopf »Ziel ändern…« (#9); nur für Arten mit eigenem Ziel.
  // Eingehängt ist der Knopf gesperrt: ein Ziel ändert sich nur im ausgehängten Zustand.
  let { target, actions, disabled = false } = $props();

  const info = $derived(actions.mountTargetOf(target));
</script>

{#if canSetTarget(target)}
  <span class="mount-target">
    <!-- Ein Element für den Text, sonst trennt der Flex-Abstand Klammern und Pfad. -->
    <span>
      {#if info}
        Ziel: <code>{info.target}</code>{#if info.shared} · für andere freigegeben{/if}{#if info.invalid}
          <span class="invalid">(ungültig, wird ignoriert)</span>{/if}
      {:else}
        Ziel: Standard (<code>{defaultMountPath(target, actions.mountBase())}</code>)
      {/if}
    </span>
    <button
      type="button"
      class="change"
      disabled={target.mounted || disabled}
      title={target.mounted ? 'Zum Ändern erst aushängen' : undefined}
      onclick={() => actions.runAt(target, 'target')}>Ziel ändern…</button
    >
  </span>
{/if}

<style>
  .mount-target {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
    color: var(--muted);
  }

  code {
    color: var(--fg);
  }

  .invalid {
    color: var(--err-fg);
  }

  .change {
    padding: 0.1rem 0.5rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--btn);
    color: var(--fg);
    font: inherit;
    font-size: 0.85rem;
    cursor: pointer;
  }

  .change:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }

  .change:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
</style>
