/**
 * Reifentest-Vergleich – Google-Skript für Angebote und Rechnungen
 * Reifenservice Karl Heinz Eisele
 *
 * Speichert die von der App erzeugten PDFs in Google Drive und legt
 * einen E-Mail-Entwurf in Gmail an (es wird NICHTS automatisch versendet).
 * Vergibt außerdem die fortlaufenden Angebots- und Rechnungsnummern.
 *
 * Einrichtung: siehe Anleitung. Einmal die Funktion "einrichten" ausführen,
 * dann als Web-App bereitstellen (Ausführen als: Ich, Zugriff: Jeder).
 */

function einrichten() {
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty('TOKEN');
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    props.setProperty('TOKEN', key);
  }
  // Berechtigungen für Drive und Gmail einmal abfragen
  DriveApp.getRootFolder();
  GmailApp.getDrafts();
  Logger.log('Zugriffsschlüssel für die App (in Einstellungen > Google-Verbindung eintragen):');
  Logger.log(key);
}

function doGet() {
  return ContentService.createTextOutput('Reifentest-Skript läuft.');
}

function doPost(e) {
  const out = o => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
  try {
    const req = JSON.parse(e.postData.contents);
    const props = PropertiesService.getScriptProperties();
    const token = props.getProperty('TOKEN');
    if (!token) return out({ ok: false, error: 'Skript noch nicht eingerichtet: bitte einmal die Funktion "einrichten" ausführen.' });
    if (req.token !== token) return out({ ok: false, error: 'Zugriffsschlüssel ist falsch.' });

    if (req.action === 'ping') {
      return out({ ok: true, email: Session.getEffectiveUser().getEmail() });
    }

    if (req.action === 'reserve') {
      if (!/^[AR]$/.test(req.type) || !/^\d{4}$/.test(String(req.year))) return out({ ok: false, error: 'Ungültige Anfrage.' });
      const lock = LockService.getScriptLock();
      lock.waitLock(20000);
      try {
        const key = 'NR_' + req.type + '_' + req.year;
        let n = Number(props.getProperty(key) || 0);
        const min = Math.max(1, Number(req.min) || 1);
        if (n < min - 1) n = min - 1;
        n += 1;
        props.setProperty(key, String(n));
        return out({ ok: true, n: n });
      } finally {
        lock.releaseLock();
      }
    }

    if (req.action === 'save') {
      if (!req.pdf || !req.filename) return out({ ok: false, error: 'PDF fehlt.' });
      const folder = ordner(req.folder || 'Reifenservice');
      const name = String(req.filename).replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 150);
      const blob = Utilities.newBlob(Utilities.base64Decode(req.pdf), 'application/pdf', name);
      const file = folder.createFile(blob);
      let draft = false;
      if (req.to && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(req.to)) {
        GmailApp.createDraft(req.to, req.subject || name, req.body || '', {
          attachments: [file.getBlob()],
          name: req.fromName || undefined
        });
        draft = true;
      }
      return out({ ok: true, fileUrl: file.getUrl(), draft: draft });
    }

    return out({ ok: false, error: 'Unbekannte Aktion.' });
  } catch (err) {
    return out({ ok: false, error: 'Fehler im Google-Skript: ' + err });
  }
}

/** Findet oder erstellt einen Ordnerpfad wie "Reifenservice/Rechnungen". */
function ordner(pfad) {
  let f = DriveApp.getRootFolder();
  String(pfad).split('/').map(s => s.trim()).filter(Boolean).forEach(teil => {
    const it = f.getFoldersByName(teil);
    f = it.hasNext() ? it.next() : f.createFolder(teil);
  });
  return f;
}
