<script>
  import { NEW_GROUP } from './hostForm.js';

  let {
    groups = [],
    choice = $bindable(''),
    newName = $bindable(''),
    disabled = false,
    includeNone = true,
    // Fehler zur Gruppe: markiert das sichtbare Bedienelement (Auswahl bzw. Name der neuen Gruppe); onedit beim Ändern.
    invalid = false,
    describedBy = undefined,
    onedit = undefined
  } = $props();

  const isNew = $derived(choice === NEW_GROUP);
</script>

<label>
  <span>Gruppe</span>
  <select
    bind:value={choice}
    {disabled}
    aria-invalid={invalid && !isNew ? 'true' : undefined}
    aria-describedby={isNew ? undefined : describedBy}
    onchange={() => onedit?.()}
  >
    {#if includeNone}
      <option value="">Ohne Gruppe</option>
    {/if}
    {#each groups as g}
      <option value={g}>{g}</option>
    {/each}
    <option value={NEW_GROUP}>Neue Gruppe …</option>
  </select>
</label>

{#if isNew}
  <label>
    <span>Name der neuen Gruppe *</span>
    <input
      type="text"
      bind:value={newName}
      required
      maxlength="40"
      {disabled}
      placeholder="Name der Gruppe"
      aria-invalid={invalid ? 'true' : undefined}
      aria-describedby={describedBy}
      oninput={() => onedit?.()}
    />
  </label>
{/if}

<style>
  label {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    font-size: 0.85rem;
    color: var(--gedaempft);
  }

  input,
  select {
    padding: 0.4rem 0.5rem;
    border: 1px solid var(--linie);
    border-radius: 4px;
    font-size: 0.9rem;
    background: var(--flaeche);
    color: var(--text);
  }

  [aria-invalid='true'] {
    border-color: var(--fehler);
  }
</style>
