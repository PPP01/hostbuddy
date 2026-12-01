// ssh-mounter – GNOME-Shell-Erweiterung (GNOME 46, Wayland)
//
// Tray-Menü als Schnellstart: Terminal, VS Code Remote, Code/Dateien und Ein-/Aushängen mit einem Klick.
// Die Erweiterung zeigt nur an, was der ssh-mounter-Server liefert (GET /api/tray), und sendet die fertigen
// Requests der Aktionen. Sie hält eine SSE-Verbindung zum Server offen; solange sie besteht, beendet er sich nicht
// (Fenster schließen = in den Tray schließen). Alles Netz- und Prozess-I/O läuft asynchron.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Soup from 'gi://Soup?version=3.0';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {
    ACTION_TIMEOUT_S,
    ACTION_UI,
    MENU_TIMEOUT_S,
    STATUS_DOT,
    isProfileCmdline,
    isServerCmdline,
    menuSections,
    parseEndpoint,
    reconnectDelay,
    responseFeedback,
} from './logic.js';

Gio._promisify(Soup.Session.prototype, 'send_and_read_async');
Gio._promisify(Soup.Session.prototype, 'send_async');
Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async');
Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

const TITLE = 'ssh-mounter';
const DBUS_IFACE = `<node>
  <interface name="de.patric.SshMounter">
    <method name="ShowWindow"/>
  </interface>
</node>`;

const decoder = new TextDecoder();

function readText(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? decoder.decode(bytes) : null;
    } catch {
        return null;
    }
}

// Menüzeile: Statuspunkt, Name, je Aktion ein Knopf (wie das GNOME-Laufwerksmenü).
const TrayRow = GObject.registerClass(
class TrayRow extends PopupMenu.PopupBaseMenuItem {
    _init(row, onAction) {
        super._init();
        this._row = row;
        this._onAction = onAction;

        this.add_child(new St.Label({
            text: row.status ? STATUS_DOT[row.status] ?? '' : '',
            style_class: 'ssm-dot',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const label = new St.Label({text: row.label, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this.add_child(label);
        this.label_actor = label;

        for (const action of row.actions) {
            if (action.key === 'window')
                continue;
            const ui = ACTION_UI[action.key];
            const button = new St.Button({
                style_class: 'button ssm-action',
                can_focus: true,
                accessible_name: ui.label,
                child: new St.Icon({icon_name: ui.icon, style_class: 'popup-menu-icon'}),
            });
            button.connect('clicked', () => this._onAction(action));
            this.add_child(button);
        }
    }

    // Klick auf die Zeile selbst: erste Aktion (ohne Aktion: App öffnen).
    activate(event) {
        this._onAction(this._row.actions[0] ?? {key: 'window'});
        super.activate(event);
    }
});

export default class SshMounterExtension extends Extension {
    enable() {
        this._home = GLib.get_home_dir();
        this._cacheDir = GLib.build_filenamev([this._home, '.cache', 'ssh-mounter']);
        this._root = this._findRoot();
        this._script = GLib.build_filenamev([this._root, 'bin', 'ssh-mounter']);
        this._serverEntry = GLib.build_filenamev([this._root, 'server', 'index.js']);
        // Menü kurz, Aktionen lang (Mounts brauchen im Server bis 25 s), SSE ohne Zeitlimit.
        this._session = new Soup.Session({timeout: MENU_TIMEOUT_S});
        this._actionSession = new Soup.Session({timeout: ACTION_TIMEOUT_S});
        this._sseSession = new Soup.Session();
        this._state = 'unknown'; // unknown | up | down | stopped | mismatch | noscript
        this._reason = '';
        this._model = null;
        this._userStopped = false;
        this._attempt = 0;
        this._reconnectId = 0;
        this._sseCancellable = null;
        this._ensuring = null;

        this._indicator = new PanelMenu.Button(0.0, TITLE, false);
        this._indicator.add_child(new St.Icon({
            gicon: Gio.FileIcon.new(Gio.File.new_for_path(
                GLib.build_filenamev([this.path, 'icons', 'ssh-mounter-symbolic.svg']))),
            style_class: 'system-status-icon',
        }));
        this._indicator.menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._refresh();
        });
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        this._sessionId = Main.sessionMode.connect('updated', () => this._syncVisible());
        this._syncVisible();
        this._rebuild();

        this._dbus = Gio.DBusExportedObject.wrapJSObject(DBUS_IFACE, {
            ShowWindow: () => {
                this._showWindow().catch(e => logError(e, TITLE));
            },
        });
        this._dbus.export(Gio.DBus.session, '/de/patric/SshMounter');

        this._start().catch(e => logError(e, TITLE));
    }

    disable() {
        this._sseCancellable?.cancel();
        this._sseCancellable = null;
        if (this._reconnectId) {
            GLib.source_remove(this._reconnectId);
            this._reconnectId = 0;
        }
        if (this._sessionId) {
            Main.sessionMode.disconnect(this._sessionId);
            this._sessionId = 0;
        }
        this._dbus?.unexport();
        this._dbus = null;
        this._session?.abort();
        this._actionSession?.abort();
        this._sseSession?.abort();
        this._session = null;
        this._actionSession = null;
        this._sseSession = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._model = null;
    }

    // Wurzel des Checkouts: Die Erweiterung liegt per Symlink unter ~/.local/share/gnome-shell/extensions.
    _findRoot() {
        let dir = this.path;
        try {
            const target = GLib.file_read_link(dir);
            dir = GLib.path_is_absolute(target)
                ? target
                : GLib.build_filenamev([GLib.path_get_dirname(dir), target]);
        } catch {
            // Kein Symlink: liegt direkt im Repo (Entwicklung).
        }
        dir = GLib.canonicalize_filename(dir, null);
        return GLib.path_get_dirname(GLib.path_get_dirname(dir));
    }

    _syncVisible() {
        if (!this._indicator)
            return;
        const locked = Main.sessionMode.isLocked;
        this._indicator.visible = !locked;
        if (locked)
            this._indicator.menu.close();
    }

    async _start() {
        if (await this._ensureServer())
            this._connectNow();
        this._rebuild();
    }

    _scriptExists() {
        return GLib.file_test(this._script, GLib.FileTest.IS_EXECUTABLE);
    }

    // Endpunkt des laufenden Servers oder null (setzt dann den Zustand).
    _liveEndpoint() {
        const text = readText(GLib.build_filenamev([this._cacheDir, 'endpoint.json']));
        const ep = text === null ? null : parseEndpoint(text);
        if (ep?.protocolMismatch) {
            this._state = 'mismatch';
            return null;
        }
        if (!ep)
            return null;
        const cmdline = readText(`/proc/${ep.pid}/cmdline`);
        return cmdline !== null && isServerCmdline(cmdline, this._serverEntry) ? ep : null;
    }

    _message(method, path, ep, body) {
        const msg = Soup.Message.new(method, `http://127.0.0.1:${ep.port}${path}`);
        msg.request_headers.append('X-SSM-Key', ep.key);
        if (method !== 'GET') {
            msg.request_headers.append('X-SSM', '1');
            const bytes = new GLib.Bytes(new TextEncoder().encode(JSON.stringify(body ?? {})));
            msg.set_request_body_from_bytes('application/json', bytes);
        }
        return msg;
    }

    async _request(ep, method, path, body) {
        const msg = this._message(method, path, ep, body);
        const session = method === 'GET' ? this._session : this._actionSession;
        const bytes = await session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null);
        let data = {};
        try {
            data = JSON.parse(decoder.decode(bytes.get_data() ?? new Uint8Array()) || '{}');
        } catch {
            data = {};
        }
        return {status: msg.get_status(), data};
    }

    // Startet bzw. aktualisiert den Server über das Startskript (asynchron, abgekoppelt von der Shell).
    _ensureServer() {
        if (!this._scriptExists()) {
            this._state = 'noscript';
            return Promise.resolve(false);
        }
        if (this._ensuring)
            return this._ensuring;
        this._ensuring = (async () => {
            try {
                // SSM_NO_SYSTEMD_RUN=1: ohne eigenen Scope starten (Prüfskript in headless Shell).
                const useScope = GLib.getenv('SSM_NO_SYSTEMD_RUN') !== '1' && GLib.find_program_in_path('systemd-run');
                const argv = useScope
                    ? ['systemd-run', '--user', '--scope', '--quiet', '--collect', this._script, '--background']
                    : [this._script, '--background'];
                const proc = Gio.Subprocess.new(argv,
                    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
                const [, stderr] = await proc.communicate_utf8_async(null, null);
                if (!proc.get_successful()) {
                    this._state = 'down';
                    this._reason = (stderr ?? '').trim().split('\n').pop() || 'Server konnte nicht gestartet werden.';
                    return false;
                }
                return true;
            } catch (e) {
                this._state = 'down';
                this._reason = e.message;
                return false;
            } finally {
                this._ensuring = null;
            }
        })();
        return this._ensuring;
    }

    _connectNow() {
        if (this._reconnectId) {
            GLib.source_remove(this._reconnectId);
            this._reconnectId = 0;
        }
        this._attempt = 0;
        this._connectEvents().catch(e => logError(e, TITLE));
    }

    // Hält /api/events offen; bricht die Verbindung ab, wird mit wachsendem Abstand neu verbunden.
    async _connectEvents() {
        if (this._userStopped || this._sseCancellable || !this._sseSession)
            return;
        const ep = this._liveEndpoint();
        if (!ep) {
            if (this._state !== 'mismatch') {
                this._state = 'down';
                this._reason = 'Server läuft nicht.';
            }
            this._scheduleReconnect();
            return;
        }
        const cancellable = new Gio.Cancellable();
        this._sseCancellable = cancellable;
        try {
            const msg = this._message('GET', '/api/events', ep);
            const stream = await this._sseSession.send_async(msg, GLib.PRIORITY_DEFAULT, cancellable);
            if (msg.get_status() !== 200)
                throw new Error(`HTTP ${msg.get_status()}`);
            this._state = 'up';
            this._attempt = 0;
            for (;;) {
                const chunk = await stream.read_bytes_async(1024, GLib.PRIORITY_DEFAULT, cancellable);
                if (chunk.get_size() === 0)
                    break;
            }
        } catch {
            // Abbruch oder Verbindungsfehler: unten neu planen.
        } finally {
            if (this._sseCancellable === cancellable)
                this._sseCancellable = null;
        }
        if (cancellable.is_cancelled() || !this._indicator)
            return;
        this._state = this._userStopped ? 'stopped' : 'down';
        this._reason = 'Verbindung zum Server verloren.';
        this._scheduleReconnect();
    }

    _scheduleReconnect() {
        if (this._userStopped || this._reconnectId || !this._indicator)
            return;
        const delay = reconnectDelay(this._attempt++);
        this._reconnectId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, delay, () => {
            this._reconnectId = 0;
            this._connectEvents().catch(e => logError(e, TITLE));
            return GLib.SOURCE_REMOVE;
        });
    }

    async _refresh() {
        const ep = this._liveEndpoint();
        if (!ep) {
            if (this._state === 'up')
                this._state = 'down';
            this._rebuild();
            return;
        }
        try {
            const {status, data} = await this._request(ep, 'GET', '/api/tray');
            if (status === 200)
                this._model = data;
        } catch (e) {
            this._reason = e.message;
        }
        if (this._indicator)
            this._rebuild();
    }

    _addHint(text) {
        const item = new PopupMenu.PopupMenuItem(text, {reactive: false, can_focus: false});
        item.label.add_style_class_name('ssm-hint');
        this._indicator.menu.addMenuItem(item);
    }

    _addAction(text, fn) {
        const item = new PopupMenu.PopupMenuItem(text);
        item.connect('activate', () => fn().catch(e => logError(e, TITLE)));
        this._indicator.menu.addMenuItem(item);
    }

    _rebuild() {
        if (!this._indicator)
            return;
        const menu = this._indicator.menu;
        menu.removeAll();

        if (!this._scriptExists()) {
            this._addHint(`Startskript nicht gefunden: ${this._script}`);
            return;
        }
        if (this._state === 'mismatch') {
            this._addAction('Version passt nicht – ssh-mounter neu starten', () => this._restart());
            return;
        }
        this._addAction('Fenster öffnen', () => this._showWindow());
        const live = this._liveEndpoint() !== null;
        if (!live) {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            this._addAction('ssh-mounter starten', () => this._startByUser());
            if (this._reason)
                this._addHint(this._reason);
            return;
        }

        const onAction = action => this._runAction(action).catch(e => logError(e, TITLE));
        if (!this._model) {
            this._addHint('Lädt …');
        } else {
            for (const section of menuSections(this._model)) {
                if (section.kind === 'header') {
                    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(section.text));
                } else if (section.kind === 'row') {
                    menu.addMenuItem(new TrayRow(section.row, onAction));
                } else {
                    const sub = new PopupMenu.PopupSubMenuMenuItem(section.name);
                    for (const row of section.rows)
                        sub.menu.addMenuItem(new TrayRow(row, onAction));
                    menu.addMenuItem(sub);
                }
            }
        }
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addAction('Beenden', () => this._quit());
    }

    async _runAction(action) {
        this._indicator?.menu.close();
        if (action.key === 'window') {
            await this._showWindow();
            return;
        }
        const ep = this._liveEndpoint();
        if (!ep) {
            Main.notifyError(TITLE, 'Der ssh-mounter-Server läuft nicht.');
            return;
        }
        let result;
        try {
            result = await this._request(ep, 'POST', action.request.path, action.request.body);
        } catch (e) {
            Main.notifyError(TITLE, e.message);
            return;
        }
        const feedback = responseFeedback(result.status, result.data);
        if (feedback.kind === 'note') {
            Main.notify(TITLE, feedback.text);
        } else if (feedback.kind === 'error') {
            Main.notifyError(TITLE, feedback.text);
        } else if (feedback.kind === 'auth') {
            Main.notify(TITLE, `${feedback.text} – bitte in der App einhängen.`);
            await this._showWindow();
        }
    }

    // Ein offenes ssh-mounter-Fenster: Browser-Hauptprozess mit dem ssh-mounter-Profil.
    _findAppWindow() {
        const profile = GLib.build_filenamev([this._cacheDir, 'profile']);
        for (const actor of global.get_window_actors()) {
            const win = actor.meta_window;
            const pid = win?.get_pid?.() ?? -1;
            if (pid <= 0)
                continue;
            const cmdline = readText(`/proc/${pid}/cmdline`);
            if (cmdline !== null && isProfileCmdline(cmdline, profile))
                return win;
        }
        return null;
    }

    // Gleichzeitige Aufrufe (Doppelklick im Anwendungsmenü) teilen sich einen Vorgang: höchstens ein neues Fenster.
    _showWindow() {
        this._showing ??= this._doShowWindow().finally(() => {
            this._showing = null;
        });
        return this._showing;
    }

    async _doShowWindow() {
        this._userStopped = false;
        const ok = await this._ensureServer();
        if (!this._indicator)
            return;
        if (!ok) {
            Main.notifyError(TITLE, this._reason || 'Server konnte nicht gestartet werden.');
            this._rebuild();
            return;
        }
        this._connectNow();
        const win = this._findAppWindow();
        if (win) {
            Main.activateWindow(win);
            return;
        }
        const ep = this._liveEndpoint();
        if (!ep) {
            Main.notifyError(TITLE, 'Der ssh-mounter-Server läuft nicht.');
            return;
        }
        try {
            const {status, data} = await this._request(ep, 'POST', '/api/window', {force: true});
            const feedback = responseFeedback(status, data);
            if (feedback.kind === 'error')
                Main.notifyError(TITLE, feedback.text);
        } catch (e) {
            Main.notifyError(TITLE, e.message);
        }
    }

    async _startByUser() {
        this._userStopped = false;
        await this._start();
    }

    async _quit() {
        this._userStopped = true;
        this._sseCancellable?.cancel();
        if (this._reconnectId) {
            GLib.source_remove(this._reconnectId);
            this._reconnectId = 0;
        }
        const ep = this._liveEndpoint();
        if (ep) {
            try {
                await this._request(ep, 'POST', '/api/quit', {});
            } catch {
                // Server beendet sich, die Antwort kann fehlen.
            }
        }
        this._state = 'stopped';
        this._reason = 'Vom Nutzer beendet.';
        this._model = null;
    }

    // Bei abweichender Protokollversion: alten Server beenden und neu starten.
    async _restart() {
        const text = readText(GLib.build_filenamev([this._cacheDir, 'endpoint.json']));
        let pid = 0;
        try {
            pid = JSON.parse(text ?? '{}').pid ?? 0;
        } catch {
            pid = 0;
        }
        const cmdline = pid > 0 ? readText(`/proc/${pid}/cmdline`) : null;
        if (cmdline !== null && isServerCmdline(cmdline, this._serverEntry)) {
            try {
                Gio.Subprocess.new(['kill', '-TERM', String(pid)], Gio.SubprocessFlags.NONE);
            } catch {
                // Ignorieren
            }
        }
        this._state = 'unknown';
        await this._startByUser();
    }
}
