// Menümodell des Tray-Menüs (GNOME-Erweiterung): rein, ohne I/O. Die Erweiterung zeigt es nur an und sendet
// die fertigen Requests der Aktionen unverändert; so steht die Logik an einer Stelle und ist testbar.

import { mountedItems, resolveEntries, withFavorites } from '../ui/src/lib/viewModel.js';
import { KIND, kindOf, mountTarget } from '../ui/src/lib/mountTarget.js';

// Request einer Aktion für ein Ziel; `codeOpen` ist der Modus für VS Code aus den Einstellungen.
function requestFor(key, target, host, codeOpen) {
  if (target.kind === KIND.SMB_SHARE) {
    const base = { host: host.host, share: host.share };
    if (key === 'mount') return { path: '/api/smb/mount', body: base };
    if (key === 'unmount') return { path: '/api/smb/unmount', body: base };
    return { path: '/api/smb/open', body: { ...base, kind: key, ...(key === 'code' ? { mode: codeOpen } : {}) } };
  }
  const where = target.path === undefined ? {} : { path: target.path };
  if (key === 'mount') return { path: '/api/mount', body: { alias: host.alias, ...where } };
  if (key === 'unmount') return { path: '/api/unmount', body: { alias: host.alias, ...where } };
  return {
    path: '/api/open',
    body: { alias: host.alias, kind: key, ...(key === 'code' ? { mode: codeOpen } : {}), ...where }
  };
}

function statusOf(target) {
  // Ein SMB-Server ist selbst nie eingehängt, höchstens »teilweise« (eine Freigabe).
  if (target.kind !== KIND.SMB_SERVER && target.mounted) return 'mounted';
  return target.partial ? 'partial' : 'none';
}

// Aktionen einer Zeile außerhalb von »Eingehängt«.
function launchKeys(target) {
  if (target.kind === KIND.SMB_SERVER) return ['window'];
  if (target.kind === KIND.SMB_SHARE) return target.mounted ? ['code', 'files', 'unmount'] : ['mount'];
  return ['terminal', ...(target.remote === false ? [] : ['remote']), target.mounted ? 'unmount' : 'mount'];
}

function makeRow(section, host, path, codeOpen, { mountedSection = false } = {}) {
  const target = mountTarget(host, path);
  const actionKeys = mountedSection ? ['code', 'files', 'unmount'] : launchKeys(target);
  return {
    id: `${section}:${target.key}`,
    label: target.label,
    status: mountedSection ? 'mounted' : statusOf(target),
    actions: actionKeys.map((key) => (key === 'window' ? { key } : { key, request: requestFor(key, target, host, codeOpen) }))
  };
}

/**
 * Baut das Menümodell aus der Ansicht (`buildView(...).groups`), den Zustandslisten und der SMB-Ansicht
 * (`buildSmbView(...).servers`).
 */
export function buildTrayMenu({ groups: allGroups, favorites, persistent, smbServers, codeOpen, tray }) {
  // Nur-Konfiguration-Hosts (#18) gehören in keinen Abschnitt (defensiv; buildView liefert sie schon getrennt).
  const groups = allGroups.map((g) => ({ ...g, hosts: g.hosts.filter((h) => h.configOnly !== true) }));
  // Ausgeblendete Abschnitte liefern eine leere Liste; die Erweiterung lässt leere Abschnitte weg.
  const hidden = (id) => (tray ?? []).some((e) => e?.kind === 'section' && e.id === id && e.visible === false);
  const smbData = withFavorites((smbServers ?? []).map((s) => ({ ...s, shares: s.shares ?? [] })), favorites, persistent);
  const mounted = hidden('mounted') ? [] : mountedItems(groups, smbData).map((r) => makeRow('mounted', r.host, r.path, codeOpen, { mountedSection: true }));
  const pinnedEntries = (favorites ?? []).filter((e) => e.level === 1);
  const pinned = hidden('pinned') ? [] : resolveEntries(pinnedEntries, groups, smbData).map((r) => makeRow('pinned', r.host, r.path, codeOpen));
  const sshGroups = groups
    .map((g) => ({
      name: g.name,
      rows: g.hosts.filter((h) => kindOf(h) === KIND.SSH).map((h) => makeRow('all', h, undefined, codeOpen))
    }))
    .filter((g) => g.rows.length > 0);
  return { mounted, pinned, groups: sshGroups };
}
