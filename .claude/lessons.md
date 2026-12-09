# Lessons

## Chromium-App-Fenster (`--app`) unter GNOME/Wayland: Icon in Titelleiste und Dock

Gilt für jede lokale Web-App, die ein Chromium-Browser (Edge, Chrome, Brave) mit `--app=<url>` und eigenem `--user-data-dir` als Fenster öffnet. Gelöst in HostBuddy (damals HostDock) am 02.12.2026 (#13, Commits `be77c87`, `62ec5b2`, `7c2c89b`).

**Symptom:** In der Titelleiste ein Globus, im Dock ein Zahnrad statt des App-Icons; das Fenster ist nicht mit dem Starter im Dock gruppiert.

**Zwei getrennte Ursachen – ein Favicon allein reicht nicht:**

1. **Titelleiste:** Den Globus zeichnet Chromium, wenn die Seite kein Favicon hat (`<link rel="icon" href="data:,">` zählt als keins). Lösung: ein echtes Favicon, gern das SVG des App-Icons.
2. **Dock:** Unter Wayland kann ein Fenster kein eigenes Icon setzen (anders als `_NET_WM_ICON` unter X11). GNOME findet das Icon nur, indem es die Fensterkennung (Wayland-app_id, in Looking Glass als `wmclass` angezeigt) einem `.desktop`-Eintrag zuordnet: über den Dateinamen oder über `StartupWMClass=`. Ohne Treffer gilt das Fenster als `<untracked>`, und das Dock zeigt das Zahnrad.

**Wie Chromium die Kennung bei `--app` bildet (gemessen mit Edge):** `<präfix>-<host>_<pfad, jedes / wird _>-<profil>`. Query und Fragment zählen nicht. Bei `file://` ist der Host leer, daher zwei Unterstriche: `--app=file:///home/patric/.cache/hostdock/start.html` ergibt `msedge-__home_patric_.cache_hostdock_start.html-Default` (gemessen unter dem früheren Namen HostDock). Das Präfix ist `msedge` für Edge; `brave` für Brave ist angenommen, nicht gemessen. Das Profil heißt auch bei eigenem `--user-data-dir` `Default`. Ob `--class=` die Kennung von App-Fenstern unter Wayland ändert, ist ungetestet – nicht darauf bauen. Ungemessen ist auch, wie Leerzeichen oder Sonderzeichen im Pfad erscheinen (vermutlich URL-kodiert, etwa `%20`); bei einem solchen HOME die Kennung in Looking Glass nachprüfen.

**Die Falle:** Ein zufälliger Bestandteil im Pfad der `--app`-URL (bei uns `start-<hex>.html` je Fenster) macht die Kennung bei jedem Start anders; `StartupWMClass` kann dann nie greifen. Lösung: fester Pfad, Kennung an genau einer Stelle im Code berechnen (`windowClass()` in `server/browser.js`), per CLI ausgeben (`bin/hostbuddy --window-class`) und vom Installationsskript als `StartupWMClass` in den `.desktop`-Eintrag schreiben lassen. Bei Browserwechsel das Installationsskript erneut ausführen. Achtung Umgebung: Das Installationsskript läuft im Terminal, das App-Fenster startet aber aus der GNOME-Sitzung. Eine Browserwahl per Umgebungsvariable (bei uns `HOSTBUDDY_BROWSER`), die nur in `~/.bashrc` steht, ergibt dann eine Kennung für den falschen Browser; solche Variablen gehören in die Sitzungsumgebung (`~/.config/environment.d/`).

**Sicherheit nicht aufweichen:** Ein Login-Token gehört nicht in die `--app`-URL, denn `/proc/<pid>/cmdline` ist für alle lokalen Benutzer lesbar. Es bleibt in einer Startdatei mit 0600. Wird diese Datei unter festem Namen wiederverwendet: `fs.writeFileSync(..., { mode: 0o600 })` setzt die Rechte **nur beim Neuanlegen**; eine übrig gebliebene Datei behält ihre alten Rechte. Daher erst löschen, dann mit `flag: 'wx'` exklusiv anlegen. Für ein zweites gleichzeitiges Fenster, solange die feste Datei noch nicht eingelöst ist, eine Zufallsdatei nehmen statt zu warten – Warten hätte die API bis zum Ablauf des Tokens blockiert.

**Messen statt raten:**

- Kennung ablesen: `Alt+F2`, `lg`, Reiter **Windows** → Zeilen `wmclass:` und `app:` (Ziel: `app: <name>.desktop` statt `<untracked>`).
- `gdbus … org.gnome.Shell.Introspect.GetWindows` ist ohne Unsafe-Mode gesperrt (`AccessDenied`), und `xprop` sieht native Wayland-Fenster nicht – beides spart man sich.
- Prüfen nach der Änderung: Installationsskript ausführen und das App-Fenster **ganz schließen**, bevor man neu öffnet; ein offenes Fenster wird sonst nur nach vorn geholt, und der alte Server läuft weiter.

**Nebenfallen beim Favicon (Vite):**

- Ein Symlink in `public/` auf die Icon-Quelle ist in Ordnung: Vite kopiert mit `copyFileSync`, im Build landet eine echte Datei. Ein Symlink im Build würde ein Static-Server mit `realpath`-Prüfung (wie `serveStatic`) als »außerhalb von dist« abweisen.
- Prüft ein Startskript mit `find … -newer`, ob die Oberfläche neu gebaut werden muss: `find` folgt dem Symlink nicht. Ordner `public/` **und** die Icon-Quelle selbst in die Liste aufnehmen.
