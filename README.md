# ssh-mounter

Lokale Oberfläche zum Gruppieren, Einhängen (SSHFS) und Öffnen von SSH-Hosts aus `~/.ssh/config`; zusätzlich lassen sich SMB-Freigaben als CIFS-Kernel-Mounts über einen Root-Helfer ein- und aushängen.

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

### Installation (CIFS)

Für SMB-Freigaben müssen die Pakete `cifs-utils`, `smbclient` und `libsecret-tools` installiert sein. Danach Helfer und sudoers-Regel einrichten:

```bash
sudo bin/install-cifs
```

Das Skript kopiert den Helfer nach `/usr/local/sbin/ssm-cifs` (Eigentümer root:root, Modus 0755) und legt `/etc/sudoers.d/ssm-cifs-<benutzer>` (Modus 0440) mit genau diesen zwei Zeilen an:

```text
Defaults!/usr/local/sbin/ssm-cifs env_reset, !use_pty
<benutzer> ALL=(root) NOPASSWD: /usr/local/sbin/ssm-cifs
```

Vor dem Einrichten prüft das Skript die Datei mit `visudo -cf`. Danach führt es einen Probelauf durch; der Helfer druckt `probe ok` und belegt damit, dass sudo stdin an ihn durchreicht. Mit `bin/install-cifs --check` lässt sich ohne Root-Rechte prüfen, ob die Pakete vorhanden und Helfer und Regel bereits installiert sind.

Die sudoers-Regel erlaubt dem Benutzer nur diesen einen Helfer mit beliebigen Argumenten – die Argumentprüfung übernimmt der Helfer selbst: Er hängt ausschließlich in seinem eigenen, Root-kontrollierten Baum unter `/run/ssm-cifs/mnt/<uid>/…` ein und löst nie einen Pfad aus dem Home des Benutzers auf.

Das Installationsskript läuft als Root aus dem Checkout – deshalb nur aus einem Stand ausführen, dem man vertraut. Nach der Installation hängt nichts mehr vom Checkout ab. Nach einem Update des Helfers `sudo bin/install-cifs` erneut ausführen.

Falls `sudo` systemweit mit `log_input` oder `log_stdin` konfiguriert ist, warnt das Skript ausdrücklich – in diesem Fall würden Passwörter im sudo-Log landen.

## Bedienung & Fehlersuche

- **Einhängen / Aushängen:** Hosts werden unter `~/mnt/<alias>` eingehängt. Der Status stammt aus `/proc/mounts`. Meldet das Aushängen »belegt«, bietet die Oberfläche ein verzögertes Lösen (`fusermount3 -uz`) an.
- **Favoriten:** Pro Server lassen sich Ordner als Favoriten merken (★ im Ordnerbrowser); in der Listenansicht öffnet der Knopf »★ Favoriten« den Ordnerbrowser. Favoriten sind auch bei nicht eingehängtem Server sichtbar und bieten je nach Mount-Zustand die Knöpfe Code, Dateien, Remote und Terminal (Code und Dateien nur bei eingehängtem Server). Einen früher gesetzten Standardpfad gibt es nicht mehr; beim Laden der Zustandsdatei (Start) wird er einmalig in einen Favoriten umgewandelt.
- **Ordnerbrowser:** Lädt erst auf Klick und listet je eine Ebene per SSH (`BatchMode`). Unbekannte Hostschlüssel werden mit `accept-new` übernommen; ein geänderter Schlüssel wird mit klarer Meldung abgelehnt. Es erscheinen höchstens 500 Einträge, versteckte Ordner zuletzt. Ordner mit Backslash in Namen oder Pfad werden nicht unterstützt.
- **Terminal:** Benötigt `wezterm` (muss installiert sein). Auf Serverebene startet `wezterm start -- ssh <alias>`; bei einem Favoriten oder Ordner wechselt die Shell auf dem Server per `cd` dorthin.
- **Kontextmenü:** Rechtsklick auf SSH-Serverzeilen und SMB-Serverzeilen, Favoriten und Ordner öffnet das App-Menü; bei Ordnerzeilen gibt es zusätzlich den Knopf `⋯`. SSH-Serverzeilen und Freigabezeilen bieten »★ Als Favorit setzen/entfernen«, unter »Zuletzt« steht zusätzlich »Aus Verlauf entfernen«. SMB-Serverzeilen haben im Menü nur die Aktion »Passwort…«. Das Kontextmenü des Browsers erscheint in der App nie.
- **VS-Code-Fenster:** Der erste Klick auf Code in einer App-Sitzung öffnet ohne Rückfrage ein eigenes Fenster über eine Workspace-Datei in `~/.cache/ssh-mounter/`. Jeder weitere Klick bietet »Im ssh-mounter-Fenster ersetzen«, »Zusätzlich ins ssh-mounter-Fenster« und »Neues Fenster« an; der Standard aus den Einstellungen steht vorn, Enter wählt ihn, Escape bricht ab. Remote öffnet immer ein neues Fenster und braucht keinen Mount.
- **Terminal-Mounts:** Im Terminal ein- oder ausgehängte Hosts erscheinen, sobald das Fenster wieder den Fokus bekommt (Alt+Tab oder Klick).
- **Einstellungen:** Im Menü (☰ oben rechts) unter »⚙ Einstellungen« lassen sich die Ansicht (»Zwei Spalten« oder »Liste«), die Button-Darstellung (»Symbol + Text«, »Nur Symbol«, »Nur Text«), das Farbschema (»Wie das System«, »Hell«, »Dunkel« – also auch Dark Mode), den »Standard beim Öffnen in VS Code« die »Anzeige im Bereich ›Eingehängt‹« (»Kompakt« oder »Einzeln«, siehe unten) und die Zahl der »Einträge unter ›Zuletzt‹« (5, 10, 15 oder 20; Standard 10) wählen. Die Auswahl wird sofort gespeichert. Bei Fenstern unter 800 px Breite erscheint automatisch die Liste.
- **Eingehängt:** Ganz oben, über Filterfeld und Reiterleiste und durch eine Linie davon abgesetzt, erscheint in allen Reitern der Bereich »Eingehängt«, der alle eingehängten Server zusätzlich zu ihrer Gruppe zeigt. Ist nichts eingehängt, fehlt der Bereich. SMB-Server erscheinen dort je nach Einstellung »Anzeige im Bereich ›Eingehängt‹« (`settings.mountedView`): »Kompakt« (Standard) zeigt einen Eintrag je SMB-Server mit mindestens einer eingehängten Freigabe (z. B. `nashome.local · 2 eingehängt`), »Einzeln« einen Eintrag je eingehängter Freigabe (`nashome.local / Filme`).
- **Gruppen zuklappen:** Ein Klick auf den Gruppennamen klappt die Gruppe auf oder zu; der Zustand bleibt gespeichert.
- **Bearbeiten-Modus:** Im Menü schaltet »✎ Bearbeiten« den Bearbeiten-Modus ein (beim Start immer aus; bei unvollständig gelesener SSH-Konfiguration ist der Eintrag deaktiviert und ein aktiver Modus endet). Nur dort erscheinen im Reiter »Alle« die Ziehgriffe `⠿`: Server lassen sich innerhalb einer Gruppe sortieren und in eine andere Gruppe oder nach »Ohne Gruppe« ziehen, Gruppen lassen sich untereinander sortieren. Per Tastatur: Griff fokussieren, Leertaste oder Enter nimmt auf, Pfeiltasten verschieben, Tab wechselt in eine andere Liste (z. B. eine leere Gruppe), Leertaste oder Enter legt ab, Escape bricht ab. Im Bearbeiten-Modus sind alle Gruppen aufgeklappt (der gespeicherte Zustand gilt danach wieder), »Ohne Gruppe« steht am Ende und ist immer als Ablageziel sichtbar. Die Reihenfolge wird gespeichert. Gruppen anlegen, umbenennen und löschen geht nur im Bearbeiten-Modus.
- **Aushängen fehlgeschlagen:** Nach einem Fehler erscheint neben der Meldung »↻ Erneut versuchen«. Meldet das Aushängen »belegt«, kommt zusätzlich »Trotzdem lösen« hinzu (verzögertes Lösen, offene Dateien können Daten verlieren).
- **Hinweis bei fehlendem SFTP:** Meldet das Einhängen »remote host has disconnected«, ergänzt die App einen Hinweis; auf OpenWrt hilft die Installation von `openssh-sftp-server`.
- **Entwicklungs-Fixture:** `npm run dev:fixture` startet die App mit einem Wegwerf-Home und einem simulierten Mount; Hinweise dazu erscheinen beim Start. Die Fixture fälscht `ssh` (der Ordnerbrowser listet das lokale Dateisystem, die Hosts `fehler` und `schluessel` scheitern absichtlich, `ssh -G` geht an das echte ssh; Host `passwort` erwartet Passwort `geheim` via `password_stdin`), `wezterm`, `code`, `xdg-open` sowie `sudo`, `ssm-cifs` (CIFS-Helfer), `smbclient` (Freigabenliste) und `secret-tool` (Schlüsselbund) für SMB (`SSM_SMB_PROBE=0` überspringt die Port-Prüfung; `nas.test` mit Passwort `geheim`, `gast.test` ohne Passwort, Freigaben je: `Filme`, `Meine Fotos`, `Musik`; Schlüsselbund-Einträge landen in einem Wegwerf-Ordner); der Pfad des Startprotokolls, in dem Starter-Aufrufe stehen, wird beim Start ausgegeben.
- **SMB-Server:** Über das Menü »＋ SMB-Server« wird ein Server mit Host (Name oder IP) und optional Benutzer und Domain eingetragen. Er erscheint wie ein SSH-Server als eine sortierbare Zeile in der Serverliste, erkennbar am Samba-Symbol (stilisierter Ordner (Umriss) mit Netzwerkanschluss); die Zeile hat keinen Einhängen-Knopf, ein grüner Punkt zeigt an, dass mindestens eine seiner Freigaben eingehängt ist. Im Bearbeiten-Modus lässt sich der Server wie ein SSH-Server zwischen Gruppen ziehen.
- **Gruppe »Samba«:** Neue SMB-Server landen in der Standardgruppe »Samba«, die nur sichtbar ist, solange sie Einträge enthält (bestehende Server wurden beim ersten Laden nach dem Update einmalig dorthin verschoben). Eine leere Gruppe »Samba« ist unsichtbar; das gilt auch für eine von Hand angelegte Gruppe gleichen Namens, solange sie leer ist.
- **SMB-Panel:** Der Server öffnet ein Panel (Spaltenansicht: rechts; Listenansicht: ausklappbar unter der Zeile über »Freigaben«) mit Titel samt Symbol, `benutzer@host` und im Bearbeiten-Modus »Server entfernen«. Der Abschnitt »Favoriten« enthält nur gemerkte Freigaben; darunter zeigt der Abschnitt »Eingehängt« (nur sichtbar, wenn etwas eingehängt ist) eingehängte Freigaben ohne Favorit mit ihrem Einhängepunkt (»Eingehängt unter …«); der Abschnitt »Freigaben« (mit dem Knopf ↻ »Freigaben laden« neben der Überschrift; das Aufklappen lädt die Liste, solange sie noch nie geladen wurde, auch wenn schon eine Freigabe eingehängt ist) ist der Browser mit allen übrigen Freigaben des Servers (weder Favorit noch eingehängt), in dem ☆/★ eine Freigabe als Favorit merkt (es sind dieselben Favoriten wie im Reiter »Favoriten«) und je Freigabe Status und die Knöpfe »Einhängen«, »Code«, »Dateien« und »Aushängen« stehen. Der Browser ist nur dann standardmäßig offen, wenn der Server keine Favoriten hat und nichts eingehängt ist. Remote und Terminal gibt es für SMB nicht.
- **SMB-Freigaben laden:** Die Freigaben werden beim Hinzufügen des Servers geladen. Wählt man später einen Server ohne Favoriten und ohne eingehängte Freigaben, lädt die App sie bei jedem Auswählen bzw. Öffnen still nach, solange die Freigabenliste noch nie geladen wurde (ohne Anmeldedialog; fehlt die Anmeldung, erscheint der Hinweis »Anmeldung nötig – mit ↻ laden.«). Freigaben listet die App mit `smbclient -L -g`. Favoriten (Liste `pinned`), Verlauf (Liste `recent`) sowie Gruppe und Reihenfolge stehen in `~/.config/ssh-mounter/state.json`.
- **SMB-Mountpunkt:** Eingehängte Freigaben liegen als CIFS-Kernel-Mounts unter `/run/ssm-cifs/mnt/<uid>/<host>/<freigabe>` – Root-eigene Verzeichnisse, die der Helfer anlegt und prüft. Zusätzlich legt die App einen Symlink `~/mnt/<host>-<freigabe>` an; den zeigt die Oberfläche an, und »Dateien« sowie »Code« öffnen ihn. Ist der Name bereits durch eine Datei, einen Ordner oder einen fremden Symlink belegt, bleibt der Mount trotzdem nutzbar – die App zeigt dann den echten CIFS-Pfad statt des Symlinks. Die Mount-Optionen sind `uid` und `gid` des Benutzers, `forceuid,forcegid,file_mode=0600,dir_mode=0700,nounix,soft,nosuid,nodev,iocharset=utf8`; bewusst ohne `noexec`, damit Skripte auf der Freigabe ausgeführt werden können. Die Option `soft` sorgt dafür, dass ein NAS im Standby Prozesse nicht dauerhaft blockiert; Dateioperationen laufen in diesem Fall mit einem Fehler ab, statt endlos zu warten.
- **SMB und VS Code:** »Code« öffnet den Symlink `~/mnt/<host>-<freigabe>` (bzw. den echten CIFS-Pfad) in VS Code – mit der üblichen Rückfrage (ersetzen, zusätzlich oder neues Fenster). Als Kernel-Dateisystem verhält sich der Mount wie ein lokales Laufwerk; Programme, die Dateien gleichzeitig zum Lesen und Schreiben öffnen (etwa jDownloader), funktionieren ebenfalls.
- **SMB-Status:** Der Status stammt aus `/proc/mounts`; nur CIFS-Mounts der App unter `/run/ssm-cifs/mnt/<uid>/…` werden berücksichtigt. Freigaben, die über den Dateimanager (gvfs) eingehängt wurden, erscheinen nicht mehr. Schlägt das Aushängen fehl und meldet die App »belegt«, erscheint auch für SMB-Freigaben »Trotzdem lösen« (verzögertes Lösen, offene Dateien können Daten verlieren).
- **SMB-Fehlersuche:** »CIFS-Helfer nicht eingerichtet« (`NOT_INSTALLED`) bedeutet, dass `sudo bin/install-cifs` noch nicht ausgeführt wurde oder der Helfer danach nicht mehr unter `/usr/local/sbin/ssm-cifs` liegt. `mount error(13)` bedeutet, dass die Zugangsdaten abgelehnt wurden – Passwort, Benutzer oder Domain stimmen nicht. Lautet der Fehler `… vermutlich spricht der Server nur SMB1`, lässt er sich oft durch Aktivieren von SMB2/3 auf dem Server beheben. `BUSY` bedeutet, dass noch offene Dateien oder Prozesse auf die Freigabe zugreifen – »Trotzdem lösen« trennt den Mount trotzdem. Zeitgrenzen: Der Helfer wartet beim Einhängen 18 Sekunden und beim Aushängen 8 Sekunden; die App bricht nach 25 Sekunden (Einhängen) bzw. 15 Sekunden (Aushängen) ab; das Laden der Freigabeliste hat ebenfalls eine Grenze von 15 Sekunden.
- **Zweitstart:** Läuft bereits eine Instanz, meldet `bin/ssh-mounter` »ssh-mounter läuft bereits.« und beendet sich. Die Meldung erscheint nur im Terminal; ein zweiter Klick im Anwendungsmenü bleibt ohne sichtbare Wirkung. Beim Schließen des Fensters beendet sich der Server nach spätestens 30 Sekunden Leerlauf.
- **Umstieg von gvfs:** Freigaben, die noch über den Dateimanager (gvfs) eingehängt sind, erscheinen in der App nicht mehr und müssen im Dateimanager ausgehängt werden. Bestehende Symlinks unter `~/mnt` ersetzt die App nur dann automatisch, wenn sie auf den eigenen CIFS-Baum zeigen; Ordner, Dateien und fremde Symlinks lässt sie unverändert. Nach einem Update des Helfers `sudo bin/install-cifs` erneut ausführen.

### Reiter und Filter

Über der Serverliste (Spaltenansicht: linke Spalte), unterhalb des Bereichs »Eingehängt«, stehen ein Filterfeld und die Reiter »★ Favoriten«, »⟲ Zuletzt« und »Alle«. Die Reiter lassen sich per Klick oder – bei fokussiertem Reiter – mit den Pfeiltasten links/rechts wechseln. Ein ausdrücklich gewählter Reiter wird im Browser gemerkt (`localStorage`); solange noch keiner gewählt wurde, startet die App mit »Favoriten«, wenn es Favoriten gibt, sonst mit »Alle«. Die Auswahl rechts bleibt beim Reiterwechsel erhalten.

- **Favoriten:** SSH-Server und SMB-Freigaben, die im rechten Panel mit ☆ oder per Rechtsklick (»★ Als Favorit setzen«) gemerkt wurden, in frei wählbarer Reihenfolge. Die Ziehgriffe `⠿` sind immer sichtbar; Sortieren braucht keinen Bearbeiten-Modus und funktioniert auch bei unvollständig gelesener SSH-Konfiguration. Per Tastatur wie im Bearbeiten-Modus: Griff fokussieren, Leertaste oder Enter nimmt auf, Pfeiltasten verschieben, Leertaste oder Enter legt ab, Escape bricht ab. Die Reihenfolge steht in `pinned` in `~/.config/ssh-mounter/state.json`. Beim ersten Start nach dem Update werden bisherige Freigabe-Favoriten einmalig nach `pinned` übernommen; ältere Versionen der App kennen `pinned` und `recent` nicht.
- **Zuletzt:** Die zuletzt über die App eingehängten Server und Freigaben, neueste zuerst; der Zeitpunkt erscheint als Tooltip. Einhängen im Terminal oder im Dateimanager landet nicht im Verlauf. Die Länge wählt die Einstellung »Einträge unter ›Zuletzt‹« (5, 10, 15 oder 20). Einzelne Einträge entfernt der Rechtsklick »Aus Verlauf entfernen«, alle der Knopf »Verlauf leeren« unter der Liste.
- **Alle:** Die bisherige Serverliste mit Gruppen, Zuklappen und Bearbeiten-Modus. Wer im Menü »✎ Bearbeiten« einschaltet, landet automatisch auf diesem Reiter (die Wahl wird nicht gemerkt); danach lässt sich weiterhin frei zwischen den Reitern wechseln.
- **Filter:** Das Feld »Filtern…« filtert bei jeder Eingabe den offenen Reiter (Teilwort, ohne Beachtung der Groß-/Kleinschreibung, über SSH-Alias, HostName und Benutzer bzw. SMB-Host und Freigabename). Unter »Alle« bleiben nur Gruppen mit Treffern, während der Suche aufgeklappt (der gespeicherte Klappzustand ändert sich nicht); ein SMB-Server passt auch über den Namen einer bekannten Freigabe. Der Bereich »Eingehängt« wird nicht gefiltert. Der Suchbegriff bleibt beim Reiterwechsel stehen, wird aber nicht gespeichert; Escape im Feld leert es. Während ein Filter aktiv ist, lässt sich nichts sortieren: Die Ziehgriffe der Favoriten sind ausgeblendet, und ein eingeschalteter Bearbeiten-Modus wirkt unter »Alle« erst wieder, wenn das Feld leer ist.

## Dauerhafte Mounts

Ausgewählte SSH-Hosts und SMB-Freigaben hängt die App bei jeder Anmeldung automatisch ein.

- **Schalten:** Im Kontextmenü eines Eintrags »⚓ Dauerhaft einhängen« bzw. »⚓ Nicht mehr dauerhaft« oder der Knopf ⚓ im rechten Panel. Dauerhafte Einträge tragen in den Listen ein ⚓ als Kennzeichen. Das automatische Einhängen bei der Anmeldung landet nicht unter »Zuletzt«; ein von Hand (auch beim Einschalten) eingehängter Eintrag schon.
- **Einschalten hängt sofort ein:** Ist der Eintrag noch nicht eingehängt, wird er beim Einschalten direkt eingehängt. **Ausschalten hängt nicht aus** – ein bestehender Mount bleibt bis zum manuellen Aushängen bestehen.
- **Einhängen bei der Anmeldung:** Das übernimmt der Benutzerdienst `ssh-mounter-automount.service`. Die App richtet ihn selbst ein, sobald der erste Eintrag dauerhaft markiert wird, und aktualisiert ihn bei Bedarf; ein Eingriff in `~/.config/systemd/user` ist nicht nötig. Der Dienst bleibt nach dem Lauf als »active (exited)« stehen – das ist gewollt, denn die `sshfs`-Prozesse der SSH-Mounts laufen in seiner Steuergruppe und würden sonst beim Dienstende beendet. Stoppen oder Neustarten des Dienstes hängt deshalb die SSH-Mounts aus; zum erneuten Ausführen dient `systemctl --user restart ssh-mounter-automount`. Schlägt ein Eintrag vorübergehend fehl (etwa weil das Netzwerk noch fehlt), hängt der Dienst in Abständen von 20 Sekunden erneut ein – nach etwa 5 Minuten (grob 15 Versuche) gibt er auf und meldet die offenen Einträge einzeln. Das Startlimit von systemd (20 Starts in 10 Minuten) greift nur, wenn Läufe gar nicht erst bis dahin kommen, etwa weil node fehlt.
- **Benachrichtigung:** Dauerhafte Fehler (etwa ein abgelehntes Passwort) und Fehler nach Ablauf der 5 Minuten meldet der Dienst als Desktop-Benachrichtigung, je Eintrag höchstens einmal je Sitzung. Nach Ablauf der 5 Minuten endet der Lauf ohne Fehlercode und ohne Sammelhinweis. Der Sammelhinweis (»Nicht alle dauerhaften Mounts konnten eingehängt werden …«) erscheint nur, wenn das Startlimit greift – dann anstelle der Einzelmeldungen.
- **Prüfen:** `systemctl --user status ssh-mounter-automount` zeigt den Zustand, `journalctl --user -u ssh-mounter-automount` das Protokoll der Läufe.
- **Voraussetzungen:** Passwörter müssen im Schlüsselbund gespeichert sein (der Login-Dialog erzwingt das beim Einschalten), der SSH-Host-Schlüssel muss bereits bekannt sein, und für Benachrichtigungen wird `notify-send` aus dem Paket `libnotify-bin` gebraucht – fehlt es, bleibt es bei der Protokollzeile.
- **Projekt verschoben:** Der Dienst enthält den absoluten Pfad zum Projekt. Wurde das Verzeichnis verschoben, die App einmal starten – sie schreibt den Dienst dann neu.

## Passwörter

Passwörter für SMB-Freigaben und SSH-Hosts (ohne hinterlegten Schlüssel) speichert die App im GNOME-Schlüsselbund. In `~/.config/ssh-mounter/state.json` steht je Host und Server nur ein boolesches Merkzeichen (im Feld `passwords`), das anzeigt, ob ein Passwort gespeichert ist – nie das Passwort selbst.

Im Seahorse-Schlüsselbundbetrachter sind die Einträge unter dem Label `ssh-mounter: SMB <host>` bzw. `ssh-mounter: SSH <alias>` zu finden; das Attribut `application=ssh-mounter` erlaubt eine gezielte Suche.

Beim Einhängen oder Laden der Freigabeliste erscheint der Anmeldedialog mit dem Häkchen »Im Schlüsselbund speichern«, das standardmäßig gesetzt ist. Ist das Häkchen gesetzt, speichert die App das Passwort nach erfolgreichem Anmelden im Schlüsselbund und setzt das Merkzeichen. Beim nächsten Einhängen liest sie das Passwort still aus dem Schlüsselbund, ohne einen Dialog zu öffnen.

Über die Aktion »Passwort…« – für SSH-Hosts und SMB-Server im Kontextmenü und im Panel verfügbar – lässt sich ein Passwort speichern, ändern oder entfernen, ohne eine Freigabe ein- oder aushängen zu müssen. Ist kein Passwort gespeichert, verbindet sich die App als Gast. Ein Passwort erfordert immer einen Benutzernamen; ein Passwort ohne Benutzernamen wird abgelehnt.

**SSH-Passwörter:** Das gespeicherte Passwort dient ausschließlich `sshfs` (Einhängen); für das Terminal, VS-Code-Remote und den Ordnerbrowser fragt `ssh` weiterhin selbst. Keyboard-Interactive-Authentifizierung mit mehreren Schritten (z. B. MFA) wird nicht unterstützt. Der Host-Schlüssel muss bereits bekannt sein – einmal im Terminal `ssh <alias>` ausführen und bestätigen. Beim Passwort-Einhängen verwendet die App `StrictHostKeyChecking=yes`; ein unbekannter Host-Schlüssel führt zur Meldung »Host-Schlüssel unbekannt – einmal im Terminal per `ssh <alias>` verbinden und bestätigen.«

**Fehlermeldungen:** »Gespeichertes Passwort wurde abgelehnt.« bedeutet, dass das Passwort im Schlüsselbund veraltet ist – über »Passwort…« ein neues eingeben. »Schlüsselbund nicht erreichbar.« erscheint, wenn `secret-tool` fehlt (Paket `libsecret-tools`) oder der Schlüsselbund gesperrt ist; die App öffnet dann den Anmeldedialog, damit das Passwort manuell eingegeben werden kann.

»Server entfernen« (Bearbeiten-Modus) löscht auch den Schlüsselbund-Eintrag des Servers. Fehlt das Paket `libsecret-tools`, kann die App keine Passwörter im Schlüsselbund speichern und zeigt beim Einhängen »Schlüsselbund nicht erreichbar.«, wenn ein Merkzeichen gesetzt ist; ansonsten verbindet sie sich als Gast.

## Sicherheitsmodell & Hinweise

- **Bedrohungsmodell:** Der lokale Server bindet nur an `127.0.0.1`, prüft bei jeder Anfrage den `Host`-Header, tauscht ein privates Einmal-Token (`~/.cache/ssh-mounter/start.html`, Modus `0600`) gegen ein `HttpOnly; SameSite=Strict`-Cookie und verlangt bei Änderungen `X-SSM: 1` sowie `application/json`. Die App schützt vor fremden Webseiten und vor anderen lokalen Benutzern; gegen Schadcode unter derselben Benutzerkennung beansprucht sie keine Sicherheitsgrenze.
- **Schreiben der SSH-Konfiguration (Restrisiko):** Neue Hosts werden in einer Warteschlange per `ssh -G` geprüft, mit Sicherung (`config.bak-*`, die letzten 5 bleiben) versehen und atomar per `rename` ersetzt. Zwischen der zweiten Inhaltsprüfung und dem `rename` verbleibt ein kurzes Zeitfenster von wenigen Millisekunden gegenüber fremden Schreibzugriffen außerhalb der App.
