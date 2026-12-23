/**
 * Little Nap ERP - Google Apps Script host.
 * `Core` (bundled below this file's contents in Code.gs) holds all the logic; this file only talks to Sheets / Drive.
 *
 * EVERYTHING lives in ONE Google Spreadsheet: the one this script is attached to
 * (Extensions > Apps Script). Tabs, logins, data - all in that single file.
 *
 * See README.md  ->  "Activate the app"  for the step-by-step guide.
 * After changing this file later: Deploy > Manage deployments > Edit > New version (the URL stays the same).
 */

var ROOT_FOLDER_NAME = 'Little Nap ERP Files';

var _ssCache = null;
function _ss() {
  if (_ssCache) return _ssCache;
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('DATA_SS_ID');
  var ss;
  if (id) ss = SpreadsheetApp.openById(id);
  else {
    ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) throw new Error('Open this script from inside the Google Sheet (Extensions > Apps Script) and run setup() there.');
    props.setProperty('DATA_SS_ID', ss.getId());
  }
  _ssCache = ss;
  return ss;
}

var host = {
  now: function () { return new Date().toISOString(); },
  uuid: function () { return Utilities.getUuid(); },

  ensureSheet: function (name, headers, textHeaders, color) {
    host._forget();
    var ss = _ss();
    var sh = ss.getSheetByName(name);
    if (!sh) { sh = ss.insertSheet(name); sh.setFrozenRows(1); }
    var width = Math.max(sh.getLastColumn(), 1);
    var existing = sh.getRange(1, 1, 1, width).getValues()[0].map(String);
    headers.forEach(function (h, n) {
      if (existing.indexOf(h) >= 0) return;
      // a new column goes next to its neighbour, not to the far end of a sheet that is already in use
      var used = existing.filter(function (x) { return x !== ''; }).length;
      var prev = n > 0 ? existing.indexOf(headers[n - 1]) + 1 : 0;
      var col = used + 1;
      if (prev > 0 && prev < used) { sh.insertColumnAfter(prev); col = prev + 1; existing.splice(prev, 0, h); }
      else existing[used] = h;
      sh.getRange(1, col).setValue(h);
    });
    if (color) sh.setTabColor(color);
    // Text columns stay text (so 0012 or 2026-10-12 are never auto-converted)
    textHeaders.forEach(function (h) {
      var c = existing.indexOf(h) + 1;
      if (c > 0) sh.getRange(2, c, Math.max(sh.getMaxRows() - 1, 1), 1).setNumberFormat('@');
    });
  },
  // Makes a tab easy to edit by hand: drop-downs, a note on each heading, technical columns hidden. Looks only: no value is touched.
  dress: function (name, cols) {
    host._forget();
    var sh = host._sh(name), hdr = host._hdr(name), rows = Math.max(sh.getMaxRows() - 1, 1);
    var head = sh.getRange(1, 1, 1, hdr.length);
    head.setFontWeight('bold').setWrap(true).setVerticalAlignment('middle').setBackground('#dff1ee');
    var firstShown = 0;
    cols.forEach(function (c) {
      var i = hdr.indexOf(c.header) + 1;
      if (i < 1) return;
      var body = sh.getRange(2, i, rows, 1);
      if (c.num) body.setNumberFormat(c.money ? '#,##0.00' : 'General');
      sh.getRange(1, i).setNote(c.note || '');
      if (c.hide) { sh.hideColumns(i); return; }
      if (!firstShown || i < firstShown) firstShown = i;
      sh.setColumnWidth(i, c.width);
      var rule = null;
      if (c.list) rule = SpreadsheetApp.newDataValidation().requireValueInList(c.list, true).setAllowInvalid(true).build();
      else if (c.from) {
        var src = host._sh(c.from[0]), at = host._hdr(c.from[0]).indexOf(c.from[1]) + 1;
        if (at > 0) rule = SpreadsheetApp.newDataValidation().requireValueInRange(src.getRange(2, at, Math.max(src.getMaxRows() - 1, 1), 1), true).setAllowInvalid(true).build();
      }
      if (rule) body.setDataValidation(rule); else body.clearDataValidations();
    });
    sh.setFrozenRows(1);
    if (firstShown > 0 && firstShown <= 2) sh.setFrozenColumns(firstShown);
    if (!sh.getFilter()) sh.getRange(1, 1, rows + 1, hdr.length).createFilter();
  },

  // Every call into SpreadsheetApp is a slow round trip, so within ONE request we remember sheet objects, header rows and row counts.
  _sh: function (name) {
    var c = host._shCache || (host._shCache = {});
    return c[name] || (c[name] = _ss().getSheetByName(name));
  },
  _hdr: function (name) {
    var c = host._hdrCache || (host._hdrCache = {});
    if (c[name]) return c[name];
    var sh = host._sh(name);
    var w = sh.getLastColumn();
    return (c[name] = w < 1 ? [] : sh.getRange(1, 1, 1, w).getValues()[0].map(String));
  },
  _forget: function () { host._shCache = {}; host._hdrCache = {}; host._lastRow = {}; host._maxRows = {}; },

  read: function (name) {
    var sh = host._sh(name);
    if (!sh) return [];
    var tz = host._tz || (host._tz = _ss().getSpreadsheetTimeZone());
    var vals = sh.getDataRange().getValues();
    if (vals.length < 1 || (vals.length === 1 && vals[0].every(function (x) { return x === ''; }))) return [];
    var headers = vals[0].map(String);
    host._hdrCache = host._hdrCache || {}; host._hdrCache[name] = headers;
    (host._lastRow = host._lastRow || {})[name] = vals.length;
    var out = [];
    for (var i = 1; i < vals.length; i++) {
      var empty = true, o = { __row: i + 1 };
      for (var j = 0; j < headers.length; j++) {
        var v = vals[i][j];
        if (v instanceof Date) v = Utilities.formatDate(v, tz, 'yyyy-MM-dd');
        if (v !== '' && v !== null) empty = false;
        if (headers[j]) o[headers[j]] = v;
      }
      if (!empty) out.push(o);
    }
    return out;
  },

  // New row: ONE call (headers are remembered). Existing row: read it, change the known columns, write it back (two calls).
  // A tab has a fixed number of rows (1,000 in a new one). Writing below the last one fails, so rows are added in time.
  _room: function (name, lastIdx) {
    var sh = host._sh(name), m = (host._maxRows = host._maxRows || {});
    if (m[name] === undefined) m[name] = sh.getMaxRows();
    if (lastIdx <= m[name]) return;
    var add = Math.max(500, lastIdx - m[name]);
    sh.insertRowsAfter(m[name], add);
    m[name] += add;
  },
  // Where the row is NOW: somebody may have sorted the tab or deleted a line since it was read.
  _where: function (name, was) {
    var sh = host._sh(name), c = host._hdr(name).indexOf(was.header) + 1, n = sh.getLastRow();
    var ids = c > 0 && n > 1 && was.value ? sh.getRange(2, c, n - 1, 1).getValues() : [], hit = [];
    for (var i = 0; i < ids.length; i++) if (String(ids[i][0]).trim() === was.value) hit.push(i + 2);
    if (hit.length !== 1) throw new Error('The ' + name + ' tab was changed at the same moment. Nothing was saved, please try again.');
    return hit[0];
  },
  _write: function (name, rowIdx, row, isNew, was) {
    var sh = host._sh(name), headers = host._hdr(name);
    if (isNew) host._room(name, rowIdx);
    var cur = isNew ? headers.map(function () { return ''; }) : sh.getRange(rowIdx, 1, 1, headers.length).getValues()[0];
    var k = was ? headers.indexOf(was.header) : -1;
    if (k >= 0 && String(cur[k]).trim() !== was.value) { rowIdx = host._where(name, was); cur = sh.getRange(rowIdx, 1, 1, headers.length).getValues()[0]; }
    headers.forEach(function (h, j) { if (h && Object.prototype.hasOwnProperty.call(row, h)) cur[j] = row[h]; });
    sh.getRange(rowIdx, 1, 1, headers.length).setValues([cur]);
  },
  append: function (name, row) {
    var sh = host._sh(name);
    var lr = (host._lastRow = host._lastRow || {});
    if (lr[name] === undefined) lr[name] = Math.max(sh.getLastRow(), 1);
    var idx = ++lr[name];
    host._write(name, idx, row, true);
    return idx;
  },
  // Several new rows with ONE write
  appendMany: function (name, rows) {
    var sh = host._sh(name), headers = host._hdr(name);
    var lr = (host._lastRow = host._lastRow || {});
    if (lr[name] === undefined) lr[name] = Math.max(sh.getLastRow(), 1);
    var first = lr[name] + 1;
    host._room(name, first + rows.length - 1);
    sh.getRange(first, 1, rows.length, headers.length).setValues(rows.map(function (row) {
      return headers.map(function (h) { return h && Object.prototype.hasOwnProperty.call(row, h) ? row[h] : ''; });
    }));
    lr[name] += rows.length;
    return first;
  },
  // Several changed rows: one read, then only writes (Google groups consecutive writes by itself)
  updateMany: function (name, rows) {
    var sh = host._sh(name), headers = host._hdr(name);
    if (!rows.length) return;
    var top = rows.reduce(function (m, r) { return Math.min(m, r.idx); }, Infinity), end = rows.reduce(function (m, r) { return Math.max(m, r.idx); }, 0);
    var block = sh.getRange(top, 1, end - top + 1, headers.length).getValues();
    for (var x = 0; x < rows.length; x++) { // the tab was sorted meanwhile: find every row again, one by one
      var w = rows[x].was, k = w ? headers.indexOf(w.header) : -1;
      if (k >= 0 && String(block[rows[x].idx - top][k]).trim() !== w.value) { rows.forEach(function (r) { host._write(name, r.idx, r.row, false, r.was); }); return; }
    }
    rows.forEach(function (r) {
      var cur = block[r.idx - top];
      headers.forEach(function (h, j) { if (h && Object.prototype.hasOwnProperty.call(r.row, h)) cur[j] = r.row[h]; });
    });
    // rows that lie next to each other are written together
    var list = rows.map(function (r) { return r.idx; }).sort(function (a, b) { return a - b; });
    for (var i = 0; i < list.length;) {
      var j = i;
      while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
      sh.getRange(list[i], 1, j - i + 1, headers.length).setValues(block.slice(list[i] - top, list[j] - top + 1));
      i = j + 1;
    }
  },
  update: function (name, idx, row, was) { host._write(name, idx, row, false, was); },
  remove: function (name, idx, was) {
    var sh = host._sh(name), c = was ? host._hdr(name).indexOf(was.header) + 1 : 0;
    if (c > 0 && String(sh.getRange(idx, c).getValues()[0][0]).trim() !== was.value) idx = host._where(name, was);
    if (sh.getMaxRows() <= 2) sh.insertRowsAfter(sh.getMaxRows(), 100); // the only free row of a tab cannot be deleted
    sh.deleteRow(idx); host._forget();
  },
  // Rows with one value in one column: reads that column, then just the rows that match (the Log grows for years)
  findRows: function (name, header, value) {
    var sh = host._sh(name), headers = host._hdr(name), c = headers.indexOf(header) + 1, n = sh.getLastRow(), out = [];
    if (c < 1 || n < 2 || !value) return out;
    var col = sh.getRange(2, c, n - 1, 1).getValues(), hits = [];
    for (var i = 0; i < col.length; i++) if (String(col[i][0]) === value) hits.push(i + 2);
    for (var a = 0; a < hits.length;) { // neighbours are read together
      var b = a;
      while (b + 1 < hits.length && hits[b + 1] === hits[b] + 1) b++;
      sh.getRange(hits[a], 1, b - a + 1, headers.length).getValues().forEach(function (v) {
        var o = {};
        headers.forEach(function (h, j) { if (h) o[h] = v[j]; });
        out.push(o);
      });
      a = b + 1;
    }
    return out;
  },
  renameHeader: function (name, from, to) {
    host._forget();
    var sh = _ss().getSheetByName(name);
    if (!sh || sh.getLastColumn() < 1) return;
    var hdr = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    var i = hdr.indexOf(from);
    if (i >= 0 && hdr.indexOf(to) < 0) sh.getRange(1, i + 1).setValue(to);
  },

  withLock: function (fn) {
    var lock = LockService.getScriptLock();
    lock.waitLock(30000);
    // Google keeps writes back for a while: they must be in the Sheet before the next person's save may start
    try { host._forget(); return fn(); } finally { try { SpreadsheetApp.flush(); } finally { lock.releaseLock(); } }
  },

  cacheGet: function (k) { return CacheService.getScriptCache().get(k); },
  cachePut: function (k, v, ttl) { CacheService.getScriptCache().put(k, v, Math.min(ttl, 21600)); },
  cacheRemove: function (k) { CacheService.getScriptCache().remove(k); },

  saveFile: function (folderId, sub, name, mime, base64) {
    var root;
    try { root = folderId ? DriveApp.getFolderById(folderId) : null; } catch (e) { root = null; }
    if (!root) root = DriveApp.createFolder(ROOT_FOLDER_NAME);
    var it = root.getFoldersByName(sub);
    var folder = it.hasNext() ? it.next() : root.createFolder(sub);
    var blob = Utilities.newBlob(Utilities.base64Decode(base64), mime, name);
    var f = folder.createFile(blob);
    return { id: f.getId(), folderId: root.getId() };
  },
  // Changes whenever anything in the spreadsheet changes (also when edited by hand) - lets the app check for news cheaply.
  stamp: function () {
    var bump = PropertiesService.getScriptProperties().getProperty('STAMP') || '0';
    var t = 0;
    try { t = DriveApp.getFileById(_ss().getId()).getLastUpdated().getTime(); } catch (e) { /* ignore */ }
    return bump + ':' + t;
  },
  bumpStamp: function () { PropertiesService.getScriptProperties().setProperty('STAMP', String(Date.now())); },
  readFile: function (id) {
    var f = DriveApp.getFileById(id);
    var blob = f.getBlob();
    return { name: f.getName(), mime: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
  }
};

function _json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function doPost(e) {
  host._forget();
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return _json({ ok: false, error: 'Bad request' }); }
  return _json(Core.handle(host, req));
}
function doGet() { return _json({ ok: true, app: 'Little Nap ERP API', hint: 'Use POST. Paste this URL into the app.' }); }

/** Run this ONCE from the editor. Safe to run again later (adds missing tabs/columns, never overwrites data). */
function setup() {
  host._forget();
  var isNew = !_ss().getSheetByName('Vendors');
  if (!isNew) { try { backupNow(); } catch (e) { Logger.log('No backup before setup: ' + e); } } // a copy of everything first
  var msg = host.withLock(function () { return Core.setup(host); });
  var ss = _ss();
  var s1 = ss.getSheetByName('Sheet1'); // tidy: remove the empty default tab
  if (s1 && ss.getSheets().length > 1 && s1.getLastRow() === 0) ss.deleteSheet(s1);
  var out = msg + '\n\nYour spreadsheet:\n' + ss.getUrl() +
    (isNew ? '\n\nNEXT: open the Users tab and type a password for the "admin" row. Then Deploy > New deployment > Web app.'
      : '\n\nNEXT: Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy.');
  try { _backupEveryNight(); } catch (e) { out += '\n\nThe nightly backup could not be switched on. Run installBackup once.'; }
  Logger.log(out);
  // a small message in the Sheet; a pop-up there would keep the script waiting (it looked frozen)
  try { ss.toast('Setup is finished.', 'Little Nap', 20); } catch (e) { /* not run from a Sheet window */ }
  return out;
}

// ---------------------------------------------------------------- menu inside the Google Sheet
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Little Nap')
    .addItem('Check for mistakes', 'checkSheet')
    .addItem('Tidy up tabs and drop-downs', 'tidySheet')
    .addItem('Back up now', 'backupFromMenu')
    .addToUi();
}
/** Completes rows typed by hand and lists anything the app cannot understand. */
function checkSheet() {
  host._forget();
  var list = host.withLock(function () { return Core.checkSheet(host); });
  var msg = list.length ? list.slice(0, 25).join('\n\n') + (list.length > 25 ? '\n\n... and ' + (list.length - 25) + ' more' : '') : 'Everything is fine. The app already uses your changes.';
  try { SpreadsheetApp.getUi().alert(list.length ? 'Please check' : 'All good', msg, SpreadsheetApp.getUi().ButtonSet.OK); } catch (e) { Logger.log(msg); }
  return msg;
}
/** Puts the drop-downs, notes and hidden technical columns back. Your data is not changed. */
function tidySheet() { host._forget(); host.withLock(function () { Core.tidy(host); }); }

// ---------------------------------------------------------------- automatic backups
var BACKUP_KEEP = 30;          // how many of the newest copies to keep
var BACKUP_MONTHS = 12;        // and the first copy of each of the last 12 months
var BACKUP_FOLDER = 'Little Nap ERP Backups';

/** Copies the whole spreadsheet into a Drive folder and throws away copies that are no longer needed. */
function backupNow() {
  var file = DriveApp.getFileById(_ss().getId());
  var it = DriveApp.getFoldersByName(BACKUP_FOLDER);
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder(BACKUP_FOLDER);
  var stamp = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'dd-MMM-yyyy HH.mm');
  file.makeCopy(file.getName() + ' - backup ' + stamp, folder);
  var files = [], f = folder.getFiles();
  while (f.hasNext()) files.push(f.next());
  files.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
  var first = {}, months = [];
  files.forEach(function (x, n) { // newest first, so the last one seen of a month is its first copy
    var m = Utilities.formatDate(x.getDateCreated(), 'Asia/Kolkata', 'yyyy-MM');
    if (months.indexOf(m) < 0) months.push(m);
    first[m] = n;
  });
  var keep = months.slice(0, BACKUP_MONTHS).map(function (m) { return first[m]; });
  for (var i = BACKUP_KEEP; i < files.length; i++) if (keep.indexOf(i) < 0) files[i].setTrashed(true);
}
function backupFromMenu() {
  backupNow();
  try { _ss().toast('A copy is in the Drive folder "' + BACKUP_FOLDER + '".', 'Backup made', 15); } catch (e) { /* no window */ }
}
function _backupEveryNight() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'backupNow') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('backupNow').timeBased().everyDays(1).atHour(2).create();
}

/** Switches the nightly backup on (setup does this too) and makes a copy now. */
function installBackup() {
  _backupEveryNight();
  backupNow();
  Logger.log('Backup installed: a copy is made every night into the Drive folder "' + BACKUP_FOLDER + '" (the last ' + BACKUP_KEEP + ' and one for each month are kept). First copy made now.');
}

// ---------------------------------------------------------------- sample data (optional)

/**
 * OPTIONAL. Fills the EMPTY business tabs with realistic sample data so you can see how everything looks and try each role:
 * 7 vendors, 12 items and 19 vendor prices (several items sold by 3 vendors at different prices). NO POs, receipts,
 * payments or stock - you create those while testing. Also adds 4 logins: demo.purchase, demo.factory,
 * demo.accounts, demo.store (password Demo@1234); use your own admin login for the Admin parts. Does nothing if the sheet already has data.
 */
function loadSampleData() {
  var msg = Core.loadSample(host, Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd'));
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* not run from a Sheet window */ }
  return msg;
}

/**
 * Run this BEFORE GOING LIVE if you loaded the sample data. Deletes every vendor, item, price, PO, receipt, payment, stock
 * movement and log row, and the demo.* logins. Keeps Users (your admin), Roles and Settings. Asks for confirmation first.
 */
function clearAllDataBeforeGoingLive() {
  var ui;
  try { ui = SpreadsheetApp.getUi(); } catch (e) { throw new Error('Open the spreadsheet in another browser tab, then run this again so a confirmation box can be shown.'); }
  var answer = ui.alert('Delete ALL data?',
    'This permanently deletes every vendor, item, price, PO, receipt, payment, stock movement and log entry, and the demo.* logins.\n\n' +
    'Users (your admin), Roles and Settings are kept.\n\nOnly do this before real use. Continue?', ui.ButtonSet.YES_NO);
  if (answer !== ui.Button.YES) { Logger.log('Cancelled - nothing deleted.'); return 'Cancelled'; }
  var n = Core.clearAllData(host);
  var msg = 'Done: ' + n + ' rows deleted. The system is empty and ready for real data.';
  Logger.log(msg);
  ui.alert(msg);
  return msg;
}
