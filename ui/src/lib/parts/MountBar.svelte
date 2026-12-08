<script>
  import { KIND } from '../mountTarget.js';
  import { canSetTarget, configLocked, defaultMountPath, targetChangeBlocked } from '../viewModel.js';
  import ActionButton from '../ActionButton.svelte';
  import LoginSwitch from './LoginSwitch.svelte';
  import StatusIcon from './StatusIcon.svelte';

  // Mount-Balken der Detailansicht: Zustand mit einer Pfadangabe (eingehängt: wo; sonst: Ziel), Textlink zum Dialog
  // »Ziel ändern« (nur Arten mit eigenem Ziel), Schalter »Beim Login einhängen« und Ein- bzw. Aushängen.
  // disabled: SSH-Konfiguration unvollständig – sperrt wie in den Zeilen nur Login und Ziel eines SSH-Ziels.
  let { target, actions, disabled = false } = $props();

  const locked = $derived(configLocked(target, disabled));
  const busy = $derived(actions.stateFor(target.alias).busy);
  // Ordner »/« meint den ganzen Host.
  const wholeHost = $derived(target.kind === KIND.SSH || (target.kind === KIND.SSH_FOLDER && target.path === '/'));
  const ownTarget = $derived(canSetTarget(target));
  const info = $derived(ownTarget ? actions.mountTargetOf(target) : null);
  const path = $derived(info?.target ?? defaultMountPath(target, actions.mountBase()));
  // Ein Ziel ändert sich nur im ausgehängten Zustand (der Server lehnt sonst ab); dieselbe Bedingung wie im Kontextmenü.
  const targetBlocked = $derived(targetChangeBlocked(target, disabled));
  const reasonId = $props.id();
</script>

<div class="mount-bar">
  <StatusIcon {target} />
  <div class="text">
    {#if target.mounted}
      Eingehängt unter <span class="mono">{target.mountLocation}</span>
    {:else if target.waiting}
      Wartet auf Zugriff · <span class="muted">Ziel</span> <span class="mono">{path}</span>
    {:else}
      {wholeHost ? 'Ganzer Host nicht eingehängt' : 'Nicht eingehängt'}
      {#if ownTarget}· <span class="muted">Ziel</span> <span class="mono">{path}</span>{/if}
    {/if}
    {#if info?.shared}<span class="muted">· für andere freigegeben</span>{/if}
    {#if info?.invalid}<span class="invalid">(ungültig, wird ignoriert)</span>{/if}
    {#if ownTarget}
      <!-- Ausgehängt folgt der Link auf »Ziel …« und heißt nur »ändern«; der zugängliche Name bleibt »Ziel ändern«. -->
      <button
        type="button"
        class="link"
        aria-label="Ziel ändern"
        aria-disabled={targetBlocked ? 'true' : undefined}
        aria-describedby={target.mounted ? reasonId : undefined}
        title={target.mounted ? 'Zum Ändern erst aushängen' : undefined}
        onclick={() => !targetBlocked && actions.runAt(target, 'target')}>{target.mounted ? 'Ziel ändern' : 'ändern'}</button
      >
      {#if target.mounted}<span class="muted reason" id={reasonId}>Zum Ändern erst aushängen</span>{/if}
    {/if}
    {#if info?.fstabUnit}
      <p class="fstab">
        Automount aus /etc/fstab – dort entfernen, um ihn hier zu verwalten.<br />
        <span class="mono">sudo systemctl daemon-reload</span><br />
        <span class="mono">sudo systemctl stop {info.fstabUnit}</span> <span class="muted">oder neu starten</span>
      </p>
    {/if}
  </div>
  <LoginSwitch {target} {actions} disabled={locked} />
  {#if target.toggle}
    <ActionButton
      action={target.toggle}
      size="md"
      primary={target.toggle === 'mount'}
      disabled={busy}
      onclick={() => actions.runAt(target, target.toggle)}
    />
  {/if}
</div>

<style>
  .mount-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    padding: 12px 14px;
    background: var(--flaeche);
    border: 1px solid var(--linie);
    border-radius: 12px;
  }

  .text {
    flex: 1;
    min-width: 14rem;
    overflow-wrap: anywhere;
  }

  .mono {
    font-family: var(--font-mono);
    font-size: 12.5px;
  }

  .muted {
    color: var(--gedaempft);
  }

  /* Der Grund bricht als Ganzes um, nicht mitten im Satz. */
  .reason {
    font-size: 12.5px;
    white-space: nowrap;
  }

  .fstab {
    margin: 6px 0 0;
    font-size: 12.5px;
  }

  .invalid {
    color: var(--fehler);
  }

  .link {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--akzenttext);
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
  }

  .link:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 2px;
    border-radius: 4px;
  }

  .link[aria-disabled='true'] {
    opacity: 0.45;
    cursor: not-allowed;
  }
</style>
