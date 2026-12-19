/**
 * Reifentest-Vergleich – Google-Skript für Angebote und Rechnungen
 * Reifenservice Karl Heinz Eisele
 *
 * Speichert die von der App erzeugten PDFs in Google Drive und legt
 * einen E-Mail-Entwurf in Gmail an (es wird NICHTS automatisch versendet).
 * Vergibt außerdem die fortlaufenden Angebots- und Rechnungsnummern,
 * sichert die App-Daten in Drive und trägt Termine in den Google-Kalender ein
 * (ohne Einladung an den Kunden).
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
  CalendarApp.getDefaultCalendar();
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
      let draft = false, draftId = null;
      if (req.to && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(req.to)) {
        const d = GmailApp.createDraft(req.to, req.subject || name, req.body || '', {
          attachments: [file.getBlob()],
          name: req.fromName || undefined
        });
        draft = true;
        try { draftId = d.getId(); } catch (e) {}
      }
      let old = null;
      if (req.meta) old = belegEintragen(req.meta, file.getUrl(), draftId);
      return out({ ok: true, fileUrl: file.getUrl(), draft: draft, oldDraft: old });
    }

    if (req.action === 'list') {
      // Belege, deren PDF in Drive gelöscht wurde (Papierkorb oder endgültig), fallen aus der Liste
      const lock = LockService.getScriptLock();
      lock.waitLock(20000);
      let list, gone = [];
      try {
        const b = belegListe();
        list = b.list.filter(x => {
          if (dateiDa(x.url)) return true;
          gone.push({ t: x.t, no: x.no });
          return false;
        });
        if (gone.length && b.file) b.file.setContent(JSON.stringify(list));
      } finally {
        lock.releaseLock();
      }
      return out({ ok: true, list: list, gone: gone, exp: jsonDatei('Ausgaben.json').list });
    }

    if (req.action === 'delete') {
      // Beleg löschen: PDF in den Drive-Papierkorb (30 Tage wiederherstellbar), Eintrag aus der Belegliste
      const lock = LockService.getScriptLock();
      lock.waitLock(20000);
      let trashed = false, mail = null;
      try {
        const b = belegListe();
        const t = req.t === 'A' ? 'A' : 'R', no = String(req.no || '');
        b.list.filter(x => x.t === t && x.no === no).forEach(x => {
          if (inPapierkorb(x.url)) trashed = true;
          const r = entwurfWeg(x.draft);
          if (r) mail = r;
        });
        const weg = b.list.filter(x => x.t === t && x.no === no);
        const list = b.list.filter(x => !(x.t === t && x.no === no));
        // wird eine Stornorechnung gelöscht, gilt die ursprüngliche Rechnung wieder
        weg.forEach(w => { if (w.storOf) list.forEach(x => { if (x.t === 'R' && x.no === w.storOf && x.stor === w.no) x.stor = null; }); });
        if (b.file) b.file.setContent(JSON.stringify(list));
      } finally {
        lock.releaseLock();
      }
      return out({ ok: true, trashed: trashed, mail: mail });
    }

    if (req.action === 'expense') {
      const e = req.e || {};
      if (!e.id) return out({ ok: false, error: 'Ungültige Ausgabe.' });
      const lock = LockService.getScriptLock();
      lock.waitLock(20000);
      try {
        const d = jsonDatei('Ausgaben.json');
        let list = d.list.filter(x => x.id !== String(e.id));
        if (req.op === 'add') list.push({
          id: String(e.id).slice(0, 40), date: String(e.date || '').slice(0, 10), d: String(e.d || '').slice(0, 200),
          cat: String(e.cat || '').slice(0, 60), amt: Number(e.amt) || 0
        });
        jsonSpeichern(d, list);
      } finally {
        lock.releaseLock();
      }
      return out({ ok: true });
    }

    // ---- Kunden-Abgleich zwischen PC und Handy: Reifenservice/Kunden.json ----
    if (req.action === 'custs') {
      const lock = LockService.getScriptLock();
      lock.waitLock(20000);
      try {
        const d = jsonDatei('Kunden.json');
        const list = kundenMerge(d.list, Array.isArray(req.list) ? req.list : []);
        jsonSpeichern(d, list);
        return out({ ok: true, list: list });
      } finally {
        lock.releaseLock();
      }
    }

    // ---- Zahlungsstatus: bezahlt / wieder offen ----
    if (req.action === 'paid') {
      const lock = LockService.getScriptLock();
      lock.waitLock(20000);
      try {
        const b = belegListe();
        const t = req.t === 'A' ? 'A' : 'R', no = String(req.no || '');
        const p = req.pay || {};
        const pay = { s: p.s ? 1 : 0, d: String(p.d || '').slice(0, 10), m: String(p.m || '').slice(0, 10), at: Number(p.at) || Date.now() };
        let found = false;
        b.list.forEach(x => { if (x.t === t && x.no === no) { x.pay = pay; found = true; } });
        if (found && b.file) b.file.setContent(JSON.stringify(b.list));
        return out({ ok: true, found: found });
      } finally {
        lock.releaseLock();
      }
    }

    // ---- Zahlungserinnerung als Gmail-Entwurf (wird NICHT gesendet), Rechnung im Anhang ----
    if (req.action === 'remind') {
      if (!req.to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(req.to)) return out({ ok: false, error: 'Keine gültige E-Mail-Adresse.' });
      const t = req.t === 'A' ? 'A' : 'R', no = String(req.no || '');
      const e = belegListe().list.find(x => x.t === t && x.no === no);
      const id = dateiId((e && e.url) || req.url);
      const opts = { name: req.fromName || undefined };
      if (id) { try { opts.attachments = [DriveApp.getFileById(id).getBlob()]; } catch (err) {} }
      GmailApp.createDraft(req.to, String(req.subject || 'Zahlungserinnerung').slice(0, 250), String(req.body || ''), opts);
      return out({ ok: true, attached: !!opts.attachments });
    }

    // ---- Datensicherung: Reifenservice/Sicherungen ----
    if (req.action === 'backup') {
      if (!req.data || typeof req.data !== 'object') return out({ ok: false, error: 'Keine Daten.' });
      const f = ordner('Reifenservice/Sicherungen');
      const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd_HH-mm');
      const name = 'Reifentest-Sicherung_' + stamp + (req.device ? '_' + String(req.device).replace(/[^\w-]+/g, '').slice(0, 20) : '') + '.json';
      f.createFile(name, JSON.stringify({ v: 1, at: new Date().toISOString(), device: req.device || '', data: req.data }), 'application/json');
      // nur die letzten 40 Sicherungen behalten, ältere in den Papierkorb
      const files = [];
      const it = f.getFiles();
      while (it.hasNext()) { const x = it.next(); if (/^Reifentest-Sicherung_/.test(x.getName())) files.push(x); }
      files.sort((a, b) => b.getDateCreated() - a.getDateCreated());
      files.slice(40).forEach(x => x.setTrashed(true));
      return out({ ok: true, name: name });
    }

    if (req.action === 'backups') {
      const f = ordner('Reifenservice/Sicherungen');
      const files = [];
      const it = f.getFiles();
      while (it.hasNext()) {
        const x = it.next();
        if (/^Reifentest-Sicherung_/.test(x.getName())) files.push({ id: x.getId(), name: x.getName(), at: x.getDateCreated().toISOString(), size: x.getSize() });
      }
      files.sort((a, b) => (a.at < b.at ? 1 : -1));
      return out({ ok: true, list: files.slice(0, 40) });
    }

    if (req.action === 'restore') {
      const file = DriveApp.getFileById(String(req.id || ''));
      if (!/^Reifentest-Sicherung_/.test(file.getName())) return out({ ok: false, error: 'Das ist keine Sicherungsdatei.' });
      const d = JSON.parse(file.getBlob().getDataAsString());
      return out({ ok: true, data: d.data || {}, at: d.at || '' });
    }

    // ---- Termine im Google-Kalender des Firmenkontos ----
    if (req.action === 'event') {
      const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(String(req.start || ''));
      if (!m || !req.title) return out({ ok: false, error: 'Datum, Uhrzeit oder Titel fehlt.' });
      const start = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
      const end = new Date(start.getTime() + Math.max(5, Math.min(600, Number(req.dur) || 30)) * 60000);
      const ev = CalendarApp.getDefaultCalendar().createEvent(String(req.title).slice(0, 200), start, end, {
        description: String(req.desc || '').slice(0, 4000)
      });
      ev.setTag('reifenservice', '1');
      if (req.pop) { try { ev.removeAllReminders(); ev.addPopupReminder(Number(req.pop) || 60); } catch (e) {} }
      return out({ ok: true, id: ev.getId() });
    }

    if (req.action === 'events') {
      const from = new Date(); from.setHours(0, 0, 0, 0);
      const to = new Date(from.getTime() + Math.max(1, Math.min(365, Number(req.days) || 60)) * 86400000);
      const list = CalendarApp.getDefaultCalendar().getEvents(from, to)
        .filter(ev => ev.getTag('reifenservice') === '1')
        .map(ev => ({ id: ev.getId(), title: ev.getTitle(), start: ev.getStartTime().toISOString(), end: ev.getEndTime().toISOString(), desc: ev.getDescription() }));
      return out({ ok: true, list: list });
    }

    if (req.action === 'evdel') {
      const ev = CalendarApp.getDefaultCalendar().getEventById(String(req.id || ''));
      if (!ev || ev.getTag('reifenservice') !== '1') return out({ ok: false, error: 'Termin nicht gefunden.' });
      ev.deleteEvent();
      return out({ ok: true });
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

/** Belegliste (für Monats- und Jahresübersicht) als JSON-Datei in Drive: Reifenservice/Belegliste.json */
function belegListe() {
  const f = ordner('Reifenservice');
  const it = f.getFilesByName('Belegliste.json');
  if (!it.hasNext()) return { file: null, folder: f, list: [] };
  const file = it.next();
  let list = [];
  try { list = JSON.parse(file.getBlob().getDataAsString()) || []; } catch (e) { list = []; }
  return { file: file, folder: f, list: list };
}

function belegEintragen(m, url, draftId) {
  let old = null;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const b = belegListe();
    const e = {
      t: m.t === 'A' ? 'A' : 'R', no: String(m.no || '').slice(0, 40), date: String(m.date || '').slice(0, 10),
      cust: String(m.cust || '').slice(0, 120), net: Number(m.net) || 0, vat: Number(m.vat) || 0,
      gross: Number(m.gross) || 0, cost: m.cost == null ? null : Number(m.cost) || 0, url: url,
      draft: draftId || null, days: Number(m.days) || 0, storOf: m.storOf ? String(m.storOf).slice(0, 40) : null
    };
    // Zahlungs- und Stornostatus einer früheren Fassung übernehmen
    const prev = b.list.find(x => x.t === e.t && x.no === e.no);
    if (prev) { if (prev.pay) e.pay = prev.pay; if (prev.stor) e.stor = prev.stor; }
    // Wird ein Beleg mit gleicher Nummer neu gespeichert (Korrektur), wandert das alte PDF in den Papierkorb
    // und der alte, noch nicht verschickte E-Mail-Entwurf wird verworfen
    b.list.filter(x => x.t === e.t && x.no === e.no && x.url && x.url !== url).forEach(x => {
      inPapierkorb(x.url);
      const r = entwurfWeg(x.draft);
      if (r) old = r;
    });
    const list = b.list.filter(x => !(x.t === e.t && x.no === e.no));
    if (e.storOf) list.forEach(x => { if (x.t === 'R' && x.no === e.storOf) x.stor = e.no; });
    list.push(e);
    const txt = JSON.stringify(list);
    if (b.file) b.file.setContent(txt); else b.folder.createFile('Belegliste.json', txt, 'application/json');
  } finally {
    lock.releaseLock();
  }
  return old;
}

/** Führt zwei Kundenlisten zusammen: je id gewinnt der neuere Stand (at); gleiche Namen werden zu einem Kunden. */
function kundenMerge(a, b) {
  const m = {};
  a.concat(b).forEach(x => {
    if (!x || !x.id) return;
    const id = String(x.id).slice(0, 40);
    const o = m[id];
    if (!o || (Number(x.at) || 0) > (Number(o.at) || 0)) m[id] = x;
  });
  const alle = Object.keys(m).map(k => m[k]).sort((x, y) => (Number(y.at) || 0) - (Number(x.at) || 0));
  const byName = {}, out = [];
  const plate = p => String(p || '').toUpperCase().replace(/[\s-]/g, '');
  alle.forEach(x => {
    if (x.del) { out.push({ id: x.id, del: 1, n: x.n || undefined, at: Number(x.at) || 0 }); return; }
    const n = String(x.firm || x.name || '').trim().toLowerCase();
    if (!n) return;
    const w = byName[n];
    if (w) {
      // doppelter Kunde: Fahrzeuge übernehmen, älteren Eintrag als gelöscht vermerken
      (x.cars || []).forEach(c => { if (c && c.p && !(w.cars || []).some(v => plate(v.p) === plate(c.p))) (w.cars = w.cars || []).push(c); });
      ['salut', 'street', 'city', 'mail', 'car', 'tel'].forEach(k => { if (!w[k] && x[k]) w[k] = String(x[k]).slice(0, 300); });
      out.push({ id: x.id, del: 1, at: Number(x.at) || 0 });
      return;
    }
    const c = {};
    ['id', 'salut', 'name', 'firm', 'street', 'city', 'mail', 'car', 'tel'].forEach(k => c[k] = String(x[k] == null ? '' : x[k]).slice(0, 300));
    c.cars = (Array.isArray(x.cars) ? x.cars : []).filter(v => v && v.p).slice(0, 30).map(v => ({ p: String(v.p).slice(0, 40), d: String(v.d || '').slice(0, 200) }));
    c.at = Number(x.at) || 0;
    byName[n] = c;
    out.push(c);
  });
  return out;
}

function dateiId(url) {
  const m = /\/d\/([\w-]{20,})/.exec(String(url || '')) || /[?&]id=([\w-]{20,})/.exec(String(url || ''));
  return m ? m[1] : null;
}

/** true, solange das PDF in Drive existiert und nicht im Papierkorb liegt. Ohne erkennbare Datei-ID: true. */
function dateiDa(url) {
  const id = dateiId(url);
  if (!id) return true;
  try { return !DriveApp.getFileById(id).isTrashed(); } catch (e) { return false; }
}

/** Verwirft einen noch nicht verschickten Gmail-Entwurf. 'removed' = verworfen, 'gone' = kein Entwurf mehr da (vermutlich verschickt), null = keiner bekannt. */
function entwurfWeg(id) {
  if (!id) return null;
  try { GmailApp.getDraft(id).deleteDraft(); return 'removed'; } catch (e) { return 'gone'; }
}

function inPapierkorb(url) {
  const id = dateiId(url);
  if (!id) return false;
  try { DriveApp.getFileById(id).setTrashed(true); return true; } catch (e) { return false; }
}

/** Allgemeine JSON-Liste im Ordner Reifenservice (z.B. Ausgaben.json). */
function jsonDatei(name) {
  const f = ordner('Reifenservice');
  const it = f.getFilesByName(name);
  if (!it.hasNext()) return { file: null, folder: f, name: name, list: [] };
  const file = it.next();
  let list = [];
  try { list = JSON.parse(file.getBlob().getDataAsString()) || []; } catch (e) { list = []; }
  return { file: file, folder: f, name: name, list: list };
}

function jsonSpeichern(d, list) {
  const txt = JSON.stringify(list);
  if (d.file) d.file.setContent(txt); else d.folder.createFile(d.name, txt, 'application/json');
}
