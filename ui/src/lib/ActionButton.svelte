<script>
  import Button from './parts/Button.svelte';
  import { ACTIONS } from './viewModel.js';

  let { action, onclick, disabled = false, primary = false, detail = '' } = $props();

  const def = $derived(ACTIONS[action]);
  const title = $derived(detail ? `${def.title} – ${detail}` : def.title);
  const ariaLabel = $derived(detail ? `${def.label} – ${detail}` : def.label);
</script>

<!-- Symbol und Text; der zugängliche Name nennt bei `detail` das Ziel (Titel), der sichtbare Text bleibt kurz. -->
<Button variant={primary ? 'primary' : 'normal'} size="sm" icon={def.icon} label={def.label} {ariaLabel} {title} {disabled} {onclick} />
