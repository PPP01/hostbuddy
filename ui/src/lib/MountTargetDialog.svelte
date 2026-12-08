<script>
  import { untrack } from 'svelte';
  import { KIND } from './mountTarget.js';
  import { onAccessBlock } from './viewModel.js';
  import FstabHint from './parts/FstabHint.svelte';
  import Dialog from './parts/Dialog.svelte';
  import Button from './parts/Button.svelte';

  // Eigenes Mount-Ziel (#9) setzen oder auf den Standard zurückstellen.
  // request: { entry, label, current: { target, shared, onAccess, fstabUnit } | null, kind, mounted, hasPassword }
  // oder null (geschlossen). onAccessAvailable: der Automount-Helfer (#15) ist installiert.
  // request.no: Nummer der Öffnung (#16). onDone(saved, no): Dialog dieser Öffnung schließen; nach Erfolg lädt der
  // Aufrufer neu. Ein spätes »fertig« einer früheren Öffnung darf einen neu geöffneten Dialog nicht schließen.
  let { request = null, api, onAccessAvailable = false, onDone } = $props();

  let value = $state('');
  let shared = $state(false);
  let error = $state('');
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
      value = request.current?.target ?? '';
      shared = request.current?.shared ?? false;
      onAccess = request.current?.onAccess != null;
      idleMinutes = String(request.current?.onAccess?.idleMinutes ?? 10);
      followSymlinks = request.current?.onAccess?.followSymlinks === true;
      error = '';
      fstabUnit = null;
      busy = false;
    });
  });

  async function save(target, withShared, withAccess = null) {
    const no = request.no;
    // Der Dialog zeigt noch dieselbe Öffnung? Sonst gehören Fehler und Zustand nicht mehr hierher.
    const same = () => request?.no === no;
    busy = true;
    error = '';
    fstabUnit = null;
    try {
      await api.setTarget(request.entry, target, withShared, withAccess);
      onDone(true, no);
    } catch (err) {
      if (same() && err.code === 'FSTAB' && err.unit) fstabUnit = err.unit;
      else if (same()) error = err.message || 'Ziel konnte nicht gespeichert werden.';
    } finally {
      if (same()) busy = false;
    }
  }

  function onSubmit(e) {
    e.preventDefault();
    const access = isSsh && onAccess ? { idleMinutes: Number(idleMinutes), followSymlinks } : null;
    save(value.trim() === '' ? null : value.trim(), isSsh && effectiveShared, access);
  }
</script>

<Dialog open={request !== null} title={request ? `Ziel für ${request.label}` : ''} onClose={() => onDone(false, request?.no)} {busy} onsubmit={onSubmit} width={480}>
  {#if request}
    <label class="field">
      <span>Pfad im Home-Verzeichnis (leer = Standard)</span>
      <input type="text" bind:value placeholder="~/projekte/…" spellcheck="false" autocomplete="off" />
    </label>
    {#if isSsh}
      <label class="check">
        <input
          type="checkbox"
          checked={onAccess}
          disabled={accessDisabled}
          aria-describedby={accessDisabled ? accessReasonId : accessHintId}
          onchange={(e) => {
            onAccess = e.currentTarget.checked;
            if (!onAccess) followSymlinks = false;
          }}
        />
        <span>Bei Zugriff einhängen</span>
      </label>
      {#if accessDisabled}
        <p class="hint" id={accessReasonId}>{accessBlock}</p>
      {:else}
        <p class="hint" id={accessHintId}>
          Bei Zugriff hängt root ein. Damit du die Dateien siehst, sind sie für alle Benutzer dieses Rechners lesbar (allow_other).
          Schaltet »Beim Login einhängen« aus.
        </p>
      {/if}
      <label class="field">
        <span>Aushängen nach (Minuten ohne Zugriff)</span>
        <input type="number" min="1" max="1440" step="1" bind:value={idleMinutes} disabled={!onAccess} />
      </label>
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
      <label class="check">
        <input type="checkbox" checked={effectiveShared} disabled={onAccess} onchange={(e) => (shared = e.currentTarget.checked)} aria-describedby={hintId} />
        <span>Auch für andere Benutzer und Container freigeben</span>
      </label>
      <p class="hint" id={hintId}>
        Nötig, wenn Container oder Dienste unter einem anderen Benutzer zugreifen (z. B. Podman mit <code>--user</code>
        oder <code>--userns=keep-id</code>). Jeder Prozess auf diesem Rechner erhält dann die Rechte des SSH-Benutzers.
      </p>
    {/if}
    {#if fstabUnit}
      <div class="error" role="alert"><FstabHint unit={fstabUnit} /></div>
    {:else if error}
      <p class="error" role="alert">{error}</p>
    {/if}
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
