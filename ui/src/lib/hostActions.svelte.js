import { aliasKey, entryFromAlias, failureApplies, folderErrorApplies, needsLogin, loginErrorText, parseSmbAlias } from './viewModel.js';
import { KIND, kindOf } from './mountTarget.js';

const EMPTY = Object.freeze({ busy: false, error: '', errorCode: '', note: '', failedAction: '', failedPath: '' });

// Bei diesen Aktionen meint path »/« den ganzen Host; beim Öffnen und bei Favoriten ist »/« ein echter Ordner.
const WHOLE_HOST_ACTIONS = new Set(['mount', 'unmount', 'lazyUnmount', 'persist']);

function withoutRootPath(action, opts) {
  if (opts.path !== '/' || !WHOLE_HOST_ACTIONS.has(action)) return opts;
  const { path: _root, ...rest } = opts;
  return rest;
}

// Zustand der Server-Aktionen, je aliasKey(alias) – beide Kopien eines Servers teilen ihn.
// `findHost(alias)` liefert den aktuellen Eintrag (Host oder Freigabe); daran misst sich, ob ein
// fehlgeschlagenes Aushängen noch gilt.
export function createHostActions(api, onRefresh, { askCodeMode, onCodeOpenStarted, onCodeOpenFailed, onLogin, findHost } = {}) {
  const states = $state({});

  function stateFor(alias) {
    return states[aliasKey(alias)] ?? EMPTY;
  }

  // Ein fehlgeschlagenes Aushängen ist veraltet, sobald sein Mount (Host oder Ordner `failedPath`) fehlt.
  // Ohne bekannten Eintrag bleibt der Fehler stehen.
  function isStale(alias, st) {
    if (st.failedAction === '') return false;
    const host = findHost?.(alias);
    return Boolean(host) && !failureApplies(host, st);
  }

  // Fehler, den ein Ziel zeigt: ein Ordner nur den seines eigenen Pfads, ein Eintrag seinen eigenen,
  // außer einem veralteten Aushänge-Fehler. Mit `rawPath` (Ordnerzeile, auch »/«) zählt nur der Fehler dieses
  // Pfads: »/« zeigt nie den Host-Fehler, der steht im Kopf des Panels.
  function visibleError(target, rawPath) {
    const st = stateFor(target.alias);
    if (st.error === '') return null;
    const ownPath = rawPath ?? target.path;
    const applies = ownPath === undefined ? !isStale(target.alias, st) : folderErrorApplies(ownPath, st);
    return applies ? { text: st.error, code: st.errorCode } : null;
  }

  // Verwirft veraltete Aushänge-Fehler endgültig, damit sie nicht wieder auftauchen, wenn der Mount zurückkommt.
  // Der Aufrufer ruft das nach jedem gelungenen Neuladen der Ansicht (App: am Ende von refresh()).
  function discardStale() {
    for (const [key, st] of Object.entries(states)) {
      if (!st.busy && isStale(key, st)) states[key] = { ...EMPTY };
    }
  }

  async function refresh() {
    try {
      await onRefresh();
    } catch {
      // Ein fehlgeschlagenes Neuladen ist kein Fehler der Aktion.
    }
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
      case 'code':
        return api.smbOpen(host, share, { kind: 'code', mode: opts.mode });
      case 'files':
        return api.smbOpen(host, share, { kind: 'files' });
      default:
        throw new Error(`Unbekannte Aktion: ${action}`);
    }
  }

  function call(alias, action, opts) {
    if (action === 'pin') return api.setPinned(entryFromAlias(alias), opts.pinned);
    if (action === 'persist') {
      const entry = opts.path ? { kind: 'ssh', alias, path: opts.path } : entryFromAlias(alias);
      return api.setPersistent(entry, opts.persistent);
    }
    const smb = parseSmbAlias(alias);
    if (smb) return callSmb(smb, action, opts);
    switch (action) {
      case 'mount':
        return api.mount(alias, undefined, opts.path);
      case 'unmount':
        return api.unmount(alias, false, opts.path);
      case 'lazyUnmount':
        return api.unmount(alias, true, opts.path);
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

  async function run(alias, action, rawOpts = {}) {
    const opts = withoutRootPath(action, rawOpts);
    const key = aliasKey(alias);
    if (states[key]?.busy) return;

    // Passwort-Aktion: Dialog öffnen, kein API-Aufruf, kein busy-Zustand.
    if (action === 'password') {
      const h = opts.host;
      if (!h) return;
      const base = { mode: 'store', hasPassword: h.hasPassword ?? false };
      if (kindOf(h) === KIND.SMB_SERVER) {
        onLogin?.({ ...base, kind: 'smb', host: h.host, user: h.user || '', domain: h.domain || '' });
      } else {
        onLogin?.({ ...base, kind: 'ssh', alias });
      }
      return;
    }

    // Dauerhaft-Schalter: erst die Markierung setzen, dann (nur beim Einschalten eines nicht
    // eingehängten Eintrags) normal einhängen. Ausschalten hängt nie aus, Einschalten nie neu ein.
    if (action === 'persist') {
      states[key] = { ...EMPTY, busy: true };
      let note = '';
      try {
        note = (await call(alias, action, opts))?.note ?? '';
      } catch (err) {
        states[key] = { ...EMPTY, error: err.message || 'Unbekannter Fehler', errorCode: err.code || '' };
        return;
      }
      await refresh();
      states[key] = { ...EMPTY, note };
      if (opts.persistent && !opts.mounted) await run(alias, 'mount', { persistent: true, carryNote: note, ...(opts.path ? { path: opts.path } : {}) });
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
      states[key] = { ...EMPTY, busy: true, note: res?.note || opts.carryNote || '' };
    } catch (err) {
      if (action === 'code') onCodeOpenFailed?.();
      if (action === 'mount' && needsLogin(err)) {
        // Anmeldung fehlt: Dialog öffnen statt Fehlerkasten; kein Neuladen nötig.
        const smb = parseSmbAlias(alias);
        states[key] = { ...EMPTY, note: opts.carryNote ?? '' };
        const errorMsg = loginErrorText(err);
        const base = { mode: 'auth', error: errorMsg, ...(opts.persistent ? { persistent: true } : {}) };
        if (smb) {
          onLogin?.({ ...base, kind: 'smb', host: smb.host, share: smb.share });
        } else {
          onLogin?.({ ...base, kind: 'ssh', alias, ...(opts.path ? { path: opts.path } : {}) });
        }
        return;
      }
      // Bei einem Ordner merkt sich der Zustand den Pfad: »Erneut versuchen« und »Trotzdem lösen« treffen dann den Ordner.
      const failedAction = action === 'unmount' || action === 'lazyUnmount' ? action : '';
      const failedPath = failedAction && opts.path ? opts.path : '';
      states[key] = {
        ...EMPTY,
        error: err.message || 'Unbekannter Fehler',
        errorCode: err.code || '',
        failedAction,
        failedPath
      };
      return;
    }
    await refresh();
    states[key] = { ...states[key], busy: false };
  }

  // Führt eine Aktion mit einem vollständigen Host-Objekt aus; übergibt host immer als opts.
  function runFor(host, action, opts = {}) {
    return run(host.alias, action, { ...opts, host });
  }

  return { stateFor, visibleError, discardStale, run, runFor };
}
