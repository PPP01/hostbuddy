<script>
  import { openContextMenu } from './contextMenu.svelte.js';
  import HostActions from './HostActions.svelte';
  import SmbIcon from './SmbIcon.svelte';
  import StatusDot from './parts/StatusDot.svelte';
  import PersistMark from './parts/PersistMark.svelte';

  // Zeile der Listenansicht für alle Arten; Aktionen laufen am target (eine Teilmount-Zeile mit target.path).
  // handle: Ziehgriff der sortierbaren Zone; menuExtra: weitere Menüpunkte.
  // expandButton steht am Ende des Kopfs, expand darunter (aufklappbarer Bereich der Art).
  let { target, actions, buttonStyle = 'both', handle, menuExtra = [], expandButton, expand } = $props();
</script>

<div class="line">
  <!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="main" oncontextmenu={(e) => openContextMenu(e, actions.menuFor(target, menuExtra))}>
    {@render handle?.()}
    <StatusDot mounted={target.mounted} partial={target.partial} />
    {#if target.icon === 'smb'}<SmbIcon decorative />{/if}
    <strong class="alias">{target.label}</strong>
    {#if target.persistent}<PersistMark />{/if}
    <span class="endpoint">{target.endpoint}</span>
    <HostActions {target} {actions} {buttonStyle} hostLine />
    {@render expandButton?.()}
  </div>
  {@render expand?.()}
</div>

<style>
  .line {
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--card);
  }

  .main {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem;
    padding: 0.45rem 0.75rem;
  }

  .alias {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .endpoint {
    color: var(--muted);
    font-size: 0.9rem;
    font-family: monospace;
  }

  .main :global(.host-actions) {
    margin-left: auto;
  }
</style>
