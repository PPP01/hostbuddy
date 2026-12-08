import { aliasKey, entryFromAlias, failureApplies, folderErrorApplies, needsLogin, loginErrorText, parseSmbAlias, targetManageItems, targetMenuItems } from './viewModel.js';
import { KIND, kindOf, mountTarget } from './mountTarget.js';

const EMPTY = Object.freeze({ busy: false, error: '', errorCode: '', note: '', failedAction: '', failedPath: '' });

// Bei diesen Aktionen meint path »/« den ganzen Host; beim Öffnen ist »/« ein echter Ordner.
const WHOLE_HOST_ACTIONS = new Set(['mount', 'unmount', 'lazyUnmount', 'persist']);

const withPath = (path, opts = {}) => (path ? { ...opts, path } : opts);

function withoutRootPath(action, opts) {
  if (opts.path !== '/' || !WHOLE_HOST_ACTIONS.has(action)) return opts;
  const { path: _root, ...rest } = opts;
  return rest;
}

// Zustand der Server-Aktionen, je aliasKey(alias) – beide Kopien eines Servers teilen ihn.
// `findHost(alias)` liefert den aktuellen Eintrag (Host, Freigabe oder Server); daran misst sich, ob ein
// fehlgeschlagenes Aushängen noch gilt, und »Passwort…« holt sich dort Benutzer und Domain.
// `isConfigComplete()` sagt, ob die SSH-Konfiguration vollständig gelesen wurde (ohne Angabe: ja).
export function createHostActions(
  api,
  onRefresh,
  { askCodeMode, onCodeOpenStarted, onCodeOpenFailed, onLogin, findHost, isConfigComplete, findMountTarget, onEditTarget, mountBase } = {}
) {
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

  // Zeigt das Ziel den ganzen Zustand seines Servers? Ja für einen Eintrag (Host-Kopf) und für den Kopf der
  // rechten Ansicht (panelHead, auch die Ordneransicht) – sonst ginge dort z. B. ein fehlgeschlagener
  // Ordner-Mount verloren. Ordnerzeilen darunter zeigen nur ihren eigenen Pfad.
  const isHead = (target, panelHead) => target.path === undefined || panelHead;

  // Fehler, den ein Ziel zeigt: ein Kopf jeden außer einem veralteten Aushänge-Fehler, ein Ordner nur den
  // seines eigenen Pfads – »/« also nie den Host-Fehler, der steht im Kopf des Panels.
  function visibleError(target, { panelHead = false } = {}) {
    const st = stateFor(target.alias);
    if (st.error === '') return null;
    const applies = isHead(target, panelHead) ? !isStale(target.alias, st) : folderErrorApplies(target.path, st);
    return applies ? { text: st.error, code: st.errorCode } : null;
  }

  // Hinweis, den ein Ziel zeigt: er gehört dem Kopf, nicht den Ordnerzeilen darunter.
  function visibleNote(target, { panelHead = false } = {}) {
    return isHead(target, panelHead) ? stateFor(target.alias).note : '';
  }

  // Verwirft veraltete Aushänge-Fehler endgültig, damit sie nicht wieder auftauchen, wenn der Mount zurückkommt.
  // Der Aufrufer ruft das nach jedem gelungenen Neuladen der Ansicht (App: am Ende von refresh()).
  function discardStale() {
    for (const [key, st] of Object.entries(states)) {
      if (!st.busy && isStale(key, st)) states[key] = { ...EMPTY };
    }
  }

  // Blendet den Fehler eines Servers aus (✕ im Fehlerkasten): Kasten, »!« und Wiederholen-Kontext verschwinden.
  // Ein neuer Fehlschlag ist eine neue Meldung. Ohne Fehler oder während einer laufenden Aktion: nichts.
  function dismiss(alias) {
    const key = aliasKey(alias);
    const st = states[key];
    if (!st || st.busy || st.error === '') return;
    states[key] = { ...st, error: '', errorCode: '', failedAction: '', failedPath: '' };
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
    if (action === 'favorite') return api.setFavoriteLevel(entryFromAlias(alias, opts.path), opts.level);
    if (action === 'persist') return api.setPersistent(entryFromAlias(alias, opts.path), opts.persistent);
    const smb = parseSmbAlias(alias);
    if (smb) return callSmb(smb, action, opts);
    switch (action) {
      case 'mount':
        return api.mount(alias, undefined, opts.path);
      case 'unmount':
        return api.unmount(alias, false, opts.path);
      case 'lazyUnmount':
        return api.unmount(alias, true, opts.path);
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
      const h = findHost?.(alias);
      if (!h) return;
      const base = { mode: 'store', hasPassword: h.hasPassword ?? false };
      if (kindOf(h) === KIND.SMB_SERVER) {
        onLogin?.({ ...base, kind: 'smb', host: h.host, user: h.user || '', domain: h.domain || '' });
      } else {
        onLogin?.({ ...base, kind: 'ssh', alias });
      }
      return;
    }

    // Eigenes Mount-Ziel (#9): Dialog öffnen, kein API-Aufruf, kein busy-Zustand.
    if (action === 'target') {
      const h = findHost?.(alias) ?? { alias };
      const t = mountTarget(h, opts.path);
      const entry = entryFromAlias(alias, opts.path);
      onEditTarget?.({ entry, label: t.label, current: findMountTarget?.(entry) ?? null, kind: t.kind, mounted: t.mounted, hasPassword: h.hasPassword ?? false });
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
      if (opts.persistent && !opts.mounted) await run(alias, 'mount', withPath(opts.path, { persistent: true, carryNote: note }));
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
        states[key] = { ...EMPTY, note: opts.carryNote ?? '' };
        const base = { mode: 'auth', error: loginErrorText(err), ...(opts.persistent ? { persistent: true } : {}) };
        onLogin?.({ ...base, ...entryFromAlias(alias, opts.path) });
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

  // Führt eine Aktion am Ziel aus: sein Alias plus sein roher Pfad (»/« bildet run je nach Aktion ab).
  function runAt(target, action, opts = {}) {
    return run(target.alias, action, withPath(target.path, opts));
  }

  // Gelesen beim Öffnen eines Menüs, nicht beim Anlegen der Aktionen.
  const configIncomplete = () => !(isConfigComplete?.() ?? true);

  // Kontextmenü eines Ziels; jede Aktion läuft über runAt. `extra`: weitere Menüpunkte. Ist die
  // SSH-Konfiguration unvollständig, sperrt targetMenuItems Stern, Pin und Anker von SSH-Zielen (configLocked).
  function menuFor(target, extra = []) {
    return targetMenuItems(target, (key, opts) => runAt(target, key, opts), { extra, disabled: configIncomplete() });
  }

  // »⋯« im Kopf der Detailansicht: nur die Verwaltungseinträge (Passwort …, Ziel ändern …, `extra`), gesperrt wie menuFor.
  function manageMenuFor(target, extra = []) {
    return targetManageItems(target, (key, opts) => runAt(target, key, opts), { extra, disabled: configIncomplete() });
  }

  // Eigenes Mount-Ziel eines Ziels ({ target, shared }) oder null.
  function mountTargetOf(target) {
    return findMountTarget?.(entryFromAlias(target.alias, target.path)) ?? null;
  }

  return {
    stateFor, visibleError, visibleNote, discardStale, dismiss, run, runAt, menuFor, manageMenuFor, mountTargetOf,
    // Basisverzeichnis in gespeicherter Form (#8), für die Anzeige des Standard-Orts.
    mountBase: () => mountBase?.() ?? '~/mnt'
  };
}
