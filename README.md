# Reifentest-Daten

Testdatenbank für die App **Reifentest-Vergleich** (Reifenservice Karl Heinz Eisele).
Die Apps (Android, Windows, Web) laden `tests.json` beim Start von
`https://raw.githubusercontent.com/Meisele24/reifentest-daten/main/tests.json`
und übernehmen sie, wenn `version` neuer ist als ihr eingebauter Stand.
Dafür muss das Repository **öffentlich** sein (es enthält nur Testergebnisse).

## Format
```json
{"version":"JJJJ-MM-TT","updated":"JJJJ-MM-TT","tests":[
 {"src":"ADAC","year":2026,"season":"S","size":"225/50 R17","spec":"91V","url":"https://...",
  "rows":[["Marke","Modell",1.9,163]]}
]}
```
- `season`: S = Sommer, W = Winter, G = Ganzjahr
- `rows`: [Marke, Modell, Note (Schulnote, kleiner = besser), Preis in € je Reifen oder null, optional Urteil 1-5]
- Reihenfolge der rows = Platzierung im Test, erster Eintrag = Testsieger
- `spec` (optional): getestete Ausführung, z.B. "91V"
- Markennamen einheitlich schreiben (z.B. "Nokian Tyres", "BFGoodrich", "Esa+Tecar"), damit Modelle über Tests hinweg zusammengeführt werden.

## Aktualisieren
Neuen Test als Objekt in `tests` ergänzen, `version` und `updated` auf das heutige Datum setzen.
Nur vollständige, veröffentlichte Ergebnislisten aus seriösen Quellen (ADAC/ÖAMTC, AUTO BILD, auto motor und sport, ACE/GTÜ) eintragen, Quelle in `url`.

## App-Updates (Ordner `app/`)
Die Apps prüfen beim Start `app/version.json`. Ist dort eine höhere Version eingetragen, bieten sie das Update an:
Windows lädt `Reifentest-Vergleich-Setup.exe` und installiert still, Android lädt `Reifentest.apk` und öffnet den Installationsdialog.
Neue Version veröffentlichen: Dateien in `app/` ersetzen, in `version.json` Version (Android: `versionCode` erhöhen), `sha256` und `notes` anpassen.
Die APK muss immer mit demselben Schlüssel signiert sein.
