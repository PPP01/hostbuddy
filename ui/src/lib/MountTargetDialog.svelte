<script>
  import { untrack } from 'svelte';
  import { KIND } from './mountTarget.js';
  import { fieldError, homeRelative, onAccessBlock, targetDialogCheck } from './viewModel.js';
  import FstabHint from './parts/FstabHint.svelte';
  import FieldError from './parts/FieldError.svelte';
  import Dialog from './parts/Dialog.svelte';
  import Button from './parts/Button.svelte';
  import Icon from './parts/Icon.svelte';
  import InfoButton from './parts/InfoButton.svelte';
  import LocalFolderPicker from './LocalFolderPicker.svelte';
  import { completeName, completionQuery, joinRel } from './pathComplete.js';

  // Eigenes Mount-Ziel (#9) setzen oder auf den Standard zurückstellen.
  // request: { entry, label, current: { target, shared, onAccess, fstabUnit } | null, kind, mounted, hasPassword }
  // oder null (geschlossen). onAccessAvailable: der Automount-Helfer (#15) ist installiert. home: Home-Verzeichnis;
  // das Feld nimmt jede Eingabe als Pfad darunter und zeigt sie ohne das vorangestellte »~/«.
  // request.no: Nummer der Öffnung (#16). onDone(saved, no): Dialog dieser Öffnung schließen; nach Erfolg lädt der
  // Aufrufer neu. Ein spätes »fertig« einer früheren Öffnung darf einen neu geöffneten Dialog nicht schließen.
  let { request = null, api, onAccessAvailable = false, home = null, onDone } = $props();

  let value = $state('');
  let shared = $state(false);
  // Fehler als { field, message }: unter dem Feld (target, onAccess, idleMinutes) oder ohne Feld unten; sonst null.
  let error = $state(null);
  // Name der fstab-Unit, wenn der Server mit FSTAB ablehnt (#15); dann zeigt der Dialog die Umstiegsbefehle.
  let fstabUnit = $state(null);
  let busy = $state(false);
  // Einhängen bei Zugriff (#15): Haken, Leerlauf in Minuten (Zahlenfeld, der Server prüft 1–1440), Symlinks folgen.
  let onAccess = $state(false);
  let idleMinutes = $state('10');
  let followSymlinks = $state(false);
  const uid = $props.id();
  const hintId = `${uid}-hint`;
  const accessHintId = `${uid}-access`;
  const accessReasonId = `${uid}-access-reason`;
  const followWarnId = `${uid}-follow`;
  const errorId = `${uid}-error`;
  const pathId = `${uid}-path`;
  const pathHintId = `${uid}-path-hint`;
  const pickerId = `${uid}-picker`;
  // Hinweistexte erst auf ⓘ (wie bei OPNsense); Sperrgrund und Warnung stehen immer da.
  let showPathHint = $state(false);
  let showAccessHint = $state(false);
  let showSharedHint = $state(false);
  // Ordnerauswahl aufgeklappt; Vorschläge nach Tab mit mehreren Treffern: { parent, names } oder null.
  let pickerOpen = $state(false);
  let suggestions = $state(null);
  let pathInput = $state();

  // Ordnerlisten je Elternordner, für eine Öffnung zwischengespeichert. `resolved` hält die fertigen, damit Tab
  // sofort entscheiden kann, ob es ergänzt oder (ohne Treffer) zum nächsten Feld springt.
  let pending = new Map();
  let resolved = new Map();
  function loadDirs(rel) {
    let promise = pending.get(rel);
    if (!promise) {
      promise = api.localDirs(rel).then(
        (result) => {
          resolved.set(rel, result);
          return result;
        },
        (err) => {
          pending.delete(rel);
          throw err;
        }
      );
      pending.set(rel, promise);
    }
    return promise;
  }

  // Ordner der aktuellen Eingabe vorab laden.
  function prefetch() {
    loadDirs(completionQuery(value, home).parent).catch(() => {});
  }

  // Ergänzt den angefangenen Namen: ein Treffer ganz (mit »/«), mehrere bis zum gemeinsamen Anfang mit Vorschlägen.
  // false: nichts zu ergänzen.
  function applyCompletion(parent, partial, result) {
    const { candidates, common } = completeName(partial, result.dirs.map((d) => d.name));
    if (candidates.length === 0) return false;
    if (candidates.length === 1) {
      value = `${joinRel(parent, candidates[0])}/`;
      suggestions = null;
    } else {
      value = joinRel(parent, common);
      suggestions = { parent, names: candidates };
    }
    clearError('target');
    prefetch();
    return true;
  }

  // Tab gehört im Feld ganz der Ergänzung wie in der Konsole und wechselt nie das Feld; Umschalt+Tab verlässt es wie
  // gewohnt. Steht der Cursor nicht am Ende (oder ist Text markiert), setzt Tab ihn erst ans Ende, das nächste ergänzt.
  async function onPathKeydown(e) {
    if (e.key !== 'Tab' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const input = e.currentTarget;
    const end = input.value.length;
    if (input.selectionStart !== end || input.selectionEnd !== end) {
      input.setSelectionRange(end, end);
      return;
    }
    const { parent, partial } = completionQuery(value, home);
    try {
      applyCompletion(parent, partial, resolved.get(parent) ?? (await loadDirs(parent)));
    } catch {
      // Nicht lesbar: nichts zu ergänzen.
    }
  }

  // Ordner aus Vorschlägen oder Auswahl übernehmen und im Feld weitertippen lassen.
  function pick(rel, { close = false } = {}) {
    value = rel;
    suggestions = null;
    if (close) pickerOpen = false;
    clearError('target');
    prefetch();
    pathInput?.focus();
  }
  // Gehört der Fehler (bzw. der fstab-Hinweis, er betrifft das Ziel) zu diesem Feld?
  const errorAt = (field) => (field === 'target' && fstabUnit !== null) || error?.field === field;
  // aria-describedby eines Felds: eigener Hinweis und, bei Fehler dort, die Meldung.
  const describedBy = (field, own) => [own, errorAt(field) ? errorId : null].filter(Boolean).join(' ') || undefined;
  // Eine Änderung am Feld nimmt dessen Fehler weg; die Meldung gehört zur alten Eingabe.
  function clearError(field) {
    if (field === 'target') fstabUnit = null;
    if (error?.field === field) error = null;
  }

  const isSsh = $derived(request?.kind === KIND.SSH || request?.kind === KIND.SSH_FOLDER);

  // Ein schon eingeschalteter Haken bleibt bedienbar, damit man ihn ausschalten kann.
  const accessBlock = $derived(onAccessBlock({ available: onAccessAvailable, hasPassword: request?.hasPassword === true }));
  const accessDisabled = $derived(accessBlock !== null && !onAccess);
  // »Bei Zugriff einhängen« gibt immer für andere frei (allow_other).
  const effectiveShared = $derived(shared || onAccess);

  // Beim Öffnen vorbelegen.
  $effect(() => {
    if (!request) return;
    untrack(() => {
      value = homeRelative(request.current?.target, home);
      shared = request.current?.shared ?? false;
      onAccess = request.current?.onAccess != null;
      idleMinutes = String(request.current?.onAccess?.idleMinutes ?? 10);
      followSymlinks = request.current?.onAccess?.followSymlinks === true;
      error = null;
      fstabUnit = null;
      busy = false;
      pending = new Map();
      resolved = new Map();
      suggestions = null;
      pickerOpen = false;
      showPathHint = showAccessHint = showSharedHint = false;
    });
  });

  async function save(target, withShared, withAccess = null) {
    const no = request.no;
    // Der Dialog zeigt noch dieselbe Öffnung? Sonst gehören Fehler und Zustand nicht mehr hierher.
    const same = () => request?.no === no;
    busy = true;
    error = null;
    fstabUnit = null;
    try {
      await api.setTarget(request.entry, target, withShared, withAccess);
      onDone(true, no);
    } catch (err) {
      if (same() && err.code === 'FSTAB' && err.unit) fstabUnit = err.unit;
      else if (same()) error = fieldError(err);
    } finally {
      if (same()) busy = false;
    }
  }

  function onSubmit(e) {
    e.preventDefault();
    // Gespeichert wird, was das Feld nach der Korrektur zeigt.
    value = homeRelative(value, home);
    const check = targetDialogCheck({ target: value, onAccess: isSsh && onAccess, idleMinutes });
    if (check) {
      error = check;
      fstabUnit = null;
      return;
    }
    const access = isSsh && onAccess ? { idleMinutes: Number(idleMinutes), followSymlinks } : null;
    save(value === '' ? null : `~/${value}`, isSsh && effectiveShared, access);
  }
</script>

<!-- Fehler unter dem Feld, zu dem er gehört; field null: allgemeiner Fehler unten im Dialog. -->
{#snippet errorFor(field)}
  {#if field === 'target' && fstabUnit}
    <div class="error" id={errorId} role="alert"><FstabHint unit={fstabUnit} /></div>
  {:else if error && error.field === field}
    <FieldError id={errorId} message={error.message} />
  {/if}
{/snippet}

<Dialog open={request !== null} title={request ? `Ziel für ${request.label}` : ''} onClose={() => onDone(false, request?.no)} {busy} onsubmit={onSubmit} width={480} novalidate>
  {#if request}
    <div class="field">
      <div class="label-row">
        <label for={pathId}>Pfad im Home-Verzeichnis (leer = Standard)</label>
        <InfoButton bind:open={showPathHint} label="Pfad im Home-Verzeichnis" controls={pathHintId} />
      </div>
      <!-- Festes »~/« davor; beim Verlassen korrigiert das Feld z. B. »/tmp/x« oder »~/x« zu »tmp/x« bzw. »x«. -->
      <span class="path" class:invalid={errorAt('target')}>
        <span class="prefix" aria-hidden="true">~/</span>
        <input
          id={pathId}
          type="text"
          bind:value
          bind:this={pathInput}
          placeholder="projekte/…"
          spellcheck="false"
          autocomplete="off"
          aria-invalid={errorAt('target') ? 'true' : undefined}
          aria-describedby={describedBy('target', showPathHint ? pathHintId : null)}
          onfocus={prefetch}
          onkeydown={onPathKeydown}
          oninput={() => {
            clearError('target');
            suggestions = null;
            prefetch();
          }}
          onchange={() => (value = homeRelative(value, home))}
        />
        <button
          type="button"
          class="browse"
          aria-label="Ordner auswählen"
          title={pickerOpen ? 'Ordnerauswahl schließen' : 'Ordner auswählen'}
          aria-expanded={pickerOpen}
          aria-controls={pickerId}
          onclick={() => (pickerOpen = !pickerOpen)}
        >
          <Icon name="folder" size={16} />
        </button>
      </span>
    </div>
    {@render errorFor('target')}
    {#if showPathHint}
      <p class="hint" id={pathHintId}>
        Tab ergänzt Ordnernamen wie in der Konsole, Umschalt+Tab verlässt das Feld. Das Ordnersymbol zeigt die Ordner im
        Home-Verzeichnis. Fehlende Ordner legt HostBuddy beim Einhängen an.
      </p>
    {/if}
    {#if suggestions}
      <ul class="suggest" aria-label="Passende Ordner">
        {#each suggestions.names as name (name)}
          <li><button type="button" onclick={() => pick(`${joinRel(suggestions.parent, name)}/`)}>{name}/</button></li>
        {/each}
      </ul>
    {/if}
    {#if pickerOpen}
      <LocalFolderPicker id={pickerId} load={loadDirs} current={homeRelative(value, home)} onPick={(rel) => pick(rel, { close: true })} />
    {/if}
    {#if isSsh}
      <div class="check-row">
        <label class="check">
          <input
            type="checkbox"
            checked={onAccess}
            disabled={accessDisabled}
            aria-invalid={errorAt('onAccess') ? 'true' : undefined}
            aria-describedby={describedBy('onAccess', accessDisabled ? accessReasonId : showAccessHint ? accessHintId : null)}
            onchange={(e) => {
              onAccess = e.currentTarget.checked;
              if (!onAccess) followSymlinks = false;
              clearError('onAccess');
            }}
          />
          <span>Bei Zugriff einhängen</span>
        </label>
        {#if !accessDisabled}
          <InfoButton bind:open={showAccessHint} label="Bei Zugriff einhängen" controls={accessHintId} />
        {/if}
      </div>
      {#if accessDisabled}
        <p class="hint" id={accessReasonId}>{accessBlock}</p>
      {:else if showAccessHint}
        <p class="hint" id={accessHintId}>
          Bei Zugriff hängt root ein. Damit du die Dateien siehst, ist die Freigabe (allow_other) dabei immer an; andere Benutzer dieses Rechners lässt der Einhängeordner trotzdem nicht hinein.
          Schaltet »Beim Login einhängen« aus.
        </p>
      {/if}
      {@render errorFor('onAccess')}
      <label class="field">
        <span>Aushängen nach (Minuten ohne Zugriff)</span>
        <input
          type="number"
          min="1"
          max="1440"
          step="1"
          bind:value={idleMinutes}
          disabled={!onAccess}
          aria-invalid={errorAt('idleMinutes') ? 'true' : undefined}
          aria-describedby={describedBy('idleMinutes')}
          oninput={() => clearError('idleMinutes')}
        />
      </label>
      {@render errorFor('idleMinutes')}
      <label class="check">
        <input
          type="checkbox"
          bind:checked={followSymlinks}
          disabled={!onAccess}
          aria-describedby={followSymlinks ? followWarnId : undefined}
        />
        <span>Symlinks auf dem Server folgen</span>
      </label>
      <!-- Dauerhaft im DOM, damit Screenreader die Warnung beim Einschalten vorlesen. -->
      <div aria-live="polite">
        {#if followSymlinks}
          <p class="note-warn" id={followWarnId}>
            Achtung: Verlinkte Ordner erscheinen hier als echte Ordner. Wer darin löscht, löscht am Linkziel auf dem Server.
            Link-Schleifen können Suchen endlos laufen lassen.
          </p>
        {/if}
      </div>
      <div class="check-row">
        <label class="check">
          <input
            type="checkbox"
            checked={effectiveShared}
            disabled={onAccess}
            onchange={(e) => (shared = e.currentTarget.checked)}
            aria-describedby={showSharedHint ? hintId : undefined}
          />
          <span>Auch für andere Benutzer und Container freigeben</span>
        </label>
        <InfoButton bind:open={showSharedHint} label="Auch für andere Benutzer und Container freigeben" controls={hintId} />
      </div>
      {#if showSharedHint}
        <p class="hint" id={hintId}>
          Nötig, wenn Container oder Dienste unter einem anderen Benutzer zugreifen (z. B. Podman mit <code>--user</code>
          oder <code>--userns=keep-id</code>). Jeder Prozess auf diesem Rechner erhält dann die Rechte des SSH-Benutzers.
        </p>
      {/if}
    {/if}
    {@render errorFor(null)}
  {/if}


  {#snippet footer()}
    <Button label="Standard verwenden" disabled={busy || !request?.current} onclick={() => save(null, false)} />
    <span class="spacer"></span>
    <Button label="Abbrechen" onclick={() => onDone(false, request?.no)} />
    <Button type="submit" variant="primary" label="Speichern" disabled={busy} />
  {/snippet}
</Dialog>

<style>
  .field {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
    font-size: 0.9rem;
  }

  input[type='text'],
  input[type='number'] {
    padding: 0.45rem 0.6rem;
    border: 1px solid var(--linie);
    border-radius: 4px;
    background: var(--grund);
    color: var(--text);
    font-family: monospace;
  }

  input[aria-invalid='true'] {
    border-color: var(--fehler);
  }

  /* Präfix und Feld wirken wie ein Eingabefeld: Rahmen und Fokus am Rahmen außen. */
  .path {
    display: flex;
    align-items: stretch;
    border: 1px solid var(--linie);
    border-radius: 4px;
    background: var(--grund);
    font-family: monospace;
  }

  .path:focus-within {
    outline: 2px solid var(--akzent);
    outline-offset: 1px;
  }

  .path.invalid {
    border-color: var(--fehler);
  }

  .prefix {
    display: flex;
    align-items: center;
    padding-left: 0.6rem;
    color: var(--gedaempft);
  }

  .path input[type='text'] {
    flex: 1;
    min-width: 0;
    padding-left: 0.1rem;
    border: 0;
    outline: none;
  }

  .browse {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    padding: 0;
    border: 0;
    border-left: 1px solid var(--linie);
    border-radius: 0 4px 4px 0;
    background: transparent;
    color: var(--gedaempft);
    cursor: pointer;
  }

  .browse:hover,
  .browse[aria-expanded='true'] {
    color: var(--akzenttext);
    background: var(--flaeche-2);
  }

  .label-row,
  .check-row {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .suggest {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .suggest button {
    padding: 2px 8px;
    border: 1px solid var(--linie);
    border-radius: 4px;
    background: var(--flaeche-2);
    color: var(--text);
    font-family: monospace;
    font-size: 0.8rem;
    cursor: pointer;
  }

  .suggest button:hover {
    border-color: var(--akzent);
  }

  .check {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }

  .hint {
    margin: 0;
    font-size: 0.8rem;
    color: var(--gedaempft);
  }

  .error {
    margin: 0;
    font-size: 0.85rem;
    color: var(--fehler);
    background: var(--fehlerflaeche);
    padding: 0.45rem 0.6rem;
    border-radius: 4px;
  }

  .spacer {
    flex: 1;
  }
</style>
