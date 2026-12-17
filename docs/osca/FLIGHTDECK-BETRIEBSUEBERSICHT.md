# Betriebsübersicht im Flight Deck

SYS enthält oberhalb der vorhandenen Anzeigen einen Satz aufklappbarer Karten. Der Direktlink ist `/cockpit#betrieb`. Der bestehende Mobile-Server liefert einen separaten GET/HEAD-Endpunkt `/api/cockpit/operations`. Langsame Host-Abfragen und API-Fehler verändern weder den SSE-Rahmen noch Usage, Ledger, Modellbestand, Recorder, Widget oder Neo-HID. Die Schnittstelle erbt die bestehenden Bindings und Host-Prüfungen des Flight Decks. Sie liefert den Abgleich von Volume-Identität und Docker-Disk mit den Sollwerten. Die Volume-UUID und der Docker-Diskpfad bleiben serverseitig. Vor Freigabe den berechtigten Benutzerkreis und das bereits aktivierte private LAN-Binding prüfen.

## Quellen und Grenzen

| Karte | Quelle und Bedeutung |
| --- | --- |
| OSCA-DATA | Mounttabelle, diskutil, plutil und df für Gerätezuordnung, UUID, Entsperrung und Kapazität. Keine Kapazitätsableitung aus einem Fallback-Dateisystem. Warnung bei weniger als 15 % frei, kritisch unter 5 %. |
| Docker Desktop | DataFolder aus den lokalen Desktop-Einstellungen, Open-File-Nachweis für die Soll-Disk und read-only `docker ps -a` über den lokalen Desktop-Socket. Nur die bekannten logischen Servicenamen und aggregierte Zahlen, keine fremden Containernamen oder rohe CLI-Antworten. Belegte Edge-Ausnahme und REST ohne Healthcheck einzeln sichtbar. |
| Hermes | Datierte Gateway-Zustandsdatei, Prozessabfrage und vorhandener Socket. Sechs freigegebene Profilnamen als Soll, keine Nachrichten, Konten, Nutzer- oder Sitzungsdaten. Statusdatei älter als 2 min ist veraltet. |
| Strata | Wiederverwendete Ergebnisse der vorhandenen lokalen Metrikabfrage. Keine zusätzliche Netzabfrage. Geladen, entladen, fehlt und veraltet getrennt. Nur lokale Ports und kurze technische Modellkennungen. |
| Sicherungen | Beobachter-Quittung oder der verifizierte historische NAS-Beleg vom 17.12.2026 01:42:13 MEZ. Das Alter bezieht sich auf die dokumentierte Exportgeneration, nicht auf den NAS-Abfragezeitpunkt. Warnung ab 16 h, kritisch ab 24 h oder bei belegtem Ziel-/Prüfsummenfehler. Keine Live-NAS-Aussage aus einem historischen Beleg. |
| Wiederherstellung | Beobachter-Quittung oder datierter Teilrestore vom 16.12.2026. Volle Ausführung ist separat von Datenbank-/Storage-Teilprüfung gekennzeichnet. Ein voller Nachweis älter als 92 Tage ist veraltet. |
| Startprüfung | Passive Ableitung aus Mount-/Diskmessung sowie optional aus einer frischen Freigabequittung. Ohne diese kein grüner Produktionsfreigabestatus. Ein aktuell belegter Blocker hat Vorrang. Das Flight Deck startet keine Dienste und öffnet keine Schreibzugriffe. |

## Quittungen eines später freigegebenen Beobachters

Fester hostlokaler Ordner `~/Library/Application Support/OSCA-Gate/evidence`. Drei optionale JSON-Dateien vom freigegebenen Betreiberprozess atomar veröffentlichen. Bis zur unabhängigen Abnahme keine Dateien produktiv anlegen. Nur reguläre Dateien bis 64 KiB, kein Symlink als letzte Pfadkomponente. Zugriffsrechte auf Betreiber und Flight-Deck-Dienstkonto beschränken.

- `backup.json` mit `checkedAt` und `generationAt` (ISO-Zeitstempel), `checksum` (`verified | failed | unverified`) und optional `targetReachable` (Boolean).
- `restore.json` mit `checkedAt` (ISO-Zeitstempel oder Datum), `scope` (`database | application`) und `result` (`passed | failed`).
- `start.json` mit `checkedAt` (ISO-Zeitstempel), `gate` (`ready | blocked | unknown`) und `approved` (Boolean). Ablauf nach 2 min. Der Beobachter darf `approved: true` nur aus einem tatsächlichen Betriebsfreigabeverfahren ableiten.

Fehlende Quittungen haben dokumentierte historische Fallbacks für Backup/Restore. Vorhandene ungültige Dateien werden als Messfehler behandelt. Keine Dateien oder Einstellungen werden durch die Oberfläche geschrieben.

## Last und Vorschau

Die Operations-Route rechnet beim ersten sichtbaren SYS-Abruf an. Polling alle 15 s, bei erster ausstehender Messung kurz danach. Ein gemeinsamer Cache gilt für bestehende Listener, Leseproben frühestens alle 60 s und nur auf Nachfrage. Historische bzw. live gemessene Werte behalten ihren jeweiligen Quellzeitpunkt. Nach Probeversagen ist ein vorhandener Wert ausdrücklich veraltet. Parallele Abrufe führen nicht zu doppelten Hostproben. Jedes Host-Lesebudget ist begrenzt; eine in einem Kernel-I/O blockierte Dateiprüfung wird pro Quelle nicht parallel wiederholt. Neuer Hintergrundtimer am Server, neuer LaunchAgent und zusätzlicher Hintergrunddienst sind nicht erforderlich.

Nach `npm run build` lässt sich mit `node dist/scripts/osca-operations-preview.js 19464 normal` eine rein synthetische Loopback-Vorschau aufrufen. Das optionale zweite Argument `mixed` zeigt den Ausfallzustand. Die Vorschau startet die echten Cockpit-Kollektoren nicht und schreibt keine bestehende Historie. Tests mit `npm run check`. Kein Deployment in diesem Änderungspaket.
