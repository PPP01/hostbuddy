<script>
  import { KIND } from '../mountTarget.js';
  import { configLocked, markState } from '../viewModel.js';
  import PopupMenu from '../PopupMenu.svelte';
  import Icon from './Icon.svelte';
  import MarkButton from './MarkButton.svelte';
  import PinSwitch from './PinSwitch.svelte';

  // Kopf einer Detailansicht: Symbol der Art, Titel (SSH-Ordner als Pfad in Monospace), Unterzeile; rechts Merken
  // (Pinnen-Schalter bei Hosts und Servern, sonst die Stufen-Auswahl) und »⋯« mit den Verwaltungseinträgen.
  // disabled: SSH-Konfiguration unvollständig – sperrt Merken eines SSH-Ziels (configLocked); das Menü sperrt selbst.
  // back/onBack: Rücksprung-Link über dem Titel (»‹ ha«). subtitle: eigene Unterzeile (Snippet), sonst `user@host`.
  // badge: Abzeichen neben dem Titel (»SMB«). extra: weitere Verwaltungseinträge im »⋯« (z. B. »Server entfernen …«).
  let { target, actions, disabled = false, back = '', onBack, subtitle, extra = [], badge = '' } = $props();

  const KIND_ICONS = { [KIND.SSH]: 'host', [KIND.SSH_FOLDER]: 'folder', [KIND.SMB_SHARE]: 'smb', [KIND.SMB_SERVER]: 'smb' };

  const locked = $derived(configLocked(target, disabled));
  const mode = $derived(markState(target).mode);
  const mono = $derived(target.kind === KIND.SSH_FOLDER);
  // Freigabe: nur der Name (subPath »/Musik«); der Server steht in der Unterzeile.
  const title = $derived(mono ? target.subPath : target.kind === KIND.SMB_SHARE ? target.subPath.replace(/^\//, '') : target.label);
  const manage = $derived(actions.manageMenuFor(target, extra));
  const manageNames = $derived(manage.map((item) => item.label.replace(/ …$/, '')).join(', '));
</script>

<div class="detail-head">
  {#if back}
    <button type="button" class="back" aria-label={`Zum Server ${back}`} onclick={() => onBack?.()}><Icon name="back" size={16} />{back}</button>
  {/if}
  <div class="row">
    <div class="titles">
      <div class="title-line">
        <span class="kind"><Icon name={KIND_ICONS[target.kind]} size={16} /></span>
        <h1 class:mono>{title}</h1>
        {#if badge}<span class="badge">{badge}</span>{/if}
      </div>
      <div class="subtitle">
        {#if subtitle}{@render subtitle()}{:else}<span class="mono">{target.endpoint}</span>{/if}
      </div>
    </div>
    {#if mode === 'toggle'}
      <PinSwitch {target} {actions} disabled={locked} />
    {:else if mode === 'levels'}
      <MarkButton {target} {actions} disabled={locked} />
    {/if}
    {#if manage.length > 0}
      <PopupMenu items={manage} icon="more" iconOnly ghost title={`Weitere Aktionen: ${manageNames}`} />
    {/if}
  </div>
</div>

<style>
  .detail-head {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
  }

  .back {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--akzenttext);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }

  .back:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 2px;
    border-radius: 4px;
  }

  .row {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    align-self: stretch;
  }

  .titles {
    flex: 1;
    min-width: 0;
  }

  .title-line {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .kind {
    display: inline-flex;
    color: var(--gedaempft);
  }

  h1 {
    margin: 0;
    font-size: 24px;
    letter-spacing: -0.015em;
    overflow-wrap: anywhere;
  }

  h1.mono {
    font-family: var(--font-mono);
    font-size: 22px;
  }

  .badge {
    display: inline-flex;
    align-items: center;
    height: 20px;
    padding: 0 7px;
    border-radius: 999px;
    background: var(--chip);
    color: var(--gedaempft);
    font-size: 11.5px;
    font-weight: 600;
  }

  .subtitle {
    margin-top: 2px;
    color: var(--gedaempft);
  }

  .mono {
    font-family: var(--font-mono);
    font-size: 12.5px;
  }
</style>
