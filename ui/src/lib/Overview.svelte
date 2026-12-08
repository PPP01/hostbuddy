<script>
  import { ACTIONS, overviewStatus, overviewTiles, pinnedNotMounted } from './viewModel.js';
  import { KIND, labelParts, mountTarget, openSlots } from './mountTarget.js';
  import { openContextMenu } from './contextMenu.svelte.js';
  import ActionButton from './ActionButton.svelte';
  import Button from './parts/Button.svelte';
  import Icon from './parts/Icon.svelte';
  import StatusIcon from './parts/StatusIcon.svelte';
  import ErrorMark from './parts/ErrorMark.svelte';

  // Startschirm ohne Auswahl: Eingehängtes und gepinnte Einträge als Kacheln, »Zuletzt« als Pillen. mountedRows
  // sind Zeilen { key, host, path } aus mountedItems (wie die Eingehängt-Leiste), pinnedRows/recentRows Zeilen
  // { entry, host, path } aus resolveEntries; smb (mit Freigabenliste) zählt die Freigaben der SMB-Server.
  let { mountedRows = [], pinnedRows, recentRows, smb = [], actions, onSelect } = $props();

  const mountedTiles = $derived(overviewTiles(mountedRows, smb));
  // Gepinntes und Eingehängtes steht nur unter »Eingehängt«.
  const pinnedTiles = $derived(overviewTiles(pinnedNotMounted(pinnedRows), smb));
  const status = $derived(overviewStatus(mountedRows.length, pinnedRows.length));
  const pills = $derived(
    recentRows.map((row) => ({ entry: row.entry, target: mountTarget(row.host, row.path) }))
  );
</script>

{#snippet tile({ target, subtitle, mono })}
  {@const parts = labelParts(target)}
  {@const toggle = target.toggle ? ACTIONS[target.toggle] : null}
  {@const busy = actions.stateFor(target.alias).busy}
  {@const error = actions.visibleError(target)}
  <!-- Tastatur-Alternative zum Menü: die Knöpfe der Kachel -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="tile" oncontextmenu={(e) => openContextMenu(e, actions.menuFor(target))}>
    <button type="button" class="top" onclick={() => onSelect(target)}>
      <!-- Die Kachel trägt Art und Zustand selbst (#24); ein zweites kleines Symbol rechts würde doppeln. -->
      <span class="ico"><StatusIcon {target} icon={target.icon} /></span>
      <span class="text">
        <span class="name"
          >{parts.name}{#if parts.sub}{' '}<span class="sub" class:mono={target.kind === KIND.SSH_FOLDER}>{parts.sub}</span
            >{/if}</span
        >
        <span class="subtitle"
          >{subtitle.slice(0, subtitle.length - mono.length)}{#if mono}<span class="mono">{mono}</span>{/if}</span
        >
      </span>
      <ErrorMark text={error?.text} />
    </button>
    <!-- Reihenfolge wie Kombi: erst die Öffnen-Aktionen, Ein-/Aushängen zuletzt als Symbolknopf wie in den
         Favoritenzeilen (MountRow) – mit Text passten fünf Knöpfe bei 1280 px nicht in eine Reihe. -->
    <div class="acts">
      {#if target.kind === KIND.SMB_SERVER}
        <Button size="sm" icon="forward" label="Öffnen" ariaLabel={`${target.label} öffnen`} onclick={() => onSelect(target)} />
      {:else}
        {#each openSlots(target) as slot (slot.key)}
          <ActionButton
            action={slot.key}
            detail={target.label}
            disabled={busy || slot.disabled}
            onclick={() => actions.runAt(target, slot.key)}
          />
        {/each}
        {#if toggle}
          <Button
            size="sm"
            iconOnly
            icon={toggle.icon}
            label={`${toggle.label} – ${target.label}`}
            title={`${toggle.title} – ${target.label}`}
            disabled={busy}
            onclick={() => actions.runAt(target, target.toggle)}
          />
        {/if}
      {/if}
    </div>
  </div>
{/snippet}

<div class="overview">
  <div>
    <h1>Überblick</h1>
    <p class="lead">{status}</p>
  </div>

  {#if mountedTiles.length > 0}
    <section aria-labelledby="overview-mounted">
      <h2 id="overview-mounted"><Icon name="mount" size={16} />Eingehängt</h2>
      <div class="tiles">
        {#each mountedTiles as t (t.key)}
          {@render tile(t)}
        {/each}
      </div>
    </section>
  {/if}

  <!-- Ohne Pins der Leerzustand; sind alle Pins eingehängt, entfällt der Abschnitt. -->
  {#if pinnedRows.length === 0 || pinnedTiles.length > 0}
    <section aria-labelledby="overview-pinned">
      <h2 id="overview-pinned"><Icon name="pinned" size={16} filled />Pinned</h2>
      {#if pinnedTiles.length > 0}
        <div class="tiles">
          {#each pinnedTiles as t (t.key)}
            {@render tile(t)}
          {/each}
        </div>
      {:else}
        <p class="empty">
          Noch nichts gepinnt. Gepinnte Server, Ordner und Freigaben stehen hier – pinnen lässt sich in der Detailansicht
          über »Pinnen« bzw. »Merken« oder per Rechtsklick in der Liste.
        </p>
      {/if}
    </section>
  {/if}

  <section aria-labelledby="overview-recent">
    <h2 id="overview-recent"><Icon name="recent" size={16} />Zuletzt</h2>
    {#if pills.length > 0}
      <div class="recent">
        {#each pills as { entry, target } (target.key)}
          {@const parts = labelParts(target)}
          <button
            type="button"
            class="pill"
            title={`Eingehängt am ${new Date(entry.at).toLocaleString('de-DE')}`}
            onclick={() => onSelect(target)}
          >
            <StatusIcon {target} size={14} />
            <span>{parts.name}{#if parts.sub}{' '}<span class="sub">{parts.sub}</span>{/if}</span>
          </button>
        {/each}
      </div>
    {:else}
      <p class="empty">Noch nichts über die App eingehängt.</p>
    {/if}
  </section>
</div>

<style>
  /* Innenabstand setzt die Spalte (ColumnsView .right). */
  .overview {
    display: flex;
    flex-direction: column;
    gap: 22px;
  }

  h1 {
    margin: 0;
    font-size: 22px;
    letter-spacing: -0.015em;
  }

  .lead {
    margin: 2px 0 0;
    color: var(--gedaempft);
  }

  section {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  h2 {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--gedaempft);
  }

  .tiles {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }

  @media (max-width: 899px) {
    .tiles {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  .tile {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px;
    background: var(--flaeche);
    border: 1px solid var(--linie);
    border-radius: 12px;
  }

  .top {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--text);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .top:focus-visible,
  .pill:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 2px;
  }

  .ico {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 34px;
    height: 34px;
    border-radius: 8px;
    background: var(--chip);
    color: var(--gedaempft);
  }

  .text {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
  }

  .name {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sub {
    color: var(--gedaempft);
  }

  .subtitle {
    font-size: 12.5px;
    color: var(--gedaempft);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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

  .recent {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 12px;
    border-radius: 999px;
    border: 1px solid var(--linie);
    background: var(--flaeche);
    color: var(--text);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }

  .empty {
    margin: 0;
    color: var(--gedaempft);
  }
</style>
