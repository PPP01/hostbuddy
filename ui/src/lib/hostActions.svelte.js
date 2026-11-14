import { aliasKey } from './viewModel.js';

const EMPTY = Object.freeze({ busy: false, error: '', errorCode: '', note: '', failedAction: '' });

// Zustand der Server-Aktionen, je aliasKey(alias) – beide Kopien eines Servers teilen ihn.
export function createHostActions(api, onRefresh) {
  const states = $state({});

  function stateFor(alias) {
    return states[aliasKey(alias)] ?? EMPTY;
  }

  function call(alias, action) {
    switch (action) {
      case 'mount':
        return api.mount(alias);
      case 'unmount':
        return api.unmount(alias, false);
      case 'lazyUnmount':
        return api.unmount(alias, true);
      case 'code':
      case 'files':
      case 'remote':
        return api.open(alias, action);
      default:
        throw new Error(`Unbekannte Aktion: ${action}`);
    }
  }

  async function run(alias, action) {
    const key = aliasKey(alias);
    if (states[key]?.busy) return;
    states[key] = { ...EMPTY, busy: true };
    try {
      const res = await call(alias, action);
      states[key] = { ...EMPTY, busy: true, note: res?.note ?? '' };
    } catch (err) {
      const failedAction = action === 'unmount' || action === 'lazyUnmount' ? action : '';
      states[key] = {
        ...EMPTY,
        error: err.message || 'Unbekannter Fehler',
        errorCode: err.code || '',
        failedAction
      };
      return;
    }
    try {
      await onRefresh();
    } catch {
      // Ein fehlgeschlagenes Neuladen ist kein Fehler der Aktion.
    }
    states[key] = { ...states[key], busy: false };
  }

  // Verwirft Meldung und Hinweis eines Servers; `busy` bleibt unberührt.
  function clear(alias) {
    const key = aliasKey(alias);
    const cur = states[key];
    if (!cur || (cur.error === '' && cur.note === '' && cur.failedAction === '')) return;
    states[key] = { ...EMPTY, busy: cur.busy };
  }

  return { stateFor, run, clear };
}
