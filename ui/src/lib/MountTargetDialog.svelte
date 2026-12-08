<script>
  import { untrack } from 'svelte';
  import { KIND } from './mountTarget.js';
  import Dialog from './parts/Dialog.svelte';
  import Button from './parts/Button.svelte';

  // Eigenes Mount-Ziel (#9) setzen oder auf den Standard zurückstellen.
  // request: { entry, label, current: { target, shared } | null, kind, mounted } oder null (geschlossen).
  // request.no: Nummer der Öffnung (#16). onDone(saved, no): Dialog dieser Öffnung schließen; nach Erfolg lädt der
  // Aufrufer neu. Ein spätes »fertig« einer früheren Öffnung darf einen neu geöffneten Dialog nicht schließen.
  let { request = null, api, onDone } = $props();

  let value = $state('');
  let shared = $state(false);
  let error = $state('');
  let busy = $state(false);
  const hintId = $props.id();

  const isSsh = $derived(request?.kind === KIND.SSH || request?.kind === KIND.SSH_FOLDER);

  // Beim Öffnen vorbelegen.
  $effect(() => {
    if (!request) return;
    untrack(() => {
      value = request.current?.target ?? '';
      shared = request.current?.shared ?? false;
      error = '';
      busy = false;
    });
  });

  async function save(target, withShared) {
    const no = request.no;
    // Der Dialog zeigt noch dieselbe Öffnung? Sonst gehören Fehler und Zustand nicht mehr hierher.
    const same = () => request?.no === no;
    busy = true;
    error = '';
    try {
      await api.setTarget(request.entry, target, withShared);
      onDone(true, no);
    } catch (err) {
      if (same()) error = err.message || 'Ziel konnte nicht gespeichert werden.';
    } finally {
      if (same()) busy = false;
    }
  }

  function onSubmit(e) {
    e.preventDefault();
    save(value.trim() === '' ? null : value.trim(), isSsh && shared);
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
        <input type="checkbox" bind:checked={shared} aria-describedby={hintId} />
        <span>Auch für andere Benutzer und Container freigeben</span>
      </label>
      <p class="hint" id={hintId}>
        Nötig, wenn Container oder Dienste unter einem anderen Benutzer zugreifen (z. B. Podman mit <code>--user</code>
        oder <code>--userns=keep-id</code>). Jeder Prozess auf diesem Rechner erhält dann die Rechte des SSH-Benutzers.
      </p>
    {/if}
    {#if error}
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

  input[type='text'] {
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
