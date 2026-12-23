# Flight Deck im Neo-Cockpit

Betriebsdokumentation zum produktiven Ledger-Anschluss rc.68/R1, zur digitalen Live-Anzeige und zum dynamischen Token-Verlauf.

## Agenten im Flight Deck · 23.12.2026
Die Kopfzeile zeigt Claude, Codex, AGY, Hermes, Orca und Pi getrennt. Auf schmalen Bildschirmen stehen drei Kacheln je Reihe.
- **Claude BG · PI** zeigt einen Pi-Prozess aus dem Claude-Prozessbaum oder dessen temporärem Arbeitsbereich. Claude kann dabei selbst auf Eingaben warten.
- **Pi** zählt auch Prozesse außerhalb von Orca. OPEN bedeutet geöffnet. WORKING beruht auf aktueller Orca-Terminalausgabe oder einem zuordenbaren Modellaufruf. Die Anzeige nimmt den höheren der beiden Zähler, um Doppelzählungen zu vermeiden.
- **Orca** zeigt aktive und verbundene Terminals. 0/4 ist mit einem separat laufenden Pi vereinbar.
- **Hermes** zeigt CRON für geplante Aufrufe, DIREKT für Desktop oder CLI und GEMISCHT bei Überschneidung. Ohne eindeutige Herkunft bleibt WORKING. Die Erkennung nutzt das Hauptprofil.
- **Modelle** zeigen bei aktiver Verarbeitung die vermutete Zuordnung, etwa Claude → Pi. Grundlage sind lokale Verbindungen und Prozessdaten. Bei mehreren erkannten Auftraggebern bleibt das Feld leer. Eine offene Verbindung kann eine Anfrage überdauern.

Der mobile Dienst liest alle zwei Sekunden lokale Prozessnamen, Node-Prozesstitel, Pi-Arbeitsverzeichnisse, TCP-Verbindungen und das Ende des Hermes-Agentenlogs. Er überträgt ausschließlich zusammengefasste Zähler, Zustände und feste Bezeichnungen. Die Erkennung umfasst Inkling (11435), Strata (18080/18081) und Ollama (11434 mit einem geladenen Modell). Zeitgrenze für offene Hermes-Turns zehn Minuten. Ausgefallene Quellen und kurze Anfragen können Lücken verursachen.

Produktivrevision `92a6dd47`. Rückweg über die gesicherte Version `~/.local/share/osca-neo-mobile/dist.before-pi-20261223` und Neustart von `de.osca.neo-mobile`. Sensorprogramm unverändert. 206 Tests bestanden. Chrome-Prüfung bei 320, 375, 390, 430, 768 und 1440 Pixeln.

### Scriptable-Widget · 23.12.2026

Das Widget zeigt eine Momentaufnahme. Scriptable bittet nach fünf Minuten um Aktualisierung, den tatsächlichen Zeitpunkt bestimmt iOS. Die Lampen stehen in der Reihenfolge C (Claude), X (Codex), A (AGY), H (Hermes), O (Orca), P (Pi) und L (LLM). ● bedeutet aktiv, ○ inaktiv und ? unbekannt.

Kompakte Ansichten zeigen C BG→P für Claude mit Pi im Hintergrund und H CRON für einen geplanten Hermes-Aufruf. Die mittlere und große Ansicht ergänzen die verfügbare Modellzuordnung. Das runde Widget bleibt ein Messinstrument. Für die Rate hat ein schreibendes Modell Vorrang vor einem lesenden.

Der lokale Scriptable-iCloud-Stand von OSCA.js und der Download unter `/widget.js` stammen aus demselben Generator. Die Serveradresse bleibt gerätespezifisch. Der Download ist über `/widget` am privaten Zugang verfügbar. Rückweg über `~/.local/share/osca-neo-mobile/widget-before-20261223`. Insgesamt 212 Tests bestanden, davon sechs neue Tests mit simulierter Scriptable-Umgebung. Die Anzeige auf einem physischen iPhone wurde nicht geprüft.

## Digitale Live-Anzeige und Modellbestand

Das Cockpit fragt die lokalen Strata-Endpunkte getrennt ab. Die Live-Tabelle führt Qwen3.8 und Qwen4 pro beobachtetem Dienst separat, auch wenn ein Modell entladen ist. Ein fehlender Messwert steht als Strich. Abfragen lösen keine Inferenz aus. Bei mehreren geladenen Ollama-Modellen bleiben die nicht eindeutig zuordenbaren Raten offen.

Der Modellbestand nutzt den CORE-Index und die Modellfreigaben des installierten Kits. Die Anzeige trennt dokumentiertes Maximum, empfohlenen Kontext, Antwortreserve, Client-Limit und den live gemeldeten Server- oder Slotwert. Sie gruppiert Ollama-Aliase nach Gewichtsbestand. Die Daten werden einmal pro Minute aktualisiert.

- `OSCA_STRATA_MODEL_PORTS` kann weitere lokale Strata-Ports als kommagetrennte Liste registrieren. Die Vorgabe enthält den Qwen4-Port 18081.
- `OSCA_MODEL_CATALOG_KIT` kann auf ein neueres Kit-Paket mit CORE-Index und Modellprofilen zeigen. Die Vorgabe ist das Qwen4-Paket rc.69.
- Die offizielle Ledger-Summe und die Anzeige des Abgleichs im SYS-Panel bleiben erhalten.

## Token-Verlauf und Modellaufnahme

Der Flight Recorder summiert pro Sekunde die gemessenen Ein- und Ausgaberaten der beobachteten Instanzen getrennt. Eine neue Instanz mit Live-Telemetrie fließt ohne Anpassung am Graphen ein. Bei Strata muss ihr lokaler Metrik-Port in der Konfiguration erfasst sein. Die Modelltabelle zeigt weiterhin die Rate je Instanz. Bekannter Leerlauf erscheint als null. Fehlt bei aktiven Instanzen die Messung für eine Richtung vollständig, bleibt eine Lücke. Sind nur einzelne aktive Instanzen messbar, entspricht der Graph der Summe der verfügbaren Raten.

Die Datenbankstruktur bleibt kompatibel. Bereits gespeicherte Verlaufspunkte enthalten die damals gemessenen Werte und werden nicht rückwirkend umgerechnet. Der Verlauf zeigt Durchsatz. Abgeschlossene Anfragen und Tokenmengen stammen aus dem separaten Token Ledger. Eine historische Zuordnung zu Modell und Lauf setzt passende Nachweise voraus.

Bei der Aufnahme eines Modells eine kurze echte Anfrage beobachten. Modellkennung, Wechsel in den aktiven Zustand, Zeilenrate und Ausschlag im Token-Graphen prüfen. Die einsekündige Recorder-Abtastung kann sehr kurze Vorgänge verpassen. Ein beobachteter Peak ist ein Nachweis für die Anzeige, keine umfassende Leistungsbewertung.

## 1. Vergleich ohne Ollama-Daten bleibt „nicht vergleichbar" (Betriebsregel)

Die offizielle Gesamtsumme des Token-Ledgers umfasst `ollama`, `strata` und `inkling`.
`GET /api/tokens` liefert diese Summe ohne Aufschlüsselung nach Quelle. Das Cockpit
deklariert dafür alle drei Quellen. Die Flight-Deck-Lokalseite liest
die Journals von `inkling` und `strata`; die Ollama-Nutzung liegt nur als Archiv vor und wird
vom Ledger-Parser ausgewertet, lokal aber nicht eingelesen. Deshalb ist der erwartete
Regelzustand:

> Abgleich „nicht vergleichbar“ mit Hinweis auf das fehlende Zeitfenster für Ollama.

Das ist **kein Fehler** und darf nicht durch Ersatzsummen oder Quellannahmen „grün" gemacht
werden. Ein „stimmt" kann es erst geben, wenn (a) alle drei Quellen mit je identischem
Zeitfenster vor der Prüfung deklariert sind und (b) die Summen exakt übereinstimmen.
Solange Ollama lokal nicht gelesen wird, ist „stimmt" strukturell nicht erreichbar — und
soll es laut Abnahme auch nicht sein.

## 2. Zahlen, die sichtbar bleiben

- **Offizielle Summe** kommt ausschließlich aus `GET /api/tokens` (`ranges.total`). Fehlt sie,
  heißt es „nicht verfügbar" — niemals eine Ersatzsumme aus Journalzeilen bilden.
- **Lokal gelesen** ist die Anzahl gültiger Journalzeilen der gelesenen Quellen im Datenordner
  (`inkling-usage.jsonl`, `strata-usage.jsonl`), aktuell **ohne Zeitfilter** (der Bestand seit
  Ledger-Init). Sie ist eine Zählgröße, keine zweite Summe.
- **Abrufzeit und letzter Einlauf** sind getrennt; das Zeitfenster endet am letzten Einlauf.
- Bei `last_error` des Ledgers: Vergleich gesperrt, beide Zahlen bleiben sichtbar.

## 3. Lesender Zugang nur

Zugriff ausschließlich über `GET http://127.0.0.1:9466/api/tokens` (serverseitig im
Cockpit-Hub). Die Ledger-CLI (`osca-token-ledger anrechnen|import-archiv|init`) schreibt und
darf vom Cockpit nie aufgerufen werden. Ollama-Archive werden bewusst nicht lokal geparst —
maßgeblich bleibt der Parser des Ledger-Dienstes.

## 4. Dauer der Ladezeit

Der Lader liest die Journals vollständig (~1,1 MB Stand 08.12.2026) und läuft async.
Bei starkem Wachstum: auf Tail-Lesen umstellen (Nachlauf, eigene Nacharbeit).

## 5. Einbau und Prüfung

1. Installierte Distribution und LaunchAgent-Plist sichern und ihre Prüfsummen erfassen. Das geprüfte `dist/` mit `rsync -a` übernehmen. Der Sensor `dist/bin/osca-sensors` muss ausführbar bleiben. `node_modules` liegen außerhalb von `dist/`.
2. Falls der Ledger-Datenpfad geändert werden muss, ausschließlich `OSCA_LEDGER_DATA` in der installierten Plist ergänzen oder setzen. Die übrigen Werte wie LAN-Interface, Port und Neo-Upstream erhalten. Die Datei mit `plutil -lint` prüfen.
3. Bei unveränderter Plist im freigegebenen Fenster den Cockpit-Agenten mit `launchctl kickstart -k gui/$(id -u)/de.osca.neo-mobile` neu starten. Bei geänderter Plist den Agenten im Benutzerkontext mit `launchctl bootout gui/$(id -u)/de.osca.neo-mobile` ausladen und mit `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/de.osca.neo-mobile.plist` neu laden. `launchctl print` bestätigt anschließend die wirksame Umgebung. Ein `kickstart` allein liest die Plist nicht neu ein.
4. `/cockpit`, `/api/cockpit`, Sensorwerte und die neue Seitenrevision prüfen. Im SYS-Panel muss bei gültigem `/api/cockpit` die Ledger-Karte auch bei einem `/api/mobile`-Ausfall zusammen mit „NEO OFFLINE“ sichtbar bleiben. Diesen Ausfall in einer Prüfinstanz erzeugen. Das Verhalten deckt `test/flightdeck-sys-panel.test.ts` ab.

## 6. Rückweg

Die gesicherte Distribution zurückspielen und die Prüfsummen sowie die Ausführungsrechte des Sensors kontrollieren. Wurde die Plist geändert, auch sie wiederherstellen und den Agenten mit `bootout` und `bootstrap` neu laden. Bei unveränderter Plist genügt `kickstart -k`. Anschließend Cockpit-Revision, wirksame Umgebung, Sensorik und Seitenzugriff kontrollieren. Der Rückweg betrifft den Cockpit-Agenten. Aufgezeichnete Messwerte bleiben in der Recorder-Datenbank erhalten.

### Bildgenerierung mit Ming

Neo Mobile liest `http://127.0.0.1:18090/health` einmal pro Sekunde. Die URL lässt sich mit `OSCA_MING_HEALTH_URL` konfigurieren. Die Anzeige zeigt „Bereit“, „Generiert“ oder „Offline“ sowie erfolgreiche Bilder seit Dienststart und die Dauer der letzten erfolgreichen Inferenz. Der Zähler beginnt nach einem Ming-Neustart bei null. Ming hat keine Tokenrate und fügt dem Token Ledger und dem Token-Graphen keine Werte hinzu.
