<script>
  import { tick, untrack } from 'svelte';
  import Dialog from './parts/Dialog.svelte';
  import Button from './parts/Button.svelte';
  import Switch from './parts/Switch.svelte';
  import FieldError from './parts/FieldError.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import { DEFAULT_SETTINGS, CODE_MODES, RECENT_LIMITS, mountResultText } from './viewModel.js';

  // mountBase: Basisverzeichnis (gespeicherte Form); migration: offener Umzug { from } oder null (#8).
  let { open = false, settings, mountBase = '~/mnt', migration = null, api, onClose, onChanged } = $props();

  let baseValue = $state('~/mnt');
  let moving = $state(false);
  let baseError = $state('');
  let results = $state([]);
  let baseInput = $state();
  const uid = $props.id();
  const baseErrorId = `${uid}-base-error`;
  const errorId = `${uid}-error`;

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
    results = [];
    try {
      const res = await call();
      results = res.results ?? [];
      await onChanged();
    } catch (err) {
      results = [];
      baseError = err.message || 'Basisverzeichnis konnte nicht geändert werden.';
    } finally {
      moving = false;
      // Beim Umziehen war das Feld schreibgeschützt und der Knopf gesperrt; der Fokus kehrt zum Feld zurück.
      await tick();
      if (open) baseInput?.focus();
    }
  }

  // Wunsch-Verzeichnis, solange die Rückfrage offen ist (null = keine Rückfrage).
  let pendingBase = $state(null);

  // Leeres oder unverändertes Feld braucht keine Rückfrage; sonst erst bestätigen lassen.
  function submitBase(e) {
    e.preventDefault();
    if (moving) return;
    const wanted = baseValue.trim();
    if (!wanted) {
      baseError = 'Bitte ein Verzeichnis angeben.';
      results = [];
      return;
    }
    baseError = '';
    if (wanted === mountBase) return;
    pendingBase = wanted;
  }

  function confirmMove() {
    const wanted = pendingBase;
    pendingBase = null;
    runMove(() => api.setMountBase(wanted));
  }

  // Farbschema und Verlauf als Segment-Schalter, »In VS Code öffnen« als Auswahlliste.
  const SECTIONS = [
    {
      key: 'theme',
      label: 'Farbschema',
      kind: 'seg',
      options: [
        { value: 'system', label: 'System' },
        { value: 'light', label: 'Hell' },
        { value: 'dark', label: 'Dunkel' }
      ]
    },
    { key: 'codeOpen', label: 'In VS Code öffnen', hint: 'Was »Code« standardmäßig macht', kind: 'radios', options: CODE_MODES },
    {
      key: 'recentLimit',
      label: 'Verlauf',
      hint: 'Einträge unter »Zuletzt«',
      kind: 'seg',
      options: RECENT_LIMITS.map((n) => ({ value: n, label: String(n) }))
    }
  ];

  let shown = $state({ ...DEFAULT_SETTINGS });
  let busy = $state(false);
  // Speicherfehler als { key, message }: steht im Abschnitt der Einstellung, die nicht gespeichert wurde.
  let error = $state(null);
  const errorFor = (key) => (error?.key === key ? error.message : '');

  // Ein Neuladen der Liste überschreibt die Anzeige erst nach der laufenden Anfrage.
  $effect(() => {
    const incoming = { ...settings };
    if (!busy) shown = incoming;
  });

  // Beim Öffnen keinen alten Fehlertext zeigen.
  $effect(() => {
    if (open) error = null;
  });

  async function change(key, value) {
    if (busy || shown[key] === value) return;
    busy = true;
    error = null;
    shown[key] = value;
    try {
      await api.setSettings({ [key]: value });
      await onChanged();
    } catch (err) {
      error = { key, message: err.message || 'Einstellung konnte nicht gespeichert werden.' };
    } finally {
      busy = false;
    }
  }

  // Tray-Menü: ausblendbare Abschnitte (»Alle Server« bleibt immer sichtbar und wird nicht angeboten).
  const TRAY_SWITCHES = [
    { id: 'mounted', label: 'Eingehängt anzeigen' },
    { id: 'pinned', label: 'Pinned anzeigen' }
  ];

  const trayVisible = (id) => shown.tray?.find((e) => e.kind === 'section' && e.id === id)?.visible !== false;

  // Schreibt die ganze Liste zurück (unbekannte Einträge bleiben erhalten), nur `visible` des Abschnitts ändert sich.
  function toggleTray(id) {
    const visible = !trayVisible(id);
    const list = shown.tray ?? [];
    const next = list.some((e) => e.kind === 'section' && e.id === id)
      ? list.map((e) => (e.kind === 'section' && e.id === id ? { ...e, visible } : e))
      : [...list, { kind: 'section', id, visible }];
    change('tray', next);
  }

  // Segment-Schalter: Pfeiltasten wählen und verschieben den Fokus (Roving-Tabindex).
  function onSegKey(e, g) {
    const dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!dir) return;
    e.preventDefault();
    if (busy) return;
    const i = g.options.findIndex((o) => o.value === shown[g.key]);
    const next = g.options[(i + dir + g.options.length) % g.options.length];
    const buttons = [...e.currentTarget.parentElement.querySelectorAll('[role=radio]')];
    change(g.key, next.value);
    buttons[g.options.indexOf(next)]?.focus();
  }
</script>

<Dialog {open} title="Einstellungen" {onClose} busy={moving} width={620} initialFocus='.seg [role="radio"][aria-checked="true"]'>
  {#each SECTIONS as g (g.key)}
    <div class="sec">
      <div class="lbl">
        {g.label}
        {#if g.hint}<div class="hint">{g.hint}</div>{/if}
      </div>
      <div class="ctl">
        {#if g.kind === 'seg'}
          <div>
            <div
              class="seg"
              class:busy
              role="radiogroup"
              aria-label={g.label}
              aria-busy={busy}
              aria-invalid={errorFor(g.key) ? 'true' : undefined}
              aria-describedby={errorFor(g.key) ? errorId : undefined}
            >
              {#each g.options as o (o.value)}
                <button
                  type="button"
                  role="radio"
                  aria-checked={shown[g.key] === o.value}
                  tabindex={shown[g.key] === o.value ? 0 : -1}
                  class:on={shown[g.key] === o.value}
                  onkeydown={(e) => onSegKey(e, g)}
                  onclick={() => change(g.key, o.value)}>{o.label}</button
                >
              {/each}
            </div>
          </div>
        {:else}
          <div
            class="radios"
            class:busy
            role="radiogroup"
            aria-label={g.label}
            aria-busy={busy}
            aria-invalid={errorFor(g.key) ? 'true' : undefined}
            aria-describedby={errorFor(g.key) ? errorId : undefined}
          >
            {#each g.options as o (o.value)}
              <label>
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
                {o.label}
              </label>
            {/each}
          </div>
        {/if}
        <FieldError id={errorId} message={errorFor(g.key)} />
      </div>
    </div>
  {/each}

  <div class="sec">
    <div class="lbl">Tray-Menü</div>
    <div
      class="tray"
      class:busy
      role="group"
      aria-label="Tray-Menü"
      aria-busy={busy}
      aria-describedby={errorFor('tray') ? errorId : undefined}
    >
      {#each TRAY_SWITCHES as t (t.id)}
        <Switch checked={trayVisible(t.id)} label={t.label} disabled={busy} onToggle={() => toggleTray(t.id)} />
      {/each}
      <FieldError id={errorId} message={errorFor('tray')} />
      <p class="note">»Alle Server« ist immer da. Gilt beim nächsten Öffnen des Menüs.</p>
    </div>
  </div>

  <div class="sec">
    <div class="lbl">
      Basisverzeichnis
      <div class="hint">Hier entstehen die Mountpunkte</div>
    </div>
    <div class="base" aria-busy={moving}>
      <form class="field" onsubmit={submitBase}>
        <input
          type="text"
          bind:value={baseValue}
          bind:this={baseInput}
          aria-label="Basisverzeichnis für Mounts"
          spellcheck="false"
          autocomplete="off"
          readonly={moving}
          aria-busy={moving}
          aria-invalid={baseError ? 'true' : undefined}
          aria-describedby={baseError ? baseErrorId : undefined}
          oninput={() => (baseError = '')}
        />
        <Button type="submit" label="Umziehen …" disabled={moving} />
      </form>
      <FieldError id={baseErrorId} message={baseError} />
      <p class="note">Eingehängtes wird beim Umziehen aus- und am neuen Ort wieder eingehängt. Du bestätigst vorher.</p>
      <!-- Dauerhaft im DOM, damit Screenreader »Ziehe um …« und das Ergebnis zuverlässig ansagen. -->
      <div class="live" aria-live="polite">
        {#if moving}
          <p class="status">Ziehe um …</p>
        {/if}
        {#if results.length > 0}
          <ul class="results">
            {#each results as r (r.key + (r.from ?? ''))}
              <li class:problem={r.status !== 'moved'}>{r.label}: {mountResultText(r)}</li>
            {/each}
          </ul>
        {/if}
      </div>
      {#if migration?.from?.length}
        <p class="pending">Noch nicht umgezogen: Mounts in {migration.from.join(', ')}</p>
        <div>
          <Button icon="reload" label="Erneut versuchen" disabled={moving} onclick={() => runMove(() => api.retryMountBase())} />
        </div>
      {/if}
    </div>
  </div>

  {#snippet footer()}
    <span class="foot-note">Änderungen gelten sofort.</span>
    <Button variant="primary" label="Fertig" onclick={onClose} />
  {/snippet}
</Dialog>

<ConfirmDialog
  open={pendingBase !== null}
  title="Basisverzeichnis umziehen?"
  text="Neues Basisverzeichnis: {pendingBase}. Eingehängtes wird aus dem alten Verzeichnis ausgehängt und am neuen Ort wieder eingehängt; was gerade belegt ist, bleibt vorerst dort und lässt sich später erneut versuchen."
  confirmLabel="Umziehen"
  onConfirm={confirmMove}
  onCancel={() => (pendingBase = null)}
/>

<style>
  .sec {
    display: grid;
    grid-template-columns: 180px minmax(0, 1fr);
    gap: 18px;
    padding: 16px 0;
    border-top: 1px solid var(--linie);
  }

  /* Mit dem Innenabstand des Dialogs (16 px) ergibt das oben 24 px wie Einstellungen (.body 8 px + .sec 16 px). */
  .sec:first-child {
    border-top: 0;
    padding-top: 8px;
  }

  .lbl {
    font-weight: 600;
    font-size: 13.5px;
  }

  .hint {
    margin-top: 2px;
    font-size: 12.5px;
    font-weight: 400;
    color: var(--gedaempft);
  }

  .seg {
    display: inline-flex;
    padding: 3px;
    gap: 2px;
    border-radius: 8px;
    background: var(--chip);
  }

  .seg button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 14px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--gedaempft);
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
  }

  .seg button.on {
    background: var(--flaeche-2);
    color: var(--text);
    box-shadow: 0 1px 2px var(--shadow);
  }

  .seg button:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 1px;
  }

  .seg.busy button,
  .radios.busy label {
    opacity: 0.6;
    cursor: progress;
  }

  .radios {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .radios label {
    display: flex;
    gap: 10px;
    align-items: center;
    font-size: 13.5px;
    cursor: pointer;
  }

  .radios input {
    accent-color: var(--akzent);
    margin: 0;
  }

  .tray {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
  }

  .tray.busy {
    opacity: 0.6;
  }

  .base {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }

  .field {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .field input {
    flex: 1;
    min-width: 0;
    height: 34px;
    padding: 0 10px;
    border: 1px solid var(--linie);
    border-radius: 8px;
    background: var(--grund);
    color: var(--text);
    font-family: var(--font-mono);
    font-size: 13px;
  }

  .field input[aria-invalid='true'] {
    border-color: var(--fehler);
  }

  .field input:focus-visible {
    outline: 2px solid var(--akzent);
    outline-offset: 1px;
  }

  .note,
  .status,
  .pending,
  .foot-note {
    margin: 0;
    font-size: 12.5px;
    color: var(--gedaempft);
  }

  .foot-note {
    flex: 1;
  }

  .live {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .results {
    margin: 0;
    padding-left: 1.1rem;
    font-size: 0.85rem;
  }

  .results .problem {
    color: var(--fehler);
  }

  .ctl {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
</style>
