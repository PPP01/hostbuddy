<script>
  import Button from './parts/Button.svelte';
  import { ACTIONS } from './viewModel.js';

  let { action, size = 'sm', onclick, disabled = false, primary = false, detail = '' } = $props();

  const def = $derived(ACTIONS[action]);
  const title = $derived(detail ? `${def.title} – ${detail}` : def.title);
  const ariaLabel = $derived(detail ? `${def.label} – ${detail}` : def.title);
</script>

<!-- Symbol und Text; der zugängliche Name nennt bei `detail` das Ziel (Titel), der sichtbare Text bleibt kurz. -->
<Button variant={primary ? 'primary' : 'normal'} {size} icon={def.icon} label={def.label} {ariaLabel} {title} {disabled} {onclick} />
