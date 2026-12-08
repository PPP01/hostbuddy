<script>
  import PopupMenu from '../PopupMenu.svelte';
  import { MARK_LEVELS, markAction, markState } from '../viewModel.js';

  // Merken-Knopf für Ordner und Freigaben: ein Knopf statt Stern und Pin. Beschriftung und Symbol zeigen die
  // Stufe (Merken · Favorit · Pinned), Akzentfläche, sobald gemerkt; Klick öffnet die Auswahl der Stufen.
  // size: 'md' (Kopf der Detailansicht) oder 'sm' (Zeilen).
  let { target, actions, disabled = false, size = 'md' } = $props();

  const state = $derived(markState(target));
  // Im Modus »toggle« gibt es nur die Stufen 0 und 1.
  const levels = $derived(state.mode === 'toggle' ? MARK_LEVELS.filter((l) => l.level <= 1) : MARK_LEVELS);
  const current = $derived(MARK_LEVELS.find((l) => l.level === state.level));
  const items = $derived(
    levels.map((l) => ({
      radio: true,
      ...(l.icon ? { icon: l.icon } : {}),
      label: l.label,
      hint: l.hint,
      checked: l.level === state.level,
      onSelect: () => actions.runAt(target, ...markAction(target, l.level))
    }))
  );
</script>

{#if state.mode}
  <PopupMenu
    {items}
    {disabled}
    {size}
    named
    on={state.level > 0}
    icon={state.level === 0 ? 'favorite' : current.icon}
    filled={state.level > 0}
    label={state.level === 0 ? 'Merken' : current.label}
    title={`Merken: ${target.label}`}
  />
{/if}
