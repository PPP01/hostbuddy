import { aliasKey, needsLogin, parseSmbAlias } from './viewModel.js';

const EMPTY = Object.freeze({ busy: false, error: '', errorCode: '', note: '', failedAction: '' });

// Zustand der Server-Aktionen, je aliasKey(alias) – beide Kopien eines Servers teilen ihn.
export function createHostActions(api, onRefresh, { askCodeMode, onCodeOpenStarted, onCodeOpenFailed, onLogin } = {}) {
  const states = $state({});

  function stateFor(alias) {
    return states[aliasKey(alias)] ?? EMPTY;
  }

  // SMB-Freigaben (Alias »host/share«) laufen über die SMB-Routen.
  function callSmb(smb, action, opts) {
    const { host, share } = smb;
    switch (action) {
      case 'mount':
        return api.smbMount(host, share);
      case 'unmount':
        return api.smbUnmount(host, share);
      case 'lazyUnmount':
        return api.smbUnmount(host, share, { lazy: true });
      case 'favorite':
        return api.smbFavorite(host, share, opts.favorite);
      case 'code':
        return api.smbOpen(host, share, { kind: 'code', mode: opts.mode });
      case 'files':
        return api.smbOpen(host, share, { kind: 'files' });
      default:
        throw new Error(`Unbekannte Aktion: ${action}`);
    }
  }

  function call(alias, action, opts) {
    const smb = parseSmbAlias(alias);
    if (smb) return callSmb(smb, action, opts);
    switch (action) {
      case 'mount':
        return api.mount(alias);
      case 'unmount':
        return api.unmount(alias, false);
      case 'lazyUnmount':
        return api.unmount(alias, true);
      case 'favorite':
        return api.setFavorite(alias, opts.path, opts.favorite);
      case 'code':
      case 'files':
      case 'remote':
      case 'terminal':
        return api.open(alias, action, { path: opts.path, mode: opts.mode });
      default:
        throw new Error(`Unbekannte Aktion: ${action}`);
    }
  }

  async function run(alias, action, opts = {}) {
    const key = aliasKey(alias);
    if (states[key]?.busy) return;

    // Passwort-Aktion: Dialog öffnen, kein API-Aufruf, kein busy-Zustand.
    if (action === 'password') {
      const h = opts.host;
      if (!h) return;
      if (h.kind === 'smb-server') {
        onLogin?.({
          kind: 'smb',
          mode: 'store',
          host: h.host,
          user: h.user || '',
          domain: h.domain || '',
          hasPassword: h.hasPassword ?? false
        });
      } else {
        onLogin?.({
          kind: 'ssh',
          mode: 'store',
          alias,
          hasPassword: h.hasPassword ?? false
        });
      }
      return;
    }

    let callOpts = opts;
    if (action === 'code') {
      // `null` = abgebrochen, `undefined` = kein Modus; die Rückfrage läuft vor `busy`.
      let mode;
      try {
        mode = await askCodeMode?.(alias, opts.path ?? '');
      } catch {
        mode = null; // Ein fehlschlagender Dialog gilt als Abbruch.
      }
      if (mode === null) return;
      if (states[key]?.busy) return;
      callOpts = { ...opts, mode };
    }
    states[key] = { ...EMPTY, busy: true };
    try {
      if (action === 'code') onCodeOpenStarted?.();
      const res = await call(alias, action, callOpts);
      states[key] = { ...EMPTY, busy: true, note: res?.note ?? '' };
    } catch (err) {
      if (action === 'code') onCodeOpenFailed?.();
      if (action === 'mount' && needsLogin(err)) {
        // Anmeldung fehlt: Dialog öffnen statt Fehlerkasten; kein Neuladen nötig.
        const smb = parseSmbAlias(alias);
        states[key] = { ...EMPTY };
        // Meldung zeigen bei AUTH_FAILED immer, bei AUTH_REQUIRED nur wenn
        // eine spezifische Meldung vorliegt (nicht der generische Text).
        const generic = err.message === 'Anmeldung erforderlich.';
        const errorMsg = err.code === 'AUTH_FAILED' || (err.message && !generic) ? err.message : '';
        if (smb) {
          onLogin?.({ kind: 'smb', mode: 'auth', host: smb.host, share: smb.share, error: errorMsg });
        } else {
          onLogin?.({ kind: 'ssh', mode: 'auth', alias, error: errorMsg });
        }
        return;
      }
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

  // Führt eine Aktion mit einem vollständigen Host-Objekt aus; übergibt host immer als opts.
  function runFor(host, action, opts = {}) {
    return run(host.alias, action, { ...opts, host });
  }

  return { stateFor, run, runFor, clear };
}
