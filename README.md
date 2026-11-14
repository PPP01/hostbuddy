# ssh-mounter

Lokale Oberfläche zum Gruppieren, Einhängen (SSHFS) und Öffnen von SSH-Hosts aus `~/.ssh/config`.

## Installation & Start

Starter im Anwendungsmenü anlegen:

```bash
bin/install-desktop
```

Direktstart im Terminal:

```bash
bin/ssh-mounter
```

Über `SSH_MOUNTER_BROWSER` lässt sich ein bestimmter Chromium-Browser wählen; Standard ist `microsoft-edge`, ersatzweise `brave-browser`.

## Bedienung & Fehlersuche

- **Einhängen / Aushängen:** Hosts werden unter `~/mnt/<alias>` eingehängt. Der Status stammt aus `/proc/mounts`. Meldet das Aushängen »busy«, bietet die Oberfläche ein verzögertes Lösen (`fusermount3 -uz`) an.
- **Öffnen:** Eingehängte Server lassen sich im hinterlegten Standardpfad in VS Code oder im Dateimanager öffnen. »Per Remote-SSH öffnen« funktioniert auch ohne Mount.
- **Zweitstart:** Läuft bereits eine Instanz, meldet `bin/ssh-mounter` »ssh-mounter läuft bereits.« und beendet sich. Beim Schließen des Fensters beendet sich der Server nach spätestens 30 Sekunden Leerlauf.

## Sicherheitsmodell & Hinweise

- **Bedrohungsmodell:** Der lokale Server bindet nur an `127.0.0.1`, prüft bei jeder Anfrage den `Host`-Header, tauscht ein privates Einmal-Token (`~/.cache/ssh-mounter/start.html`, Modus `0600`) gegen ein `HttpOnly; SameSite=Strict`-Cookie und verlangt bei Änderungen `X-SSM: 1` sowie `application/json`. Die App schützt vor fremden Webseiten und vor anderen lokalen Benutzern; gegen Schadcode unter derselben Benutzerkennung beansprucht sie keine Sicherheitsgrenze.
- **Schreiben der SSH-Konfiguration (Restrisiko):** Neue Hosts werden in einer Warteschlange per `ssh -G` geprüft, mit Sicherung (`config.bak-*`, die letzten 5 bleiben) versehen und atomar per `rename` ersetzt. Zwischen der zweiten Inhaltsprüfung und dem `rename` verbleibt ein kurzes Zeitfenster von wenigen Millisekunden gegenüber fremden Schreibzugriffen außerhalb der App.
