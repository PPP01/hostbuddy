<script>
  import { ACTIONS, configLocked } from './viewModel.js';
  import { KIND, openSlots } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import ActionButton from './ActionButton.svelte';
  import HostActions from './HostActions.svelte';
  import Button from './parts/Button.svelte';
  import MarkButton from './parts/MarkButton.svelte';
  import PersistMark from './parts/PersistMark.svelte';
  import StatusDot from './parts/StatusDot.svelte';

  // Eine Zeile für Favoriten-Ordner, eingehängte Ordner und SMB-Freigaben; Aktionen laufen am target.
  // Statuspunkt, Name (mit onSelect ein Knopf zur Detailansicht), Kennzeichen »beim Login«, Merken, die festen
  // Aktionsplätze und Ein-/Aushängen als Symbolknopf. Login und »Ziel ändern« stehen in der Detailansicht und im
  // Kontextmenü. disabled (SSH-Konfiguration unvollständig) sperrt nur das Merken eines SSH-Ziels (configLocked).
  let { target, actions, label = target.label, disabled = false, mono = false, onSelect } = $props();

  const locked = $derived(configLocked(target, disabled));
  const busy = $derived(actions.stateFor(target.alias).busy);
  const toggle = $derived(target.toggle ? ACTIONS[target.toggle] : null);
</script>

<!-- Tastatur-Alternative: die Knöpfe der Zeile; das Menü ist eine Mausabkürzung -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<li class="row" oncontextmenu={(e) => openContextMenu(e, actions.menuFor(target))}>
  <HostActions {target} {actions}>
    <div class="line">
      <StatusDot mounted={target.mounted} />
      <span class="name">
        {#if onSelect}
          <button
            type="button"
            class="open label"
            class:mono
            title={`${target.label} öffnen`}
            onclick={() => onSelect({ alias: target.alias, path: target.path, server: target.server })}>{label}</button
          >
        {:else}
          <span class="label" class:mono>{label}</span>
        {/if}
        {#if target.persistent}<PersistMark labeled />{/if}
      </span>
      <MarkButton {target} {actions} disabled={locked} size="sm" />
      <div class="acts">
        {#each openSlots(target) as slot (slot.key)}
          <ActionButton
            action={slot.key}
            size="sm"
            detail={label}
            disabled={busy || slot.disabled}
            onclick={() => actions.runAt(target, slot.key)}
          />
        {/each}
        {#if toggle}
          <Button
            size="sm"
            iconOnly
            icon={toggle.icon}
            label={`${label} ${toggle.label.toLowerCase()}`}
            title={toggle.title}
            disabled={busy}
            onclick={() => actions.runAt(target, target.toggle)}
          />
        {/if}
      </div>
    </div>
    {#if target.kind === KIND.SMB_SHARE && target.mountLocation}
      <!-- Freigaben zeigen ihren Ort als Unterzeile (SSH-Ordner in ihrer Detailansicht). -->
      <span class="location">Eingehängt unter <span class="mono">{target.mountLocation}</span></span>
    {/if}
  </HostActions>
</li>

<style>
  .row {
    padding: 9px 14px;
    border-top: 1px solid var(--linie);
  }

  .row:first-child {
    border-top: 0;
  }

  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
  }

  .name {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    flex: 1 1 8rem;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .open {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text);
    font: inherit;
    text-align: left;
    overflow-wrap: anywhere;
    cursor: pointer;
  }

  .open:hover {
    color: var(--akzenttext);
    text-decoration: underline;
  }

  .open:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 2px;
    border-radius: 4px;
  }

  /* Namen ohne Monospace (Freigaben) etwas kräftiger, wie DetailSMB (.srow). */
  .label:not(.mono) {
    font-weight: 500;
  }

  .mono {
    font-family: var(--font-mono);
    font-size: 12.5px;
  }

  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .location {
    padding-left: 20px;
    font-size: 12.5px;
    color: var(--gedaempft);
    overflow-wrap: anywhere;
  }
</style>
