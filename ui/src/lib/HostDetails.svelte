<script>
  // Übergangslösung bis Paket 2/3: Gruppe und Standardpfad.
  let { host, groupName, groups, disabled = false, api, onRefresh } = $props();

  let defaultPathInput = $state('');
  let busy = $state(false);
  let errorMsg = $state('');

  $effect(() => {
    defaultPathInput = host.defaultPath ?? '';
  });

  async function save(fn) {
    busy = true;
    errorMsg = '';
    try {
      await fn();
      await onRefresh();
    } catch (err) {
      errorMsg = err.message || 'Unbekannter Fehler';
    } finally {
      busy = false;
    }
  }

  function handleGroupChange(e) {
    const nextGroup = e.currentTarget.value;
    save(() => api.setHostGroup(host.alias, nextGroup));
  }

  function handlePathBlur() {
    if (defaultPathInput === (host.defaultPath ?? '')) return;
    save(() => api.setDefaultPath(host.alias, defaultPathInput));
  }

  function handlePathKeydown(e) {
    if (e.key === 'Enter') e.currentTarget.blur();
  }
</script>

<div class="details">
  <div class="fields">
    <label class="field">
      <span>Standardpfad</span>
      <input
        type="text"
        bind:value={defaultPathInput}
        placeholder="/pfad"
        disabled={disabled || busy}
        onblur={handlePathBlur}
        onkeydown={handlePathKeydown}
      />
    </label>
    <label class="field">
      <span>Gruppe</span>
      <select value={groupName} disabled={disabled || busy} onchange={handleGroupChange}>
        <option value="">Ohne Gruppe</option>
        {#each groups as g}
          <option value={g}>{g}</option>
        {/each}
      </select>
    </label>
  </div>
  {#if errorMsg}
    <div class="error-box" role="alert">{errorMsg}</div>
  {/if}
</div>

<style>
  .details {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    padding: 0.5rem 0.75rem 0.65rem 1.6rem;
    border-top: 1px dashed var(--line);
  }

  .fields {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
  }

  .field {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    font-size: 0.85rem;
    color: var(--muted);
  }

  .field input,
  .field select {
    padding: 0.25rem 0.45rem;
    border: 1px solid var(--btn-line);
    border-radius: 4px;
    background: var(--card);
    color: var(--fg);
    font-size: 0.85rem;
  }

  .error-box {
    font-size: 0.85rem;
    color: var(--err-fg);
    background: var(--err-bg);
    padding: 0.4rem 0.6rem;
    border-radius: 4px;
  }
</style>
