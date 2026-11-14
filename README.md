# ssh-mounter

Lokale Oberfläche zum Gruppieren, Einhängen (SSHFS) und Öffnen von SSH-Hosts aus `~/.ssh/config`.

## Installation & Start

Starter im Anwendungsmenü anlegen:

```bash
bin/install-desktop
```

Der Eintrag liegt als `desktop/ssh-mounter.desktop` im Projekt (nicht im Git, er enthält den absoluten Pfad); im Anwendungsmenü liegt nur ein Symlink darauf. Nach dem Verschieben des Projekts `bin/install-desktop` erneut ausführen. Ist `node` nur über `nvm` im PATH (wie beim Start aus dem Menü), sucht das Startskript es unter `~/.nvm/versions/node`.

Direktstart im Terminal:

```bash
bin/ssh-mounter
```

Über `SSH_MOUNTER_BROWSER` lässt sich ein bestimmter Chromium-Browser wählen; Standard ist `microsoft-edge`, ersatzweise `brave-browser`.

## Bedienung & Fehlersuche

- **Einhängen / Aushängen:** Hosts werden unter `~/mnt/<alias>` eingehängt. Der Status stammt aus `/proc/mounts`. Meldet das Aushängen »busy«, bietet die Oberfläche ein verzögertes Lösen (`fusermount3 -uz`) an.
- **Öffnen:** Eingehängte Server lassen sich im hinterlegten Standardpfad in VS Code oder im Dateimanager öffnen. »Per Remote-SSH öffnen« funktioniert auch ohne Mount.
- **Terminal-Mounts:** Im Terminal ein- oder ausgehängte Hosts erscheinen, sobald das Fenster wieder den Fokus bekommt (Alt+Tab oder Klick).
- **Zweitstart:** Läuft bereits eine Instanz, meldet `bin/ssh-mounter` »ssh-mounter läuft bereits.« und beendet sich. Die Meldung erscheint nur im Terminal; ein zweiter Klick im Anwendungsmenü bleibt ohne sichtbare Wirkung. Beim Schließen des Fensters beendet sich der Server nach spätestens 30 Sekunden Leerlauf.

## Sicherheitsmodell & Hinweise

- **Bedrohungsmodell:** Der lokale Server bindet nur an `127.0.0.1`, prüft bei jeder Anfrage den `Host`-Header, tauscht ein privates Einmal-Token (`~/.cache/ssh-mounter/start.html`, Modus `0600`) gegen ein `HttpOnly; SameSite=Strict`-Cookie und verlangt bei Änderungen `X-SSM: 1` sowie `application/json`. Die App schützt vor fremden Webseiten und vor anderen lokalen Benutzern; gegen Schadcode unter derselben Benutzerkennung beansprucht sie keine Sicherheitsgrenze.
- **Schreiben der SSH-Konfiguration (Restrisiko):** Neue Hosts werden in einer Warteschlange per `ssh -G` geprüft, mit Sicherung (`config.bak-*`, die letzten 5 bleiben) versehen und atomar per `rename` ersetzt. Zwischen der zweiten Inhaltsprüfung und dem `rename` verbleibt ein kurzes Zeitfenster von wenigen Millisekunden gegenüber fremden Schreibzugriffen außerhalb der App.
