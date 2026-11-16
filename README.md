# ssh-mounter

Lokale Oberfläche zum Gruppieren, Einhängen (SSHFS) und Öffnen von SSH-Hosts aus `~/.ssh/config`; zusätzlich lassen sich SMB-Freigaben (über `gio`/gvfs) ein- und aushängen.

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

- **Einhängen / Aushängen:** Hosts werden unter `~/mnt/<alias>` eingehängt. Der Status stammt aus `/proc/mounts`. Meldet das Aushängen »belegt«, bietet die Oberfläche ein verzögertes Lösen (`fusermount3 -uz`) an.
- **Favoriten:** Pro Server lassen sich Ordner als Favoriten merken (★ im Ordnerbrowser); in der Listenansicht öffnet der Knopf »★ Favoriten« den Ordnerbrowser. Favoriten sind auch bei nicht eingehängtem Server sichtbar und bieten je nach Mount-Zustand die Knöpfe Code, Dateien, Remote und Terminal (Code und Dateien nur bei eingehängtem Server). Einen früher gesetzten Standardpfad gibt es nicht mehr; beim Laden der Zustandsdatei (Start) wird er einmalig in einen Favoriten umgewandelt.
- **Ordnerbrowser:** Lädt erst auf Klick und listet je eine Ebene per SSH (`BatchMode`). Unbekannte Hostschlüssel werden mit `accept-new` übernommen; ein geänderter Schlüssel wird mit klarer Meldung abgelehnt. Es erscheinen höchstens 500 Einträge, versteckte Ordner zuletzt. Ordner mit Backslash in Namen oder Pfad werden nicht unterstützt.
- **Terminal:** Benötigt `wezterm` (muss installiert sein). Auf Serverebene startet `wezterm start -- ssh <alias>`; bei einem Favoriten oder Ordner wechselt die Shell auf dem Server per `cd` dorthin.
- **Kontextmenü:** Rechtsklick auf Serverzeilen, Favoriten und Ordner öffnet das App-Menü; bei Ordnerzeilen gibt es zusätzlich den Knopf `⋯`. Das Kontextmenü des Browsers erscheint in der App nie.
- **VS-Code-Fenster:** Der erste Klick auf Code in einer App-Sitzung öffnet ohne Rückfrage ein eigenes Fenster über eine Workspace-Datei in `~/.cache/ssh-mounter/`. Jeder weitere Klick bietet »Im ssh-mounter-Fenster ersetzen«, »Zusätzlich ins ssh-mounter-Fenster« und »Neues Fenster« an; der Standard aus den Einstellungen steht vorn, Enter wählt ihn, Escape bricht ab. Remote öffnet immer ein neues Fenster und braucht keinen Mount.
- **Terminal-Mounts:** Im Terminal ein- oder ausgehängte Hosts erscheinen, sobald das Fenster wieder den Fokus bekommt (Alt+Tab oder Klick).
- **Einstellungen:** Im Menü (☰ oben rechts) unter »⚙ Einstellungen« lassen sich die Ansicht (»Zwei Spalten« oder »Liste«), die Button-Darstellung (»Symbol + Text«, »Nur Symbol«, »Nur Text«), das Farbschema (»Wie das System«, »Hell«, »Dunkel« – also auch Dark Mode) und den »Standard beim Öffnen in VS Code« wählen. Die Auswahl wird sofort gespeichert. Bei Fenstern unter 800 px Breite erscheint automatisch die Liste.
- **Eingehängt:** Oben erscheint der Bereich »Eingehängt«, der alle eingehängten Server zusätzlich zu ihrer Gruppe zeigt. Ist nichts eingehängt, fehlt der Bereich.
- **Gruppen zuklappen:** Ein Klick auf den Gruppennamen klappt die Gruppe auf oder zu; der Zustand bleibt gespeichert.
- **Bearbeiten-Modus:** Im Menü schaltet »✎ Bearbeiten« den Bearbeiten-Modus ein (beim Start immer aus; bei unvollständig gelesener SSH-Konfiguration ist der Eintrag deaktiviert und ein aktiver Modus endet). Nur dort erscheinen die Ziehgriffe `⠿`: Server lassen sich innerhalb einer Gruppe sortieren und in eine andere Gruppe oder nach »Ohne Gruppe« ziehen, Gruppen lassen sich untereinander sortieren. Per Tastatur: Griff fokussieren, Leertaste oder Enter nimmt auf, Pfeiltasten verschieben, Tab wechselt in eine andere Liste (z. B. eine leere Gruppe), Leertaste oder Enter legt ab, Escape bricht ab. Im Bearbeiten-Modus sind alle Gruppen aufgeklappt (der gespeicherte Zustand gilt danach wieder), »Ohne Gruppe« steht am Ende und ist immer als Ablageziel sichtbar. Die Reihenfolge wird gespeichert. Gruppen anlegen, umbenennen und löschen geht nur im Bearbeiten-Modus.
- **Aushängen fehlgeschlagen:** Nach einem Fehler erscheint neben der Meldung »↻ Erneut versuchen«. Meldet das Aushängen »belegt«, kommt zusätzlich »Trotzdem lösen« hinzu (verzögertes Lösen, offene Dateien können Daten verlieren).
- **Hinweis bei fehlendem SFTP:** Meldet das Einhängen »remote host has disconnected«, ergänzt die App einen Hinweis; auf OpenWrt hilft die Installation von `openssh-sftp-server`.
- **Entwicklungs-Fixture:** `npm run dev:fixture` startet die App mit einem Wegwerf-Home und einem simulierten Mount; Hinweise dazu erscheinen beim Start. Die Fixture fälscht außerdem `ssh` (der Ordnerbrowser listet das lokale Dateisystem, die Hosts `fehler` und `schluessel` scheitern absichtlich, `ssh -G` geht an das echte ssh), `wezterm`, `code` und `xdg-open` sowie `gio` für SMB (`SSM_GVFS_DIR` zeigt auf einen Wegwerf-Ordner, `SSM_SMB_PROBE=0` überspringt die Port-Prüfung; Host z. B. `nas.test` mit den Freigaben `Filme`, `Meine Fotos`, `Musik`, Passwort `geheim`); der Pfad des Startprotokolls, in dem diese Aufrufe stehen, wird beim Start ausgegeben.
- **SMB-Freigaben:** Über das Menü »＋ SMB-Server« wird ein Server mit Host (Name oder IP) und optional Benutzer und Domain eingetragen. Jeder Server bildet eine eigene Gruppe mit dem Hostnamen als Titel (lokal einklappbar, ↻ »Freigaben laden«, im Bearbeiten-Modus »Entfernen«); seine Freigaben erscheinen wie SSH-Server: in der Spaltenansicht als Zeilen in der linken Liste mit dem Panel rechts (Titel `host / freigabe`, `benutzer@host`, Einhängepunkt, Knöpfe), in der Listenansicht als Zeilen. Eingehängte Freigaben stehen zusätzlich im Bereich »Eingehängt« (als `host / freigabe`). Die Knöpfe sind »Code«, »Dateien« und »Aushängen« bzw. »Einhängen« (über `gio mount`, gvfs); Favoriten, Ordnerbrowser, Remote und Terminal gibt es für SMB nicht.
- **SMB und VS Code:** »Code« öffnet den gvfs-Pfad der eingehängten Freigabe in VS Code, mit der üblichen Rückfrage (ersetzen, zusätzlich oder neues Fenster). Der Zugriff läuft über gvfs und kann bei großen Ordnern langsamer sein als SSHFS.
- **SMB-Anmeldung:** Braucht der Server Zugangsdaten, fragt beim Laden oder Einhängen ein Dialog nach Benutzer, Domain und Passwort. In `~/.config/ssh-mounter/state.json` landen nur Host, Benutzer und Domain, nie das Passwort; es geht ausschließlich über stdin an `gio` und steht nur im Anfragetext der Routen `/api/smb/mount` und `/api/smb/shares`. Ob und wo die Zugangsdaten danach gemerkt werden, verwaltet gvfs (z. B. über den GNOME-Schlüsselbund) selbst; hat der Dateimanager sie bereits gespeichert, fragt die App nicht.
- **SMB-Status:** Der Status stammt aus dem gvfs-Ordner (`$XDG_RUNTIME_DIR/gvfs`, ersatzweise `/run/user/<uid>/gvfs`). Im Dateimanager eingehängte Freigaben erscheinen, sobald das Fenster wieder den Fokus bekommt; Freigabenamen stehen dort kleingeschrieben und werden ohne Beachtung der Groß-/Kleinschreibung zugeordnet. »Entfernen« eines Servers (Bearbeiten-Modus) hängt nichts aus und löscht nichts im Schlüsselbund.
- **SMB-Fehlersuche:** »Server … ist nicht erreichbar.« (`UNREACHABLE`) heißt, dass Port 445 nach 3 Sekunden nicht antwortet. »Anmeldung fehlgeschlagen.« öffnet den Anmeldedialog erneut, ebenso »Anmeldung erforderlich.«. Meldet die App »gio nicht gefunden«, fehlt das Paket `libglib2.0-bin` (liefert `/usr/bin/gio`); fehlt die SMB-Unterstützung, fehlt `gvfs-backends` (enthält `gvfsd-smb`). Bei einer Zeitüberschreitung bricht die App nach 20 Sekunden (Einhängen) bzw. 10 Sekunden (Aushängen) ab. Das Laden der Freigaben besteht aus Erreichbarkeitsprüfung (3 Sekunden), Lesen (10 Sekunden), ggf. Anmeldeschritt (20 Sekunden) und erneutem Lesen (10 Sekunden) und kann daher bis zu etwa 40 Sekunden dauern. Der Anmeldeschritt hinterlässt einen Server-Mount (smb-browse), den die App nicht aushängt; er ist im Dateimanager sichtbar und harmlos. Schlägt das Aushängen fehl, zeigt die App die Meldung von `gio`; ein »Trotzdem lösen« wie bei SSHFS gibt es für SMB nicht.
- **Zweitstart:** Läuft bereits eine Instanz, meldet `bin/ssh-mounter` »ssh-mounter läuft bereits.« und beendet sich. Die Meldung erscheint nur im Terminal; ein zweiter Klick im Anwendungsmenü bleibt ohne sichtbare Wirkung. Beim Schließen des Fensters beendet sich der Server nach spätestens 30 Sekunden Leerlauf.

## Sicherheitsmodell & Hinweise

- **Bedrohungsmodell:** Der lokale Server bindet nur an `127.0.0.1`, prüft bei jeder Anfrage den `Host`-Header, tauscht ein privates Einmal-Token (`~/.cache/ssh-mounter/start.html`, Modus `0600`) gegen ein `HttpOnly; SameSite=Strict`-Cookie und verlangt bei Änderungen `X-SSM: 1` sowie `application/json`. Die App schützt vor fremden Webseiten und vor anderen lokalen Benutzern; gegen Schadcode unter derselben Benutzerkennung beansprucht sie keine Sicherheitsgrenze.
- **Schreiben der SSH-Konfiguration (Restrisiko):** Neue Hosts werden in einer Warteschlange per `ssh -G` geprüft, mit Sicherung (`config.bak-*`, die letzten 5 bleiben) versehen und atomar per `rename` ersetzt. Zwischen der zweiten Inhaltsprüfung und dem `rename` verbleibt ein kurzes Zeitfenster von wenigen Millisekunden gegenüber fremden Schreibzugriffen außerhalb der App.
