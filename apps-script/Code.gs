// GENERATED FILE - do not edit by hand. Run `npm run build:server` after changing src/shared/*.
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

// ===================== bundled server logic (src/shared) =====================
"use strict";
var Core = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // src/shared/core.ts
  var core_exports = {};
  __export(core_exports, {
    ApiError: () => ApiError,
    DATA_TABLES: () => DATA_TABLES,
    approversOf: () => approversOf,
    checkSheet: () => checkSheet,
    clearAllData: () => clearAllData,
    handle: () => handle,
    loadSample: () => loadSample,
    routeFor: () => routeFor,
    setup: () => setup,
    tidy: () => tidy
  });

  // src/shared/pack.ts
  var ALIAS = { metre: "mtr", meter: "mtr", m: "mtr", mt: "mtr", piece: "pc", no: "pc", kilo: "kg", litre: "ltr", liter: "ltr", l: "ltr", packet: "pkt", pack: "pkt", sqft: "sq ft" };
  var one = (u) => {
    var _a;
    const x = u.trim().toLowerCase().replace(/\.$/, "").replace(/(.{2,})s$/, "$1");
    return (_a = ALIAS[x]) != null ? _a : x;
  };
  var DIMS = { '"': "inch", in: "inch", inch: "inch", inche: "inch", "'": "ft", ft: "ft", feet: "ft", foot: "ft", mm: "mm", cm: "cm", mtr: "mtr" };
  var sameUnit = (a, b) => one(a) === one(b);
  var q6 = (n) => Math.round((n + Number.EPSILON) * 1e6) / 1e6;
  function parsePack(text, unit) {
    var _a, _b, _c;
    const t = (text != null ? text : "").trim().toLowerCase().replace(/[”“″]/g, '"').replace(/[’‘′]/g, "'").replace(/(\d),(?=\d{3}\b)/g, "$1");
    const m = /^(?:1\s*)?([a-z][a-z .]*?)?\s*=\s*(.+)$/.exec(t);
    if (!m) return null;
    const left = ((_a = m[1]) != null ? _a : "").trim();
    const area = /^([\d.]+)\s*([a-z"']*)\s*[x*×]\s*([\d.]+)\s*([a-z"']*)$/.exec(m[2]);
    if (area) {
      const dim = DIMS[one(area[4] || area[2] || '"')], l = +area[1], w = +area[3];
      return dim && l > 0 && w > 0 ? { kind: "area", name: left || unit, l, w, dim } : null;
    }
    const n = /^([\d.]+)\s*([a-z][a-z .]*)?$/.exec(m[2]);
    if (!n || !(+n[1] > 0) || !left || ((_b = n[2]) != null ? _b : "").trim() === "x") return null;
    const right = ((_c = n[2]) != null ? _c : "").trim(), size = +n[1];
    if (sameUnit(left, unit)) return right && !sameUnit(right, unit) ? { kind: "small", name: right, size } : null;
    return !right || sameUnit(right, unit) ? { kind: "big", name: left, size } : null;
  }

  // src/shared/keys.ts
  var normBrand = (b) => String(b != null ? b : "").replace(/[:|]/g, " ").replace(/\s+/g, " ").trim();
  var lineKey = (parent, itemId, brand) => {
    const b = normBrand(brand).toLowerCase();
    return parent + ":" + itemId + (b ? ":" + b : "");
  };
  var stockKey = (itemId, brand) => itemId + "|" + normBrand(brand).toLowerCase();
  var sameBrand = (a, b) => normBrand(a).toLowerCase() === normBrand(b).toLowerCase();
  function parseRates(setting) {
    const r = String(setting || "").split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n >= 0);
    return r.length ? r : [0, 5, 18];
  }
  function standardTax(rates) {
    return rates.indexOf(18) >= 0 ? 18 : rates[0];
  }
  function itemTaxRate(cell, rates) {
    const t = String(cell != null ? cell : "").trim().replace("%", "");
    const n = Number(t);
    return t !== "" && Number.isFinite(n) && n >= 0 ? n : standardTax(rates);
  }

  // src/shared/fifo.ts
  var r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
  var fifoEvent = (x) => ({
    key: stockKey(x.itemId, x.brand),
    date: x.date,
    id: x.id,
    kind: x.type === "IN" || x.type === "ADJUST" && x.qty > 0 ? "in" : "out",
    qty: Math.abs(x.qty),
    price: x.price || 0,
    auto: x.type === "ADJUST" && !x.price,
    back: x.type === "ADJUST" && !!x.toDept,
    ref: x.grnNo || x.note || "",
    bill: x.type === "IN"
  });
  var rank = (e) => e.kind === "out" ? 3 : e.back ? 4 : e.bill ? 2 : e.auto ? 1 : 0;
  function runFifo(events, listPrice, base = {}) {
    var _a, _b;
    const batches = {}, cost = {}, last = {}, lastOut = {};
    const debts = {};
    Object.keys(base).forEach((k) => {
      const x = base[k];
      batches[k] = x.b.map(([date, qty, price, unknown]) => ({ date, ref: "Older stock", qty, remaining: qty, price, unknownCost: unknown ? true : void 0 }));
      if (x.last) last[k] = x.last;
      if (x.owed) debts[k] = [{ qty: x.owed }];
    });
    const ev = events.slice().sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : rank(a) !== rank(b) ? rank(a) - rank(b) : a.bill && a.ref !== b.ref ? a.ref < b.ref ? -1 : 1 : 0);
    for (const e of ev) {
      if (!e.qty) continue;
      const q = batches[e.key] || (batches[e.key] = []);
      if (e.kind === "in") {
        let price = e.price, unknown = false, ref = e.ref;
        if (e.auto) {
          const p = (_b = (_a = e.back ? lastOut[e.key] : void 0) != null ? _a : last[e.key]) != null ? _b : listPrice(e.key);
          if (p === void 0) unknown = true;
          else {
            price = p;
            ref += " (cost taken automatically)";
          }
        } else if (e.price > 0) last[e.key] = e.price;
        const b = { date: e.date, ref, qty: e.qty, remaining: e.qty, price, unknownCost: unknown || void 0 };
        cost[e.id] = r2(e.qty * price);
        const d = debts[e.key];
        while (d && d.length && b.remaining > 0) {
          const take = Math.min(b.remaining, d[0].qty);
          b.remaining = q6(b.remaining - take);
          d[0].qty = q6(d[0].qty - take);
          if (d[0].id) cost[d[0].id] = r2((cost[d[0].id] || 0) + take * price);
          if (d[0].qty <= 0) d.shift();
        }
        q.push(b);
        continue;
      }
      let need2 = e.qty, c2 = 0;
      for (const b of q) {
        if (need2 <= 0) break;
        const take = Math.min(b.remaining, need2);
        b.remaining = q6(b.remaining - take);
        need2 = q6(need2 - take);
        c2 += take * b.price;
      }
      cost[e.id] = r2(c2);
      if (need2 > 0) (debts[e.key] || (debts[e.key] = [])).push({ id: e.id, qty: need2 });
      else if (e.qty > 0) lastOut[e.key] = c2 / e.qty;
    }
    const owed = {};
    Object.keys(debts).forEach((k) => {
      const n = q6(debts[k].reduce((a, d) => a + d.qty, 0));
      if (n > 0) owed[k] = n;
    });
    return { batches, cost, last, owed };
  }

  // src/shared/dates.ts
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var p2 = (n) => String(n).padStart(2, "0");
  var IST_MIN = 330;
  var valid = (y, m, d) => {
    if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return false;
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  };
  var iso = (y, m, d) => `${y}-${p2(m)}-${p2(d)}`;
  var monthNo = (s) => MONTHS.findIndex((m) => m.toLowerCase() === s.slice(0, 3).toLowerCase()) + 1;
  var year4 = (y) => y < 100 ? 2e3 + y : y;
  function parseDate(v) {
    if (v == null || v === "") return "";
    const s = String(v).trim();
    let m;
    if (m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/)) return valid(+m[1], +m[2], +m[3]) ? iso(+m[1], +m[2], +m[3]) : s;
    if (m = s.match(/^(\d{1,2})[\s\-\/.]+([A-Za-z]{3,9})[\s\-\/.,]+(\d{2,4})$/)) {
      const mo = monthNo(m[2]), y = year4(+m[3]);
      return mo && valid(y, mo, +m[1]) ? iso(y, mo, +m[1]) : s;
    }
    if (m = s.match(/^(\d{1,2})[\-\/.](\d{1,2})[\-\/.](\d{2,4})$/)) {
      const y = year4(+m[3]);
      return valid(y, +m[2], +m[1]) ? iso(y, +m[2], +m[1]) : s;
    }
    return s;
  }
  function showDate(v) {
    const s = parseDate(v);
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${m[3]}-${MONTHS[+m[2] - 1]}-${m[1]}` : s;
  }
  function showDateTime(v) {
    if (v == null || v === "") return "";
    const t = new Date(String(v));
    if (isNaN(t.getTime()) || !/^\d{4}-\d{2}-\d{2}T/.test(String(v))) return String(v);
    const l = new Date(t.getTime() + IST_MIN * 6e4);
    return `${p2(l.getUTCDate())}-${MONTHS[l.getUTCMonth()]}-${l.getUTCFullYear()} ${p2(l.getUTCHours())}:${p2(l.getUTCMinutes())}:${p2(l.getUTCSeconds())}`;
  }
  function parseDateTime(v) {
    if (v == null || v === "") return "";
    const s = String(v).trim();
    if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(s)) return s;
    const m = s.match(/^(.+?)\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!m) return s;
    const d = parseDate(m[1]).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!d) return s;
    const ms = Date.UTC(+d[1], +d[2] - 1, +d[3], +m[2], +m[3], +(m[4] || 0)) - IST_MIN * 6e4;
    return new Date(ms).toISOString();
  }

  // src/shared/schema.ts
  var c = (key, header, type = "text", dflt = false) => ({ key, header, type, dflt });
  var SYSTEM_COLS = [c("_v", "Version", "num"), c("_at", "Updated At", "datetime"), c("_by", "Updated By")];
  var ACCESS = "#e69138";
  var MASTER = "#38761d";
  var APP = "#999999";
  var TABLES = {
    // ---------- Access & settings (Admin) ----------
    users: {
      sheet: "Users",
      id: "loginId",
      kind: "config",
      color: ACCESS,
      cols: [
        c("loginId", "Login ID"),
        c("password", "Password"),
        c("name", "Full Name"),
        c("role", "Role"),
        c("department", "Department"),
        c("level", "Level", "num"),
        c("reportsTo", "Reports To (Login ID)"),
        c("active", "Active (Yes/No)", "bool", true)
      ]
    },
    roles: {
      sheet: "Roles",
      id: "role",
      kind: "config",
      color: ACCESS,
      cols: [
        c("role", "Role"),
        c("level", "Level", "num"),
        c("approvesAbove", "Approves POs above Rs (blank = not an approver)"),
        c("cPo", "Create & Send POs", "bool"),
        c("cAdvance", "Pay Advances", "bool"),
        c("cReceive", "Receive Goods (Stock In)", "bool"),
        c("cIssue", "Issue Stock (Stock Out)", "bool"),
        c("cAdjust", "Adjust Stock", "bool"),
        c("cPay", "Accept Invoices & Pay", "bool"),
        c("cMaster", "Manage Vendors, Items & Prices", "bool"),
        c("cUsers", "Manage Users", "bool"),
        c("screens", "Screens this role sees (comma separated, or All)")
      ]
    },
    settings: {
      sheet: "Settings",
      id: "key",
      kind: "config",
      color: ACCESS,
      cols: [c("key", "Setting"), c("value", "Value"), c("description", "Meaning")]
    },
    // ---------- Master data (Admin) ----------
    vendors: {
      sheet: "Vendors",
      id: "id",
      kind: "data",
      color: MASTER,
      autoId: "V",
      cols: [
        c("id", "Vendor ID"),
        c("name", "Vendor Name"),
        c("contact", "Contact Person"),
        c("email", "Email"),
        c("whatsapp", "WhatsApp"),
        c("msme", "MSME (Yes/No)", "bool"),
        c("msmeType", "MSME Type"),
        c("udyamNo", "Udyam Registration No"),
        c("gstin", "GSTIN"),
        c("pan", "PAN"),
        c("address", "Address"),
        c("city", "City"),
        c("state", "State"),
        c("paymentTermsDays", "Payment Terms (days)", "num"),
        c("bankName", "Bank Name"),
        c("accountNo", "Bank Account No"),
        c("ifsc", "IFSC"),
        c("active", "Active (Yes/No)", "bool", true)
      ]
    },
    items: {
      sheet: "Items",
      id: "id",
      kind: "data",
      color: MASTER,
      autoId: "I",
      cols: [
        c("id", "Item ID"),
        c("name", "Item Name"),
        c("code", "Item Code"),
        c("group", "Group"),
        c("category", "Category"),
        c("unit", "Unit"),
        c("pack", "Pack Size"),
        c("dailyUse", "Daily Use", "num"),
        c("leadDays", "Lead Time (days)", "num"),
        c("safety", "Safety Factor", "num"),
        c("minStock", "Min Stock (low-stock alert)", "num"),
        c("tax", "Tax % (blank = standard rate)"),
        c("barcode", "Barcodes (optional, comma separated)"),
        c("active", "Active (Yes/No)", "bool", true)
      ]
    },
    prices: {
      sheet: "Prices",
      id: "id",
      kind: "data",
      color: MASTER,
      deriveId: (r) => r.vendorId && r.itemId ? lineKey(r.vendorId, r.itemId, r.brand) : "",
      cols: [
        c("id", "Key (auto)"),
        c("vendorName", "Vendor Name"),
        c("itemName", "Item Name"),
        c("theirName", "Vendor's Item Name (optional)"),
        c("brand", "Brand"),
        c("price", "Agreed Price (Rs)", "num"),
        c("vendorId", "Vendor ID"),
        c("itemId", "Item ID")
      ]
    },
    // ---------- Written by the app ----------
    pos: {
      sheet: "PurchaseOrders",
      id: "id",
      kind: "data",
      color: APP,
      cols: [
        c("poNo", "PO No"),
        c("date", "PO Date", "date"),
        c("vendorName", "Vendor"),
        c("status", "Status"),
        c("advanceStatus", "Advance Status"),
        c("expectedDate", "Expected Delivery", "date"),
        c("advanceRequired", "Advance Required (Yes/No)", "bool"),
        c("advanceAmount", "Advance Amount", "num"),
        c("terms", "Terms & Conditions"),
        c("route", "Approval Route"),
        c("step", "Approval Step", "num"),
        c("sentVia", "Sent Via"),
        c("sentTo", "Sent To"),
        c("poFile", "PO PDF sent (Drive ID)"),
        c("createdBy", "Created By"),
        c("department", "Department"),
        c("vendorId", "Vendor ID"),
        c("id", "PO Key")
      ]
    },
    poLines: {
      sheet: "POLines",
      id: "id",
      kind: "data",
      color: APP,
      deriveId: (r) => r.poId && r.itemId ? lineKey(r.poId, r.itemId, r.brand) : "",
      cols: [
        c("poNo", "PO No"),
        c("itemName", "Item"),
        c("brand", "Brand"),
        c("qty", "Quantity", "num"),
        c("price", "Price", "num"),
        c("queryNote", "Price Query to Admin"),
        c("queryStatus", "Query Status"),
        c("queryBy", "Query Raised By"),
        c("poId", "PO Key"),
        c("itemId", "Item ID"),
        c("id", "Key (auto)")
      ]
    },
    receipts: {
      sheet: "Receipts",
      id: "id",
      kind: "data",
      color: APP,
      cols: [
        c("grnNo", "GRN No"),
        c("type", "Type (Invoice / Opening)"),
        c("poNo", "PO No"),
        c("vendorName", "Vendor"),
        c("invoiceNo", "Invoice No / Reference"),
        c("invoiceDate", "Invoice Date", "date"),
        c("receivedDate", "Received Date (Factory In)", "date"),
        c("subtotal", "Sub-total", "num"),
        c("taxTotal", "Tax", "num"),
        c("other", "Freight / Other", "num"),
        c("grandTotal", "Grand Total", "num"),
        c("advanceAdjusted", "Advance Adjusted", "num"),
        c("payable", "Payable", "num"),
        c("dueDate", "Payment Due Date", "date"),
        c("accepted", "Accepted by Accounts (Yes/No)", "bool"),
        c("acceptedDate", "Accepted Date", "date"),
        c("note", "Note"),
        c("invoiceFile", "Invoice File (Drive ID)"),
        c("createdBy", "Created By"),
        c("poId", "PO Key"),
        c("vendorId", "Vendor ID"),
        c("id", "Receipt Key")
      ]
    },
    payments: {
      sheet: "Payments",
      id: "id",
      kind: "data",
      color: APP,
      cols: [
        c("date", "Payment Date", "date"),
        c("kind", "Type (advance / invoice)"),
        c("vendorName", "Vendor"),
        c("poNo", "PO No"),
        c("amount", "Amount", "num"),
        c("screenshot", "Screenshot (Drive ID)"),
        c("paidBy", "Paid By"),
        c("poId", "PO Key"),
        c("receiptId", "Receipt Key"),
        c("id", "Key")
      ]
    },
    stock: {
      sheet: "Stock",
      id: "id",
      kind: "data",
      color: APP,
      cols: [
        c("date", "Date", "date"),
        c("itemName", "Item"),
        c("brand", "Brand"),
        c("type", "Type (IN / OUT / ADJUST)"),
        c("qty", "Quantity", "num"),
        c("toDept", "Issued To (Dept / Purpose)"),
        c("note", "Note"),
        c("grnNo", "GRN No"),
        c("price", "Price", "num"),
        c("taxRate", "Tax %", "num"),
        c("by", "By"),
        c("itemId", "Item ID"),
        c("receiptId", "Receipt Key"),
        c("id", "Key")
      ]
    },
    log: {
      sheet: "Log",
      id: "id",
      kind: "config",
      color: APP,
      cols: [c("time", "Time", "datetime"), c("user", "User"), c("role", "Role"), c("action", "Action"), c("event", "Event"), c("ref", "PO Key"), c("detail", "Detail"), c("id", "Key")]
    }
  };
  var DATA_TABLES = Object.keys(TABLES).filter((k) => TABLES[k].kind === "data");
  var def = (k) => TABLES[k];
  var allCols = (d) => d.kind === "data" ? [...d.cols, ...SYSTEM_COLS] : d.cols;
  var HIDDEN = {
    users: ["level", "reportsTo"],
    vendors: ["id"],
    items: ["id"],
    prices: ["id", "vendorId", "itemId"],
    pos: ["route", "step", "sentTo", "poFile", "vendorId", "id"],
    poLines: ["queryStatus", "queryBy", "poId", "itemId", "id"],
    receipts: ["invoiceFile", "poId", "vendorId", "id"],
    payments: ["screenshot", "poId", "receiptId", "id"],
    stock: ["itemId", "receiptId", "id"],
    log: ["ref", "id"]
  };
  var NOTES = {
    users: { loginId: "Any short name, e.g. store1. Type a new row to add a person.", password: "Type the password here. After the first sign-in it turns into a long code: that is normal and keeps it secret. To change it, type a new one over it.", role: "Pick from the list. It decides what the person sees and may do.", active: "No = cannot sign in." },
    roles: { screens: "Menu entries for this role, with commas between them.", approvesAbove: "Approves POs above this amount. Blank = does not approve.", cAdjust: "Yes = may count stock and correct it." },
    settings: { value: "Change only this column." },
    vendors: { name: "To add a vendor, just type in the next empty row.", active: "No = hidden in the app. Use this instead of deleting the row." },
    items: {
      name: "To add an item, just type in the next empty row. You may also rename an item here.",
      code: "Your own code. Optional.",
      group: "e.g. Domestic, OKIN, La-Z-Boy",
      dailyUse: "How much is used per day. Leave blank and the app works it out from what is issued.",
      unit: "The unit you pay for. Stock and price are always in this unit. Do not change it once the item has stock: make a new item instead.",
      pack: "Optional, for things bought in one unit and used in another. Examples: 1 roll = 25 mtr   or   1 drum = 25 kg   or   1 sheet = 48 x 72 inch",
      leadDays: "Days from ordering to delivery.",
      safety: "Blank = 1. Maximum stock = daily use x lead time x safety factor.",
      minStock: "The app warns when stock falls to this quantity.",
      tax: "Blank = standard rate.",
      barcode: "Codes printed on the product, with commas between them.",
      active: "No = hidden in the app. Use this instead of deleting the row."
    },
    prices: { vendorName: "Pick from the list.", itemName: "Pick from the list.", theirName: "What this vendor calls the item on its bill, if different from our name.", brand: "Leave blank if there is no brand.", price: "One row for each vendor, item and brand. POs already made keep their old price." },
    payments: { amount: "Numbers only. A wrong entry can be corrected here." },
    stock: { itemName: "You can type a correction in the next empty row: Date, Item, Quantity and a Note.", type: "Blank or ADJUST = correction. OUT = issued. IN is written by goods receipts.", qty: "For a correction: plus adds, minus removes.", price: "Only for opening stock or corrections that add. Purchases take the PO price." }
  };
  var LISTS = {
    users: { role: ["Roles", "Role", "from"] },
    vendors: { msmeType: ["Micro", "Small", "Medium"] },
    items: { group: ["Items", "Group", "from"], category: ["Items", "Category", "from"], unit: ["pcs", "mtr", "kg", "set", "pkt", "roll", "box", "sheet", "ltr", "bundle", "drum", "pair"] },
    prices: { vendorName: ["Vendors", "Vendor Name", "from"], itemName: ["Items", "Item Name", "from"] },
    stock: { itemName: ["Items", "Item Name", "from"], type: ["ADJUST", "OUT", "IN"] }
  };
  var WIDE = /name|terms|address|description|meaning|screens|note|detail|^value$/i;
  function dressOf(k) {
    return allCols(def(k)).map((col) => {
      var _a, _b;
      const l = (_a = LISTS[k]) == null ? void 0 : _a[col.key];
      return {
        header: col.header,
        note: (_b = NOTES[k]) == null ? void 0 : _b[col.key],
        hide: col.key.charAt(0) === "_" || (HIDDEN[k] || []).indexOf(col.key) >= 0,
        list: col.type === "bool" ? ["Yes", "No"] : l && l[2] !== "from" ? l : void 0,
        from: l && l[2] === "from" ? [l[0], l[1]] : void 0,
        num: col.type === "num",
        money: col.type === "num" && /price|amount|total|payable|^tax$|adjusted|above/i.test(col.key),
        width: WIDE.test(col.key) || k === "poLines" && col.key === "itemName" ? 240 : 120
      };
    });
  }
  var truthy = (v) => v === true || /^(yes|y|true|1)$/i.test(String(v != null ? v : "").trim());
  function fromSheet(d, raw) {
    const e = {};
    for (const col of allCols(d)) {
      const v = raw[col.header];
      const blank = v === "" || v == null;
      if (col.type === "num") {
        const n = blank ? 0 : typeof v === "number" ? v : Number(String(v).replace(/₹|rs\.?|[,\s]/gi, ""));
        if (Number.isNaN(n)) (e.__bad = e.__bad || []).push(col.header);
        e[col.key] = n || 0;
      } else if (col.type === "date") e[col.key] = blank ? "" : parseDate(v);
      else if (col.type === "datetime") e[col.key] = blank ? "" : parseDateTime(v);
      else if (col.type === "bool") e[col.key] = blank && col.dflt ? true : truthy(v);
      else e[col.key] = blank ? "" : String(v).trim();
    }
    if (!e[d.id] && d.deriveId) e[d.id] = d.deriveId(e);
    return e;
  }
  function toSheet(d, e) {
    const r = {};
    for (const col of allCols(d)) {
      const v = e[col.key];
      if (col.type === "bool") r[col.header] = v ? "Yes" : "No";
      else if (col.type === "num") r[col.header] = v == null || v === "" ? "" : Number(v);
      else if (col.type === "date") r[col.header] = showDate(v);
      else if (col.type === "datetime") r[col.header] = showDateTime(v);
      else r[col.header] = v == null ? "" : String(v);
    }
    return r;
  }

  // src/shared/sha256.ts
  var K = [
    1116352408,
    1899447441,
    3049323471,
    3921009573,
    961987163,
    1508970993,
    2453635748,
    2870763221,
    3624381080,
    310598401,
    607225278,
    1426881987,
    1925078388,
    2162078206,
    2614888103,
    3248222580,
    3835390401,
    4022224774,
    264347078,
    604807628,
    770255983,
    1249150122,
    1555081692,
    1996064986,
    2554220882,
    2821834349,
    2952996808,
    3210313671,
    3336571891,
    3584528711,
    113926993,
    338241895,
    666307205,
    773529912,
    1294757372,
    1396182291,
    1695183700,
    1986661051,
    2177026350,
    2456956037,
    2730485921,
    2820302411,
    3259730800,
    3345764771,
    3516065817,
    3600352804,
    4094571909,
    275423344,
    430227734,
    506948616,
    659060556,
    883997877,
    958139571,
    1322822218,
    1537002063,
    1747873779,
    1955562222,
    2024104815,
    2227730452,
    2361852424,
    2428436474,
    2756734187,
    3204031479,
    3329325298
  ];
  function utf8(s) {
    const out = [];
    for (let i = 0; i < s.length; i++) {
      let cp = s.charCodeAt(i);
      if (cp >= 55296 && cp < 56320 && i + 1 < s.length) cp = 65536 + (cp - 55296 << 10) + (s.charCodeAt(++i) - 56320);
      if (cp < 128) out.push(cp);
      else if (cp < 2048) out.push(192 | cp >> 6, 128 | cp & 63);
      else if (cp < 65536) out.push(224 | cp >> 12, 128 | cp >> 6 & 63, 128 | cp & 63);
      else out.push(240 | cp >> 18, 128 | cp >> 12 & 63, 128 | cp >> 6 & 63, 128 | cp & 63);
    }
    return out;
  }
  function sha256(msg) {
    const b = utf8(msg);
    const bitLen = b.length * 8;
    b.push(128);
    while (b.length % 64 !== 56) b.push(0);
    for (let i = 7; i >= 0; i--) b.push(i >= 4 ? 0 : bitLen >>> i * 8 & 255);
    const H = [1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225];
    const w = new Array(64);
    const rr = (x, n) => x >>> n | x << 32 - n;
    for (let o = 0; o < b.length; o += 64) {
      for (let i = 0; i < 16; i++) w[i] = b[o + i * 4] << 24 | b[o + i * 4 + 1] << 16 | b[o + i * 4 + 2] << 8 | b[o + i * 4 + 3];
      for (let i = 16; i < 64; i++) {
        const s0 = rr(w[i - 15], 7) ^ rr(w[i - 15], 18) ^ w[i - 15] >>> 3;
        const s1 = rr(w[i - 2], 17) ^ rr(w[i - 2], 19) ^ w[i - 2] >>> 10;
        w[i] = w[i - 16] + s0 + w[i - 7] + s1 | 0;
      }
      let [a, bb, c2, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const t1 = h + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + (e & f ^ ~e & g) + K[i] + w[i] | 0;
        const t2 = (rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + (a & bb ^ a & c2 ^ bb & c2) | 0;
        h = g;
        g = f;
        f = e;
        e = d + t1 | 0;
        d = c2;
        c2 = bb;
        bb = a;
        a = t1 + t2 | 0;
      }
      H[0] = H[0] + a | 0;
      H[1] = H[1] + bb | 0;
      H[2] = H[2] + c2 | 0;
      H[3] = H[3] + d | 0;
      H[4] = H[4] + e | 0;
      H[5] = H[5] + f | 0;
      H[6] = H[6] + g | 0;
      H[7] = H[7] + h | 0;
    }
    return H.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
  }

  // src/shared/screens.ts
  var ALL_SCREENS = ["Dashboard", "Purchase Orders", "Goods Receipt", "Stock", "Accounts", "Vendors", "Items & Prices", "Users & Access"];
  var DEFAULT_SCREENS = {
    Admin: ALL_SCREENS,
    "Factory Head": ["Dashboard", "Purchase Orders", "Stock", "Accounts"],
    Purchase: ["Dashboard", "Purchase Orders", "Stock", "Accounts", "Vendors", "Items & Prices"],
    Accounts: ["Dashboard", "Purchase Orders", "Stock", "Accounts", "Vendors"],
    Inventory: ["Dashboard", "Purchase Orders", "Goods Receipt", "Stock"]
  };
  var PREVIOUS_DEFAULT_SCREENS = {
    "Factory Head": [["Dashboard", "Purchase Orders", "Stock"]],
    Purchase: [["Dashboard", "Purchase Orders", "Stock", "Vendors", "Items & Prices"]],
    Accounts: [["Dashboard", "Purchase Orders", "Accounts", "Vendors"]]
  };
  var FALLBACK_SCREENS = ["Dashboard", "Purchase Orders"];
  function parseScreens(cell, roleName, level, adminLevel) {
    var _a;
    if (level >= adminLevel) return ALL_SCREENS;
    const text = String(cell != null ? cell : "").trim();
    if (!text) return (_a = DEFAULT_SCREENS[roleName]) != null ? _a : FALLBACK_SCREENS;
    if (/^all$/i.test(text)) return ALL_SCREENS;
    const wanted = text.split(/[,;|]/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    const out = ALL_SCREENS.filter((s) => wanted.includes(s.toLowerCase()));
    return out.includes("Dashboard") ? out : ["Dashboard", ...out];
  }

  // src/shared/seed.ts
  var caps = (...on) => Object.fromEntries(["cPo", "cAdvance", "cReceive", "cIssue", "cAdjust", "cPay", "cMaster", "cUsers"].map((k) => [k, on.includes(k)]));
  function configSeed() {
    return {
      roles: [
        // Admin does everything: second-level approver for POs above Rs 10 Lac, vendors/items/prices, stock corrections, users
        { role: "Admin", level: 5, approvesAbove: "1000000", ...caps("cPo", "cAdvance", "cReceive", "cIssue", "cAdjust", "cPay", "cMaster", "cUsers") },
        { role: "Factory Head", level: 3, approvesAbove: "0", ...caps() },
        { role: "Purchase", level: 2, approvesAbove: "", ...caps("cPo") },
        { role: "Accounts", level: 2, approvesAbove: "", ...caps("cAdvance", "cPay") },
        { role: "Inventory", level: 1, approvesAbove: "", ...caps("cReceive", "cIssue") }
      ].map((r) => {
        var _a;
        return { ...r, screens: ((_a = DEFAULT_SCREENS[r.role]) != null ? _a : []).join(", ") };
      }),
      // One starter login with NO password: the admin types one into the Users tab before first use.
      users: [{ loginId: "admin", password: "", name: "Administrator", role: "Admin", department: "Management", level: 5, reportsTo: "", active: true }],
      settings: [
        { key: "CompanyName", value: "Little Nap Recliners", description: "Shown in the app header" },
        { key: "MsmeMaxDays", value: "45", description: "Maximum payment days for MSME vendors" },
        { key: "TaxRates", value: "0,5,18", description: "Tax rates offered at goods receipt (%)" },
        { key: "InvoiceTolerance", value: "1", description: "Allowed difference (Rs) between system total and invoice total" },
        { key: "ExtraReceivePercent", value: "5", description: "How much more than ordered the store may receive (%). More than this only the Admin can receive" },
        { key: "RecentMonths", value: "6", description: 'The app loads settled POs/stock from the last N months (open items always load). "Show older" in the app shows everything' },
        { key: "PoSignatory", value: "Authorised Signatory", description: "Text under the signature line on the PO" },
        { key: "PoTerms", value: "Please quote the PO number on every invoice, delivery challan and correspondence.|Goods are subject to inspection and acceptance at our factory. Rejected goods will be returned or replaced at the supplier's cost.|Invoices must carry GSTIN, HSN code, PO number and the vendor's bank details. Payment is released after invoice acceptance, as per the payment terms above.|MSME suppliers are paid within the period required by law (maximum 45 days).", description: "Standard terms printed on every PO. Use | between points" },
        { key: "DriveFolderId", value: "", description: "Drive folder for uploads (filled in automatically)" }
      ]
    };
  }

  // src/shared/approval.ts
  function approversOf(roles) {
    return roles.filter((r) => {
      var _a;
      return String((_a = r.approvesAbove) != null ? _a : "").trim() !== "" && Number.isFinite(Number(r.approvesAbove));
    }).map((r) => ({ role: r.role, above: Number(r.approvesAbove), level: Number(r.level) || 0 })).sort((a, b) => a.above - b.above || a.level - b.level);
  }
  function routeFor(approvers, value) {
    const out = [];
    approvers.filter((a) => value > a.above).forEach((a) => {
      if (out.indexOf(a.role) < 0) out.push(a.role);
    });
    return out;
  }

  // src/shared/version.ts
  var SERVER_VERSION = 7;

  // src/shared/sample.ts
  var SAMPLE_PASSWORD = "Demo@1234";
  var SAMPLE_USER_PREFIX = "demo.";
  var addDays = (base, n) => {
    const d = /* @__PURE__ */ new Date(base + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  var r22 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
  function sampleUsers() {
    const u = (id, name, role, department, level) => ({ loginId: SAMPLE_USER_PREFIX + id, password: SAMPLE_PASSWORD, name, role, department, level, reportsTo: "admin", active: true });
    return [
      u("purchase", "Demo Purchase", "Purchase", "Purchase", 2),
      u("factory", "Demo Factory Head", "Factory Head", "Factory", 3),
      u("accounts", "Demo Accounts", "Accounts", "Accounts", 2),
      u("store", "Demo Store", "Inventory", "Factory", 1)
    ];
  }
  function sampleData(t) {
    const D = (n) => addDays(t, n);
    const iso2 = (n) => D(n) + "T10:00:00.000Z";
    const itemSpec = [
      ["I1", "Recliner mechanism (manual)", "pcs", "Mechanism", 50, true],
      ["I2", "Recliner mechanism (motorised)", "pcs", "Mechanism", 20, true],
      ["I3", "Foam sheet 40D", "sheet", "Foam", 100, true],
      ["I4", "Leatherette fabric", "m", "Fabric", 300, true],
      ["I5", "Wooden frame set", "set", "Wood", 40, true],
      ["I6", "Packing carton", "pcs", "Packing", 100, true],
      ["I7", "Steel spring set", "set", "Hardware", 0, true],
      ["I8", "Headrest cushion", "pcs", "Foam", 0, true],
      ["I9", "Velvet fabric", "m", "Fabric", 0, true],
      ["I10", "Staples box", "pcs", "Hardware", 0, true],
      ["I11", "Adhesive 20L", "can", "Consumable", 0, true],
      ["I12", "Castor wheel set (old model)", "set", "Hardware", 0, false]
    ];
    const iName = Object.fromEntries(itemSpec.map((i) => [i[0], i[1]]));
    const vendorSpec = [
      ["V1", "Sharma Mechanisms Pvt Ltd", "Rakesh Sharma", "Delhi", "Delhi", true, "Small", 30, "HDFC Bank", "50100011112222", true],
      ["V2", "Foam & Fabric Traders", "Anita Verma", "Gurugram", "Haryana", false, "", 45, "ICICI Bank", "000405001234", true],
      ["V3", "Kailash Timber Works", "Kailash Rao", "Saharanpur", "Uttar Pradesh", true, "Micro", 15, "SBI", "30000111222", true],
      ["V4", "Bharat Foam Industries", "Mohan Lal", "Panipat", "Haryana", false, "", 30, "Axis Bank", "917020012345", true],
      ["V5", "Royal Leather House", "Sana Khan", "Agra", "Uttar Pradesh", true, "Medium", 30, "PNB", "1234002100005678", true],
      ["V6", "Delhi Hardware Mart", "Vikas Gupta", "Delhi", "Delhi", false, "", 30, "Kotak Bank", "2345678901", true],
      ["V7", "Old Supplier (not used now)", "N/A", "Jaipur", "Rajasthan", false, "", 30, "", "", false]
    ];
    const vName = Object.fromEntries(vendorSpec.map((v) => [v[0], v[1]]));
    const vendorOf = Object.fromEntries(vendorSpec.map((v) => [v[0], { msme: v[5], terms: v[7] }]));
    const priceSpec = [
      ["V1", "I1", "MotionPro", 2400],
      ["V1", "I2", "MotionPro", 6800],
      ["V2", "I3", "ComfortPlus", 1850],
      ["V2", "I3", "SoftRest", 1925],
      ["V4", "I3", "Duraflex", 1790],
      ["V6", "I3", "SoftRest", 1880],
      ["V2", "I4", "Luxe", 420],
      ["V5", "I4", "Royal", 395],
      ["V3", "I5", "", 3200],
      ["V3", "I6", "", 95],
      ["V6", "I6", "", 102],
      ["V6", "I7", "SteelCo", 650],
      ["V4", "I8", "Duraflex", 310],
      ["V2", "I8", "ComfortPlus", 330],
      ["V5", "I9", "Royal", 520],
      ["V2", "I9", "Luxe", 540],
      ["V6", "I10", "", 180],
      ["V4", "I11", "BondFast", 2100],
      ["V6", "I11", "BondFast", 2250]
    ];
    const price = (v, i, brand) => priceSpec.find((p) => p[0] === v && p[1] === i && p[2] === brand)[3];
    const P = "Demo Purchase", F = "Demo Factory Head", A = "Demo Accounts", S = "Demo Store", H = "Administrator";
    const pos = [
      {
        n: 1,
        vendor: "V6",
        date: -60,
        lines: [["I6", "", 400]],
        status: "Sent to Vendor",
        route: ["Factory Head"],
        step: 1,
        advance: 0,
        advStatus: "Not Required",
        expected: -45,
        sent: -58,
        terms: "Delivery at factory gate.",
        events: [[-60, P, "Draft created and submitted for approval"], [-59, F, "Approved"], [-58, P, "Sent to vendor via Email"], [-55, S, "Goods received, invoice DH-221"], [-53, A, "Invoice accepted"], [-40, A, "Paid 48144 against invoice"]]
      },
      {
        n: 2,
        vendor: "V1",
        date: -48,
        lines: [["I1", "MotionPro", 200]],
        status: "Sent to Vendor",
        route: ["Factory Head"],
        step: 1,
        advance: 1e5,
        advStatus: "Advance Paid",
        expected: -30,
        sent: -45,
        terms: "30 days credit. 50% advance.",
        events: [[-48, P, "Draft created and submitted for approval"], [-47, F, "Approved"], [-46, A, "Advance Paid: 100000"], [-45, P, "Sent to vendor via Email"], [-35, S, "Goods received, invoice SM/114 (120 of 200 pcs)"], [-33, A, "Invoice accepted"], [-20, A, "Part payment 150000 against invoice SM/114 (balance 89840 is overdue)"]]
      },
      {
        n: 3,
        vendor: "V2",
        date: -28,
        lines: [["I3", "ComfortPlus", 300], ["I4", "Luxe", 800]],
        status: "Sent to Vendor",
        route: ["Factory Head"],
        step: 1,
        advance: 0,
        advStatus: "Not Required",
        expected: -12,
        sent: -26,
        terms: "Delivery within 15 days.",
        events: [[-28, P, "Draft created and submitted for approval"], [-27, F, "Approved"], [-26, P, "Sent to vendor via WhatsApp"], [-20, S, "Goods received, invoice FF-778"], [-18, A, "Invoice accepted"], [-8, A, "Paid 500000 against invoice"]]
      },
      {
        n: 4,
        vendor: "V3",
        date: -14,
        lines: [["I5", "", 100], ["I6", "", 500]],
        status: "Sent to Vendor",
        route: ["Factory Head"],
        step: 1,
        advance: 0,
        advStatus: "Not Required",
        expected: 3,
        sent: -12,
        terms: "Part delivery allowed.",
        events: [[-14, P, "Draft created and submitted for approval"], [-13, F, "Approved"], [-12, P, "Sent to vendor via Email"], [-2, S, "Goods received, invoice KT-5502 (60 of 100 sets)"]]
      },
      {
        n: 5,
        vendor: "V3",
        date: -7,
        lines: [["I6", "", 600]],
        status: "Sent to Vendor",
        route: ["Factory Head"],
        step: 1,
        advance: 0,
        advStatus: "Not Required",
        expected: 5,
        sent: -5,
        terms: "",
        events: [[-7, P, "Draft created and submitted for approval"], [-6, F, "Approved"], [-5, P, "Sent to vendor via Email"], [-1, S, "Price query raised to Admin: Vendor invoice shows Rs 99 per carton, PO says Rs 95"]]
      },
      {
        n: 6,
        vendor: "V2",
        date: -6,
        lines: [["I8", "ComfortPlus", 200]],
        status: "Rejected",
        route: ["Factory Head"],
        step: 0,
        advance: 0,
        advStatus: "Not Required",
        expected: 10,
        terms: "",
        events: [[-6, P, "Draft created and submitted for approval"], [-5, F, "Not approved \u2013 Duraflex headrests from Bharat Foam are cheaper, please re-raise"]]
      },
      {
        n: 7,
        vendor: "V5",
        date: -4,
        lines: [["I4", "Royal", 1500], ["I9", "Royal", 800]],
        status: "Pending Admin",
        route: ["Factory Head", "Admin"],
        step: 1,
        advance: 2e5,
        advStatus: "Not Required",
        expected: 20,
        terms: "20% advance, balance 30 days.",
        events: [[-4, P, "Draft created and submitted for approval"], [-3, F, "Approved \u2013 OK to proceed, needs the Admin since above Rs 10 Lac"]]
      },
      {
        n: 8,
        vendor: "V6",
        date: -2,
        lines: [["I7", "SteelCo", 100], ["I10", "", 50]],
        status: "Approved",
        route: ["Factory Head"],
        step: 1,
        advance: 3e4,
        advStatus: "Requested",
        expected: 12,
        terms: "Advance before dispatch.",
        events: [[-2, P, "Draft created and submitted for approval"], [-1, F, "Approved"], [-1, "System", "Advance request sent to Accounts"]]
      },
      {
        n: 9,
        vendor: "V4",
        date: -1,
        lines: [["I3", "Duraflex", 200], ["I11", "BondFast", 20]],
        status: "Pending Factory Head",
        route: ["Factory Head"],
        step: 0,
        advance: 0,
        advStatus: "Not Required",
        expected: 14,
        terms: "",
        events: [[-1, P, "Draft created and submitted for approval"]]
      },
      {
        n: 10,
        vendor: "V1",
        date: 0,
        lines: [["I2", "MotionPro", 25]],
        status: "Draft",
        route: [],
        step: 0,
        advance: 0,
        advStatus: "Not Required",
        expected: 21,
        terms: "",
        events: [[0, P, "Draft created"]]
      }
    ];
    const poNo = (n) => "PO-" + String(n).padStart(4, "0");
    const lineRows = [];
    const logRows = [];
    let lg = 0;
    const poRows = pos.map((p) => {
      p.lines.forEach(([item, brand, qty]) => lineRows.push({
        id: lineKey(`po${p.n}`, item, brand),
        poId: `po${p.n}`,
        poNo: poNo(p.n),
        itemId: item,
        itemName: iName[item],
        brand,
        qty,
        price: price(p.vendor, item, brand),
        queryNote: p.n === 5 ? "Vendor invoice shows Rs 99 per carton, PO says Rs 95" : "",
        queryStatus: p.n === 5 ? "Open" : "",
        queryBy: p.n === 5 ? S : ""
      }));
      p.events.forEach(([d, who, text]) => logRows.push({ id: "lg" + ++lg, time: iso2(d), user: who, role: "", action: "sample", event: text, ref: `po${p.n}`, detail: "sample data" }));
      const sentVia = p.n === 3 ? "WhatsApp" : p.sent !== void 0 ? "Email" : "";
      return {
        id: `po${p.n}`,
        poNo: poNo(p.n),
        date: D(p.date),
        vendorId: p.vendor,
        vendorName: vName[p.vendor],
        terms: p.terms,
        advanceRequired: p.advance > 0,
        advanceAmount: p.advance,
        expectedDate: D(p.expected),
        status: p.status,
        advanceStatus: p.advStatus,
        route: p.route.join(","),
        step: p.step,
        sentVia,
        sentTo: sentVia === "Email" ? p.vendor.toLowerCase() + "@example.com" : sentVia === "WhatsApp" ? "9198000000" + p.vendor.slice(1) : "",
        createdBy: P,
        department: "Purchase"
      };
    });
    const rcs = [
      { id: "r1", po: 1, grn: 1, inv: "DH-221", date: -55, lines: [["I6", "", 400, 18]], advAdj: 0, accepted: -53 },
      { id: "r2", po: 2, grn: 2, inv: "SM/114", date: -35, lines: [["I1", "MotionPro", 120, 18]], advAdj: 1e5, accepted: -33 },
      { id: "r3", po: 3, grn: 3, inv: "FF-778", date: -20, lines: [["I3", "ComfortPlus", 300, 18], ["I4", "Luxe", 800, 18]], advAdj: 0, accepted: -18 },
      { id: "r4", po: 4, grn: 4, inv: "KT-5502", date: -2, lines: [["I5", "", 60, 18]], advAdj: 0 }
    ];
    const receiptRows = [], stockRows = [];
    const payable = {};
    for (const r of rcs) {
      const po = pos.find((p) => p.n === r.po);
      const priced = r.lines.map(([item, brand, qty, tax2]) => ({ item, brand, qty, tax: tax2, price: price(po.vendor, item, brand) }));
      const sub = r22(priced.reduce((a, l) => a + l.qty * l.price, 0));
      const tax = r22(priced.reduce((a, l) => a + l.qty * l.price * l.tax / 100, 0));
      const vi = vendorOf[po.vendor];
      payable[r.id] = r22(sub + tax - r.advAdj);
      receiptRows.push({
        id: r.id,
        grnNo: "GRN-" + String(r.grn).padStart(4, "0"),
        type: "Invoice",
        poId: `po${po.n}`,
        poNo: poNo(po.n),
        vendorId: po.vendor,
        vendorName: vName[po.vendor],
        invoiceNo: r.inv,
        invoiceDate: D(r.date),
        receivedDate: D(r.date),
        subtotal: sub,
        taxTotal: tax,
        grandTotal: r22(sub + tax),
        advanceAdjusted: r.advAdj,
        payable: payable[r.id],
        dueDate: addDays(D(r.date), vi.msme ? Math.min(vi.terms, 45) : vi.terms),
        accepted: r.accepted !== void 0,
        acceptedDate: r.accepted !== void 0 ? D(r.accepted) : "",
        invoiceFile: "",
        createdBy: S
      });
      priced.forEach((l) => stockRows.push({
        id: lineKey(r.id, l.item, l.brand),
        date: D(r.date),
        itemId: l.item,
        itemName: iName[l.item],
        brand: l.brand,
        type: "IN",
        qty: l.qty,
        receiptId: r.id,
        grnNo: "GRN-" + String(r.grn).padStart(4, "0"),
        price: l.price,
        taxRate: l.tax,
        toDept: "",
        note: "",
        by: S
      }));
    }
    const opening = (id, vendor, ref, amount, due) => ({
      id,
      grnNo: "",
      type: "Opening",
      poId: "",
      poNo: "",
      vendorId: vendor,
      vendorName: vName[vendor],
      invoiceNo: ref,
      invoiceDate: D(-40),
      receivedDate: D(-40),
      subtotal: amount,
      taxTotal: 0,
      grandTotal: amount,
      advanceAdjusted: 0,
      payable: amount,
      dueDate: D(due),
      accepted: true,
      acceptedDate: D(-40),
      invoiceFile: "",
      createdBy: A
    });
    receiptRows.push(opening("ob1", "V3", "Old bill KT-2291 (before this system)", 85e3, -12), opening("ob2", "V2", "Old bill FF-0912 (before this system)", 42e3, 10));
    const pay = (id, kind, poN, receiptId, amount, date, vendor) => ({
      id,
      kind,
      poId: poN ? `po${poN}` : "",
      poNo: poN ? poNo(poN) : "",
      receiptId,
      vendorName: vName[vendor],
      amount,
      date: D(date),
      screenshot: "",
      paidBy: A
    });
    const paymentRows = [
      pay("pay1", "invoice", 1, "r1", payable.r1, -40, "V6"),
      pay("pay2", "advance", 2, "", 1e5, -46, "V1"),
      pay("pay3", "invoice", 2, "r2", 15e4, -20, "V1"),
      // part payment: leaves an overdue MSME balance
      pay("pay4", "invoice", 3, "r3", 5e5, -8, "V2"),
      pay("pay5", "invoice", null, "ob2", 1e4, -3, "V2")
    ];
    const mv = (id, d, item, brand, type, qty, toDept, note, by) => ({ id, date: D(d), itemId: item, itemName: iName[item], brand, type, qty, receiptId: "", grnNo: "", price: 0, taxRate: 0, toDept, note, by });
    const opening60 = (id, item, brand, qty) => mv(id, -62, item, brand, "ADJUST", qty, "", "Opening stock", H);
    stockRows.push(
      opening60("os1", "I1", "MotionPro", 30),
      opening60("os2", "I2", "MotionPro", 12),
      opening60("os3", "I3", "ComfortPlus", 40),
      opening60("os3b", "I3", "Duraflex", 30),
      opening60("os4", "I4", "Luxe", 100),
      opening60("os5", "I5", "", 25),
      opening60("os6", "I6", "", 150),
      opening60("os7", "I7", "SteelCo", 60),
      opening60("os8", "I8", "Duraflex", 80),
      opening60("os9", "I9", "Royal", 200),
      opening60("os10", "I10", "", 20),
      opening60("os11", "I11", "BondFast", 5),
      mv("o1", -15, "I1", "MotionPro", "OUT", 60, "Production", "Batch 14", S),
      mv("o2", -3, "I1", "MotionPro", "OUT", 50, "Assembly", "", S),
      mv("o3", -6, "I2", "MotionPro", "OUT", 4, "Production", "Motorised model", S),
      mv("o4", -10, "I3", "ComfortPlus", "OUT", 120, "Production", "", S),
      mv("o5", -9, "I3", "ComfortPlus", "ADJUST", -5, "", "Damaged in handling", H),
      mv("o6", -8, "I4", "Luxe", "OUT", 250, "Cutting", "Batch 14", S),
      mv("o7", -1, "I5", "", "OUT", 30, "Assembly", "", S),
      mv("o8", -5, "I6", "", "OUT", 200, "Packing", "", S),
      mv("o9", -7, "I8", "Duraflex", "OUT", 30, "Assembly", "", S)
    );
    const sys = (rows) => rows.map((r) => ({ ...r, _v: 1, _at: iso2(0), _by: "sample" }));
    return {
      items: sys(itemSpec.map((i) => ({ id: i[0], name: i[1], unit: i[2], category: i[3], minStock: i[4], active: i[5] }))),
      vendors: sys(vendorSpec.map((v) => ({
        id: v[0],
        name: v[1],
        contact: v[2],
        email: v[0].toLowerCase() + "@example.com",
        whatsapp: "9198000000" + v[0].slice(1),
        msme: v[5],
        msmeType: v[6],
        udyamNo: v[5] ? `UDYAM-${v[4].slice(0, 2).toUpperCase()}-01-000000${v[0].slice(1)}` : "",
        gstin: `07AAAAA000${v[0].slice(1)}A1Z5`,
        pan: `AAAAA000${v[0].slice(1)}A`,
        address: "Industrial Area, Plot " + v[0].slice(1),
        city: v[3],
        state: v[4],
        paymentTermsDays: v[7],
        bankName: v[8],
        accountNo: v[9],
        ifsc: "BANK0001234",
        active: v[10]
      }))),
      prices: sys(priceSpec.map(([v, i, brand, p]) => ({ id: lineKey(v, i, brand), vendorId: v, vendorName: vName[v], itemId: i, itemName: iName[i], brand, price: p }))),
      pos: sys(poRows),
      poLines: sys(lineRows),
      receipts: sys(receiptRows),
      payments: sys(paymentRows),
      stock: sys(stockRows),
      log: logRows
    };
  }

  // src/shared/core.ts
  var ApiError = class extends Error {
    constructor(message, code = "ERROR") {
      super(message);
      this.code = code;
    }
  };
  var SESSION_TTL = 6 * 3600;
  var MAX_FAILS = 5;
  var LOCK_SECONDS = 15 * 60;
  var MAX_FILE_BYTES = 8 * 1024 * 1024;
  var ADMIN_LEVEL = 5;
  var CAPS = {
    cPo: ["po.save", "po.submit", "po.send", "po.close", "query.raise"],
    cAdvance: ["advance.pay"],
    cReceive: ["receipt.create", "receipt.correct", "query.raise"],
    cIssue: ["stock.issue", "stock.return"],
    cAdjust: ["stock.adjust", "receipt.correct"],
    cPay: ["invoice.accept", "payment.make", "opening.add"],
    cMaster: ["master.manage"],
    cUsers: ["users.manage"]
  };
  var ACTIONS = {
    "po.save": { tables: ["pos", "poLines"], edit: ["pos", "poLines"] },
    "po.submit": { tables: ["pos"], edit: ["pos"] },
    "po.approve": { tables: ["pos"], edit: ["pos"] },
    "po.reject": { tables: ["pos"], edit: ["pos"] },
    "po.send": { tables: ["pos"], edit: ["pos"] },
    "advance.pay": { tables: ["pos", "payments"], edit: ["pos"] },
    "po.close": { tables: ["pos"], edit: ["pos"] },
    "receipt.create": { tables: ["receipts", "stock", "pos"], edit: ["pos"] },
    "receipt.correct": { tables: ["receipts", "stock"], edit: ["receipts", "stock"] },
    "invoice.accept": { tables: ["receipts"], edit: ["receipts"] },
    "payment.make": { tables: ["payments"], edit: [] },
    "opening.add": { tables: ["receipts"], edit: [] },
    "query.raise": { tables: ["poLines"], edit: ["poLines"] },
    "stock.issue": { tables: ["stock"], edit: [] },
    "stock.return": { tables: ["stock"], edit: [] },
    "stock.adjust": { tables: ["stock"], edit: [] },
    "master.manage": { tables: ["vendors", "items", "prices", "poLines"], edit: ["vendors", "items", "prices", "poLines"] }
  };
  var DELETABLE = { "po.save": ["poLines"], "master.manage": ["prices"] };
  var APPLY_ORDER = ["vendors", "items", "prices", "pos", "poLines", "receipts", "payments", "stock"];
  var Db = class {
    constructor(host) {
      this.host = host;
      this.cache = {};
      /** How to take back what this request has written so far (a save is all or nothing). */
      this.undo = null;
    }
    rows(k) {
      if (!this.cache[k]) {
        const d = def(k);
        this.cache[k] = this.host.read(d.sheet).map((raw) => {
          var _a;
          return { ...fromSheet(d, raw), __row: raw.__row, __key: String((_a = raw[this.idHeader(k)]) != null ? _a : "").trim() };
        });
      }
      return this.cache[k];
    }
    idHeader(k) {
      const d = def(k);
      return allCols(d).filter((c2) => c2.key === d.id)[0].header;
    }
    was(k, r) {
      return { header: this.idHeader(k), value: r.__key || "" };
    }
    /** Runs the writes; if one of them fails, everything written before it is put back. */
    atomic(fn) {
      this.undo = [];
      try {
        fn();
      } catch (e) {
        const list = this.undo.reverse();
        this.undo = null;
        list.forEach((f) => {
          try {
            f();
          } catch {
          }
        });
        throw e;
      }
      this.undo = null;
    }
    find(k, id) {
      return id ? this.rows(k).find((r) => r[def(k).id] === id) : void 0;
    }
    put(k, e) {
      const d = def(k);
      const rows = this.rows(k);
      const i = rows.findIndex((r) => r[d.id] === e[d.id]);
      if (i >= 0) {
        const old = rows[i], back = toSheet(d, old);
        if (this.undo) this.undo.push(() => this.host.update(d.sheet, old.__row, back, { header: this.idHeader(k), value: String(e[d.id]) }));
        this.host.update(d.sheet, old.__row, toSheet(d, e), this.was(k, old));
        rows[i] = { ...e, __row: old.__row, __key: e[d.id] };
      } else {
        const at = this.host.append(d.sheet, toSheet(d, e));
        if (this.undo) this.undo.push(() => this.host.remove(d.sheet, at, { header: this.idHeader(k), value: String(e[d.id]) }));
        rows.push({ ...e, __row: at, __key: e[d.id] });
      }
    }
    /** Many rows of one table: new ones are written with one call, changed ones after a single read (a stock count or import would otherwise take minutes). */
    putAll(k, list) {
      const d = def(k);
      const rows = this.rows(k);
      const at = new Map(rows.map((r, i) => [r[d.id], i]));
      const fresh = [], changed = [], back = [];
      for (const e of list) {
        const i = at.get(e[d.id]);
        if (i === void 0) fresh.push(e);
        else {
          back.push({ idx: rows[i].__row, row: toSheet(d, rows[i]) });
          changed.push({ idx: rows[i].__row, row: toSheet(d, e), was: this.was(k, rows[i]) });
          rows[i] = { ...e, __row: rows[i].__row, __key: e[d.id] };
        }
      }
      if (changed.length) {
        if (this.undo) this.undo.push(() => this.host.updateMany(d.sheet, back));
        this.host.updateMany(d.sheet, changed);
      }
      if (fresh.length) {
        const first = this.host.appendMany(d.sheet, fresh.map((e) => toSheet(d, e)));
        if (this.undo) this.undo.push(() => {
          for (let n = fresh.length - 1; n >= 0; n--) this.host.remove(d.sheet, first + n);
        });
        fresh.forEach((e, n) => rows.push({ ...e, __row: first + n, __key: e[d.id] }));
      }
    }
    /** Add a brand-new row WITHOUT reading the table first (the Log is append-only and by far the biggest tab). */
    append(k, e) {
      this.host.append(def(k).sheet, toSheet(def(k), e));
    }
    /** Rewrite one row that is already loaded. */
    touch(k, row) {
      this.host.update(def(k).sheet, row.__row, toSheet(def(k), row), this.was(k, row));
    }
    /** Rewrite rows that are already loaded (used to complete rows typed by hand; 500 pasted rows must not take 500 trips). */
    touchAll(k, rows) {
      this.host.updateMany(def(k).sheet, rows.map((r) => ({ idx: r.__row, row: toSheet(def(k), r), was: this.was(k, r) })));
      rows.forEach((r) => {
        r.__key = r[def(k).id];
      });
    }
    del(k, id) {
      const d = def(k), rows = this.rows(k), i = rows.findIndex((r) => r[d.id] === id);
      if (i < 0) return;
      const old = rows[i], back = toSheet(d, old);
      this.host.remove(d.sheet, old.__row, this.was(k, old));
      if (this.undo) this.undo.push(() => {
        this.host.append(d.sheet, back);
      });
      rows.splice(i, 1);
      rows.forEach((r) => {
        if (r.__row > old.__row) r.__row -= 1;
      });
    }
  };
  var clean = (e) => {
    const { __row, __bad, __key, ...rest } = e;
    return rest;
  };
  var lc = (s) => String(s != null ? s : "").trim().toLowerCase();
  var r23 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
  function settingsOf(db) {
    const o = {};
    db.rows("settings").forEach((r) => {
      o[r.key] = r.value;
    });
    return o;
  }
  var hashPw = (loginId, pw) => "sha256:" + sha256(lc(loginId) + ":" + pw);
  function permissionsFor(db, role, level) {
    const r = db.rows("roles").find((x) => lc(x.role) === lc(role));
    const out = [];
    const add = (a) => a.forEach((x) => {
      if (out.indexOf(x) < 0) out.push(x);
    });
    for (const cap of Object.keys(CAPS)) if (level >= ADMIN_LEVEL || r && r[cap]) add(CAPS[cap]);
    if (r && approversOf([r]).length) add(["po.approve", "po.reject"]);
    return out;
  }
  function buildUser(db, u) {
    const roleRow = db.rows("roles").find((r) => lc(r.role) === lc(u.role));
    const isAdmin = lc(u.role) === "admin";
    if (!roleRow && !isAdmin) throw new ApiError(u.role ? `The role "${u.role}" does not exist in the Roles tab. Ask the Admin to pick a valid role for this login.` : "No role is set for this login. Ask the Admin to choose one in the Users tab.", "AUTH");
    const level = isAdmin ? Math.max(ADMIN_LEVEL, (roleRow == null ? void 0 : roleRow.level) || 0) : roleRow.level || 0;
    return {
      loginId: u.loginId,
      name: u.name || u.loginId,
      role: (roleRow == null ? void 0 : roleRow.role) || u.role,
      department: u.department || "",
      level,
      permissions: permissionsFor(db, u.role, level),
      screens: parseScreens(roleRow == null ? void 0 : roleRow.screens, (roleRow == null ? void 0 : roleRow.role) || u.role, level, ADMIN_LEVEL)
    };
  }
  function login(host, db, req) {
    var _a;
    const id = lc(req.loginId);
    const pw = String((_a = req.password) != null ? _a : "");
    if (!id || !pw) throw new ApiError("Enter Login ID and password", "AUTH");
    const failKey = "fail:" + id;
    if (Number(host.cacheGet(failKey) || 0) >= MAX_FAILS) throw new ApiError("Too many wrong attempts. Try again in 15 minutes.", "AUTH");
    const u = db.rows("users").find((r) => lc(r.loginId) === id);
    if (u && u.active && !String(u.password).trim()) throw new ApiError("No password has been set for this login yet. Ask the Admin to type one in the Users tab.", "AUTH");
    let ok = false;
    if (u && u.password) {
      const tries = pw.trim() && pw.trim() !== pw ? [pw, pw.trim()] : [pw];
      if (u.password.startsWith("sha256:")) ok = tries.some((p) => u.password === hashPw(u.loginId, p));
      else if (tries.indexOf(u.password) >= 0) {
        ok = true;
        db.put("users", { ...u, password: hashPw(u.loginId, u.password) });
      }
    }
    if (!ok) {
      const fails = Number(host.cacheGet(failKey) || 0) + 1;
      host.cachePut(failKey, String(fails), LOCK_SECONDS);
      const left = MAX_FAILS - fails;
      throw new ApiError("Wrong Login ID or password." + (left <= 0 ? " This login is now locked for 15 minutes; the Admin can unlock it by setting a new password." : left <= 2 ? ` ${left} more ${left === 1 ? "try" : "tries"} before it is locked for 15 minutes.` : ""), "AUTH");
    }
    host.cacheRemove(failKey);
    if (!u.active) throw new ApiError("This login is switched off. Ask the Admin to set Active to Yes.", "AUTH");
    const user = buildUser(db, u);
    const token = host.uuid().replace(/-/g, "") + host.uuid().replace(/-/g, "");
    host.cachePut("sess:" + token, sessionOf(db.rows("users").find((r) => r.loginId === u.loginId)), SESSION_TTL);
    return { token, user, ...req.boot ? { boot: bootstrap(host, db, user, false) } : {} };
  }
  var sessionOf = (u) => u.loginId + "|" + String(u.password).slice(-12);
  function authenticate(host, db, token) {
    const sess = token ? host.cacheGet("sess:" + token) : null;
    const u = sess && db.rows("users").find((r) => r.loginId && sessionOf(r) === sess);
    if (!u || !u.active) throw new ApiError("Session expired. Please log in again.", "AUTH");
    host.cachePut("sess:" + token, sess, SESSION_TTL);
    return buildUser(db, u);
  }
  var need = (user, perm) => {
    if (user.permissions.indexOf(perm) < 0) throw new ApiError(`Your role (${user.role}) is not allowed to do this (${perm})`, "FORBIDDEN");
  };
  var signed = (r) => r.type === "IN" ? r.qty : r.type === "OUT" ? -r.qty : r.qty;
  function balances(db) {
    const b = {};
    db.rows("stock").forEach((r) => {
      if (r.itemId) {
        const k = stockKey(r.itemId, r.brand);
        b[k] = q6((b[k] || 0) + signed(r));
      }
    });
    return b;
  }
  function receivedQty(db, poId, itemId, brand) {
    const ids = new Set(db.rows("receipts").filter((r) => r.poId === poId).map((r) => r.id));
    return db.rows("stock").filter((s) => s.type === "IN" && s.itemId === itemId && sameBrand(s.brand, brand) && ids.has(s.receiptId)).reduce((a, s) => a + s.qty, 0);
  }
  function olderBatches(db, rows) {
    if (!rows.length) return {};
    const live = new Set(db.rows("vendors").filter((v) => v.active).map((v) => v.id)), list = {};
    db.rows("prices").forEach((p) => {
      const k = stockKey(p.itemId, p.brand);
      if (p.price > 0 && live.has(p.vendorId) && !(list[k] <= p.price)) list[k] = p.price;
    });
    const run = runFifo(rows.map(fifoEvent), (k) => list[k]), out = {};
    Object.keys(run.batches).forEach((k) => {
      out[k] = { b: run.batches[k].filter((b) => b.remaining > 0).map((b) => b.unknownCost ? [b.date, b.remaining, 0, 1] : [b.date, b.remaining, b.price]) };
      if (run.last[k]) out[k].last = run.last[k];
      if (run.owed[k]) out[k].owed = run.owed[k];
    });
    rows.forEach((x) => {
      const o = out[stockKey(x.itemId, x.brand)];
      if (o && (x.type !== "ADJUST" || !o.moved) && (!o.moved || x.date > o.moved)) o.moved = x.date;
    });
    return out;
  }
  function monthsAgo(today, n) {
    const d = /* @__PURE__ */ new Date(today + "T00:00:00Z");
    d.setUTCMonth(d.getUTCMonth() - n);
    return d.toISOString().slice(0, 10);
  }
  function repairHandTypedRows(host, db, write) {
    const now = host.now(), issues = [];
    const born = /* @__PURE__ */ new Set();
    const changed = {};
    const mark = (k, r) => {
      r._v = (r._v || 0) + 1;
      r._at = now;
      r._by = "sheet";
      const l = changed[k] || (changed[k] = []);
      if (l.indexOf(r) < 0) l.push(r);
    };
    const at = (k, r) => `${def(k).sheet} row ${r.__row}`;
    for (const k of ["vendors", "items"]) {
      const d = def(k), rows = db.rows(k), nameCol = k === "items" ? "itemName" : "vendorName";
      const byId = /* @__PURE__ */ new Map(), names = /* @__PURE__ */ new Map();
      const ref = k === "items" ? "itemId" : "vendorId", num = new RegExp("^" + d.autoId + "(\\d{1,9})$");
      const users = k === "items" ? ["prices", "poLines", "stock"] : ["prices", "pos", "receipts"];
      const top = (list, key) => list.reduce((m, r) => {
        const x = num.exec(String(r[key]));
        return x ? Math.max(m, Number(x[1])) : m;
      }, 0);
      let n = Math.max(top(rows, d.id), ...users.map((t) => top(db.rows(t), ref)));
      for (const r of rows) {
        const twin = r[d.id] && byId.get(r[d.id]);
        if (twin) {
          const known = [...db.rows("prices"), ...k === "items" ? db.rows("stock") : db.rows("receipts")].filter((x) => x[k === "items" ? "itemId" : "vendorId"] === r[d.id]).map((x) => lc(x[nameCol]));
          const copy = known.indexOf(lc(r.name)) >= 0 && known.indexOf(lc(twin.name)) < 0 ? twin : r;
          if (copy === twin) byId.set(r[d.id], r);
          copy[d.id] = "";
        } else if (r[d.id]) byId.set(r[d.id], r);
      }
      for (const r of rows) {
        if (!r.name) {
          issues.push(`${at(k, r)}: the name is empty.`);
          continue;
        }
        if (!r[d.id]) {
          r[d.id] = d.autoId + ++n;
          born.add(r);
          mark(k, r);
        }
        const same2 = names.get(lc(r.name));
        if (same2) issues.push(`${at(k, r)}: \u201C${r.name}\u201D is also in row ${same2.__row}. Keep one, or give them different names.`);
        else names.set(lc(r.name), r);
      }
    }
    const vendors = db.rows("vendors"), items = db.rows("items");
    const index = (rows) => {
      const id = /* @__PURE__ */ new Map(), name = /* @__PURE__ */ new Map();
      rows.forEach((r) => {
        if (r.id) id.set(r.id, r);
        if (r.name && !name.has(lc(r.name))) name.set(lc(r.name), r);
      });
      return { id, name };
    };
    const V = index(vendors), I = index(items);
    const resolve = (x, id, name) => {
      const cur = x.id.get(id);
      if (cur && lc(cur.name) === lc(name)) return cur;
      const other = x.name.get(lc(name));
      return other && !(cur && born.has(other)) ? other : cur;
    };
    const keys = /* @__PURE__ */ new Map();
    for (const p of db.rows("prices")) {
      if (!p.vendorName && !p.itemName && !p.vendorId && !p.itemId) continue;
      const v = resolve(V, p.vendorId, p.vendorName), i = resolve(I, p.itemId, p.itemName);
      if (!v) {
        issues.push(`${at("prices", p)}: vendor \u201C${p.vendorName}\u201D is not in the Vendors tab.`);
        p.id = "";
        continue;
      }
      if (!i) {
        issues.push(`${at("prices", p)}: item \u201C${p.itemName}\u201D is not in the Items tab.`);
        p.id = "";
        continue;
      }
      const id = lineKey(v.id, i.id, p.brand);
      const first = keys.get(id);
      if (first) {
        issues.push(`${at("prices", p)}: same vendor, item and brand as row ${first.__row}. Row ${first.__row} is used; delete one.`);
        p.id = "";
        continue;
      }
      keys.set(id, p);
      if (p.vendorId !== v.id || p.itemId !== i.id || p.vendorName !== v.name || p.itemName !== i.name || p.id !== id) {
        p.vendorId = v.id;
        p.itemId = i.id;
        p.vendorName = v.name;
        p.itemName = i.name;
        p.id = id;
        mark("prices", p);
      }
    }
    const seen = /* @__PURE__ */ new Set(), gone = /* @__PURE__ */ new Set();
    for (const r of db.rows("stock")) {
      if (r.id && !seen.has(r.id)) {
        seen.add(r.id);
        const cur = I.id.get(r.itemId);
        if (!cur) {
          gone.add(r.itemName || r.itemId);
          continue;
        }
        if (lc(cur.name) === lc(r.itemName)) continue;
        const other = r.itemName && resolve(I, r.itemId, r.itemName);
        if (other && other !== cur) {
          if (r.type === "IN") {
            issues.push(`${at("stock", r)}: goods received cannot be moved to \u201C${r.itemName}\u201D here. Correct the receipt in the app instead (Receive goods \u2192 Correct).`);
            continue;
          }
          r.itemId = other.id;
        }
        r.itemName = I.id.get(r.itemId).name;
        mark("stock", r);
        continue;
      }
      if (!r.itemName && !r.qty) continue;
      const i = I.name.get(lc(r.itemName));
      r.id = "";
      r.itemId = "";
      if (!i) {
        issues.push(`${at("stock", r)}: item \u201C${r.itemName}\u201D is not in the Items tab.`);
        continue;
      }
      if (!r.qty) {
        issues.push(`${at("stock", r)}: the quantity is empty.`);
        continue;
      }
      r.type = /^out$/i.test(r.type) ? "OUT" : "ADJUST";
      if (r.type === "OUT") r.qty = Math.abs(r.qty);
      r.id = host.uuid();
      r.itemId = i.id;
      r.itemName = i.name;
      r.receiptId = "";
      r.grnNo = "";
      r.brand = normBrand(r.brand);
      r.date = r.date || now.slice(0, 10);
      r.by = r.by || "sheet";
      seen.add(r.id);
      mark("stock", r);
    }
    for (const i of items) if (i.name && i.pack && !parsePack(i.pack, i.unit)) issues.push(`${at("items", i)}: Pack Size \u201C${i.pack}\u201D is not understood. Write it like \u201C1 roll = 25 mtr\u201D, \u201C1 drum = 25 kg\u201D or \u201C1 sheet = 48 x 72 inch\u201D; one side must be the item's unit (${i.unit}).`);
    gone.forEach((n) => issues.push(`Items: \u201C${n}\u201D has stock entries but its row was deleted. Type the item again only if it is new; to hide an item set Active to No.`));
    for (const u of db.rows("users")) if (u.loginId && lc(u.role) !== "admin" && !db.rows("roles").some((r) => lc(r.role) === lc(u.role))) issues.push(`${at("users", u)}: role \u201C${u.role}\u201D is not in the Roles tab.`);
    for (const k of ["vendors", "items", "prices", "stock", "roles", "pos", "poLines", "receipts", "payments"]) for (const r of db.rows(k)) if (r.__bad) issues.push(`${at(k, r)}: ${r.__bad.join(" and ")} must be a number.`);
    let todo = false;
    Object.keys(changed).forEach((k) => {
      const ok = changed[k].filter((r) => !r.__bad);
      if (ok.length) {
        todo = true;
        if (write) db.touchAll(k, ok);
      }
    });
    return { issues, todo };
  }
  function tidy(host) {
    for (const k of Object.keys(TABLES)) host.dress(def(k).sheet, dressOf(k));
  }
  function checkSheet(host) {
    const l = repairHandTypedRows(host, new Db(host), true).issues;
    host.bumpStamp();
    return l;
  }
  function bootstrap(host, db, user, all, write = true) {
    const stamp = host.stamp();
    const { issues, todo } = repairHandTypedRows(host, db, write);
    const s = settingsOf(db);
    const recent = Math.max(1, Number(s.RecentMonths) || 6);
    const cutoff = monthsAgo(host.now().slice(0, 10), recent);
    const pos = db.rows("pos").filter((r) => r.id);
    const lines = db.rows("poLines").filter((r) => r.id);
    const receipts = db.rows("receipts").filter((r) => r.id);
    const payments = db.rows("payments").filter((r) => r.id);
    const stock = db.rows("stock").filter((r) => r.id);
    const group = (rows, key) => {
      const m = /* @__PURE__ */ new Map();
      rows.forEach((r) => {
        const k = key(r);
        if (k) (m.get(k) || m.set(k, []).get(k)).push(r);
      });
      return m;
    };
    const linesByPO = group(lines, (l) => l.poId);
    const receiptsByPO = group(receipts, (r) => r.poId);
    const rcptPO = new Map(receipts.map((r) => [r.id, r.poId]));
    const inQty = /* @__PURE__ */ new Map();
    stock.forEach((x) => {
      const po = x.type === "IN" ? rcptPO.get(x.receiptId) : "";
      if (po) inQty.set(lineKey(po, x.itemId, x.brand), (inQty.get(lineKey(po, x.itemId, x.brand)) || 0) + x.qty);
    });
    const paid = /* @__PURE__ */ new Map();
    payments.forEach((p) => {
      if (p.receiptId) paid.set(p.receiptId, (paid.get(p.receiptId) || 0) + p.amount);
    });
    const settledReceipt = (r) => r.accepted && (paid.get(r.id) || 0) >= r.payable - 0.01;
    const settledPO = (po) => {
      const ls = linesByPO.get(po.id) || [];
      return (po.status === "Closed" || po.status === "Sent to Vendor" && ls.length > 0 && ls.every((l) => (inQty.get(lineKey(po.id, l.itemId, l.brand)) || 0) >= l.qty - 1e-6)) && (receiptsByPO.get(po.id) || []).every(settledReceipt);
    };
    const poIn = new Set(pos.filter((p) => all || p.date >= cutoff || !settledPO(p)).map((p) => p.id));
    const rcIn = new Set(receipts.filter((r) => r.poId ? poIn.has(r.poId) : all || r.invoiceDate >= cutoff || !settledReceipt(r)).map((r) => r.id));
    const stockOut = stock.filter((x) => x.type === "IN" ? rcIn.has(x.receiptId) : all || x.date >= cutoff);
    const full = balances(db);
    const shown = {};
    stockOut.forEach((x) => {
      const k = stockKey(x.itemId, x.brand);
      shown[k] = q6((shown[k] || 0) + signed(x));
    });
    const stockBase = {};
    Object.keys(full).forEach((k) => {
      stockBase[k] = q6(full[k] - (shown[k] || 0));
    });
    const sent = new Set(stockOut.map((x) => x.id));
    const fifoBase = olderBatches(db, stock.filter((x) => !sent.has(x.id)));
    const data = {
      items: db.rows("items").filter((r) => r.id).map(clean),
      // bank details go only to people who pay vendors or maintain the vendor list
      vendors: db.rows("vendors").filter((r) => r.id).map((r) => user.permissions.indexOf("payment.make") >= 0 || user.permissions.indexOf("master.manage") >= 0 ? clean(r) : { ...clean(r), bankName: "", accountNo: "", ifsc: "" }),
      prices: db.rows("prices").filter((r) => r.id).map(clean),
      pos: pos.filter((p) => poIn.has(p.id)).map(clean),
      poLines: lines.filter((l) => poIn.has(l.poId)).map(clean),
      receipts: receipts.filter((r) => rcIn.has(r.id)).map(clean),
      payments: payments.filter((p) => p.receiptId ? rcIn.has(p.receiptId) : poIn.has(p.poId)).map(clean),
      stock: stockOut.map(clean)
    };
    delete s.DriveFolderId;
    const roles = db.rows("roles").map(clean);
    return {
      user,
      config: { settings: s, roles, approvers: approversOf(roles) },
      data,
      stockBase,
      fifoBase,
      partial: !all && (poIn.size < pos.length || rcIn.size < receipts.length || stockOut.length < stock.length),
      cutoff,
      stamp,
      server: SERVER_VERSION,
      ...todo && !write ? { todo: true } : {},
      ...user.permissions.indexOf("master.manage") >= 0 && issues.length ? { issues: issues.slice(0, 50) } : {}
    };
  }
  function sanitize(k, row) {
    const d = def(k);
    const out = {};
    for (const col of d.cols) {
      const v = row[col.key];
      if (col.type === "num") out[col.key] = Number.isFinite(Number(v)) ? Number(v) : 0;
      else if (col.type === "bool") out[col.key] = v === true || v === "Yes";
      else {
        let s = v == null ? "" : String(v).slice(0, 2e3);
        if (col.key === "brand") s = normBrand(s).slice(0, 60);
        if (/^[=+@]/.test(s)) s = " " + s;
        out[col.key] = s;
      }
    }
    if (d.kind === "data") out._v = row._v === void 0 || row._v === null ? void 0 : Number(row._v);
    return out;
  }
  var View = class {
    constructor(db, ops) {
      this.db = db;
      this.ops = ops;
    }
    get(k, id) {
      for (let i = this.ops.length - 1; i >= 0; i--) {
        const o = this.ops[i];
        if (o.table !== k) continue;
        if (o.t === "delete" && o.id === id) return void 0;
        if (o.t === "upsert" && o.row[def(k).id] === id) return o.row;
      }
      return this.db.find(k, id);
    }
    ups(k) {
      return this.ops.filter((o) => o.t === "upsert" && o.table === k).map((o) => o.row);
    }
    fresh(k) {
      return this.ups(k).filter((r) => !this.db.find(k, r[def(k).id]));
    }
    lines(poId) {
      const m = /* @__PURE__ */ new Map();
      this.db.rows("poLines").filter((l) => l.poId === poId).forEach((l) => m.set(l.id, l));
      this.ops.forEach((o) => {
        if (o.table === "poLines") {
          if (o.t === "delete") m.delete(o.id);
          else if (o.row.poId === poId) m.set(o.row.id, o.row);
        }
      });
      return Array.from(m.values());
    }
  };
  function paidOn(db, receiptId) {
    return db.rows("payments").filter((x) => x.receiptId === receiptId).reduce((a, x) => {
      if (x.__bad) throw new ApiError(`Payments row ${x.__row} in the Google Sheet: ${x.__bad.join(" and ")} must be a number. Correct it first.`);
      return a + x.amount;
    }, 0);
  }
  var same = (a, b, keys) => keys.every((k) => a[k] === b[k]);
  var PENDING = (role) => "Pending " + role;
  var PO_FROZEN = ["vendorId", "terms", "expectedDate", "advanceRequired", "advanceAmount", "route", "date"];
  function guards(action, user, ops, db) {
    var _a;
    const v = new View(db, ops);
    const bad = (m, code = "FORBIDDEN") => {
      throw new ApiError(m, code);
    };
    const approvers = approversOf(db.rows("roles"));
    for (const p of v.ups("pos")) {
      const cur = db.find("pos", p.id);
      if (action === "po.save" || action === "po.submit") {
        if (cur && cur.status !== "Draft" && cur.status !== "Rejected") bad("This PO can no longer be edited");
        if (action === "po.submit" && !cur) bad("Save the PO first");
        if (!db.find("vendors", p.vendorId)) bad("Unknown vendor");
        if (p.status === "Draft" || cur && cur.status === "Rejected" && p.status === "Rejected") continue;
        const value = r23(v.lines(p.id).reduce((a, l) => a + l.qty * l.price, 0));
        const route = routeFor(approvers, value);
        const want = route.length ? PENDING(route[0]) : "Approved";
        if (p.status !== want || p.route !== route.join(",") || p.step !== 0) bad("Approval route does not match the Roles tab (Approves POs above)");
        if (p.advanceRequired && p.advanceAmount > value * (1 + Math.max(0, ...parseRates(settingsOf(db).TaxRates)) / 100) + 1) bad("The advance is more than the PO is worth", "ERROR");
        if (!route.length && p.advanceStatus !== (p.advanceRequired ? "Requested" : "Not Required")) bad("Advance status is wrong");
      } else if (action === "po.approve" || action === "po.reject") {
        if (!cur || lc(cur.status) !== lc(PENDING(user.role))) bad(`This PO is not waiting for the ${user.role}`);
        PO_FROZEN.forEach((f) => {
          if (cur[f] !== p[f]) bad("Only the approval status can change here");
        });
        if (action === "po.reject") {
          if (p.status !== "Rejected") bad("Invalid status");
          continue;
        }
        const route = String(cur.route).split(",").filter(Boolean);
        const step = (cur.step || 0) + 1;
        const want = step < route.length ? PENDING(route[step]) : "Approved";
        if (p.status !== want || p.step !== step) bad("Invalid approval step");
        if (want === "Approved" && p.advanceStatus !== (cur.advanceRequired ? "Requested" : "Not Required")) bad("Advance status is wrong");
      } else if (action === "po.send") {
        if (!cur || cur.status !== "Approved" || cur.advanceStatus === "Requested" || p.status !== "Sent to Vendor") bad("PO cannot be sent now");
        PO_FROZEN.forEach((f) => {
          if (cur[f] !== p[f]) bad("Only sending details can change here");
        });
      } else if (action === "receipt.create") {
        if (!cur || cur.status !== "Approved" || p.status !== "Sent to Vendor" || p.sentVia !== "Received directly") bad("Only an approved PO can be marked as received directly");
        PO_FROZEN.forEach((f) => {
          if (cur[f] !== p[f]) bad("Only the sending details can change here");
        });
        if (p.advanceStatus !== (cur.advanceStatus === "Requested" ? "Not Required" : cur.advanceStatus)) bad("Advance status cannot change here");
      } else if (action === "po.close") {
        if (!cur || cur.status !== "Sent to Vendor" && cur.status !== "Approved" || p.status !== "Closed") bad("Only an approved or sent PO can be closed");
        if (p.advanceStatus !== (cur.advanceStatus === "Requested" ? "Not Required" : cur.advanceStatus)) bad("Advance status cannot change here");
        PO_FROZEN.forEach((f) => {
          if (cur[f] !== p[f]) bad("Only closing is possible here");
        });
      } else if (action === "advance.pay") {
        if (!cur || cur.advanceStatus !== "Requested" || ["Advance Paid", "Fully Paid"].indexOf(p.advanceStatus) < 0 || p.status !== cur.status) bad("No advance is pending for this PO");
        PO_FROZEN.forEach((f) => {
          if (cur[f] !== p[f]) bad("Only the advance status can change here");
        });
      }
    }
    if (action === "po.save") {
      for (const o of ops) {
        if (o.table !== "poLines") continue;
        const cur = db.find("poLines", o.t === "delete" ? o.id : o.row.id);
        for (const id of [cur && cur.poId, o.row && o.row.poId]) {
          const p = id && db.find("pos", id);
          if (p && p.status !== "Draft" && p.status !== "Rejected") bad("This PO can no longer be edited");
        }
      }
      for (const l of v.ups("poLines")) {
        if (l.id !== lineKey(l.poId, l.itemId, l.brand)) bad("Invalid PO line");
        const cur = db.find("poLines", l.id);
        if (!(l.qty > 0)) bad("Quantity must be more than zero");
        if (cur && cur.price === l.price && cur.itemId === l.itemId && sameBrand(cur.brand, l.brand)) continue;
        const po = v.get("pos", l.poId);
        const pr = po && db.find("prices", lineKey(po.vendorId, l.itemId, l.brand));
        if (!pr || pr.price !== l.price) bad("PO price must match the vendor price list");
      }
    }
    if (action === "advance.pay") {
      const pays = v.ups("payments");
      if (!pays.length || !v.ups("pos").length) bad("Nothing to pay");
      if (pays.some((x) => x.kind !== "advance" || !(x.amount > 0) || !db.find("pos", x.poId))) bad("Only advance payments here");
      for (const x of pays) {
        const po = db.find("pos", x.poId);
        if (db.rows("receipts").some((r) => r.poId === po.id && r.type === "Invoice")) bad("The goods have already arrived. Pay the invoice instead of the advance.", "ERROR");
        if (pays.filter((y) => y.poId === po.id).reduce((a, y) => a + y.amount, 0) > po.advanceAmount + 0.01) bad(`The approved advance is Rs ${po.advanceAmount}`, "ERROR");
      }
    }
    if (action === "receipt.create") {
      const rs = v.fresh("receipts");
      if (rs.length !== 1) bad("One receipt at a time");
      const r = rs[0];
      const po = db.find("pos", r.poId);
      const poUp = v.ups("pos");
      const receivable = !!po && (po.status === "Sent to Vendor" ? poUp.length === 0 : po.status === "Approved" && poUp.length === 1 && poUp[0].id === po.id);
      if (!po || !receivable || r.type !== "Invoice" || r.accepted || r.vendorId !== po.vendorId) bad("PO is not open for receipt");
      if (!r.invoiceNo) bad("Enter the invoice number", "ERROR");
      if (db.rows("receipts").some((x) => lc(x.invoiceNo) === lc(r.invoiceNo) && x.vendorId === r.vendorId && x.type === "Invoice")) bad("This invoice number is already booked for this vendor", "ERROR");
      const ins = v.ups("stock");
      if (!ins.length) bad("Select the items received", "ERROR");
      const extra = user.permissions.indexOf("master.manage") >= 0 ? Infinity : Math.max(0, Number((_a = settingsOf(db).ExtraReceivePercent) != null ? _a : 5) || 0);
      let sub = 0, tax = 0;
      for (const s of ins) {
        const pl = v.get("poLines", lineKey(po.id, s.itemId, s.brand));
        if (s.type !== "IN" || s.receiptId !== r.id || s.id !== lineKey(r.id, s.itemId, s.brand) || !pl) bad("Invalid stock-in row (item or brand is not on the PO)");
        if (pl.price !== s.price) bad("Receipt price must equal the PO price");
        const it = db.find("items", s.itemId);
        if (s.taxRate !== itemTaxRate(it && it.tax, parseRates(settingsOf(db).TaxRates))) bad("Tax % comes from the Items tab and cannot be changed here", "ERROR");
        if (!(s.qty > 0) || receivedQty(db, po.id, s.itemId, s.brand) + s.qty > pl.qty * (1 + extra / 100) + 1e-6) bad(`${it ? it.name : "Item"}: this is more than the pending PO quantity. Up to ${extra}% extra may be accepted; for more, the Admin has to receive it.`, "ERROR");
        sub += s.qty * s.price;
        tax += s.qty * s.price * s.taxRate / 100;
      }
      const tol = Number(settingsOf(db).InvoiceTolerance || 1);
      if (Math.abs(sub + tax - r.grandTotal) > Math.min(0.05, tol)) bad("Receipt total does not match its lines", "ERROR");
      const avail = Math.max(0, db.rows("payments").filter((x) => x.poId === po.id && x.kind === "advance").reduce((a, x) => a + x.amount, 0) - db.rows("receipts").filter((x) => x.poId === po.id).reduce((a, x) => a + x.advanceAdjusted, 0));
      const adj = Math.min(r.grandTotal, avail);
      if (Math.abs(r.advanceAdjusted - adj) > 0.01 || Math.abs(r.payable - (r.grandTotal - r.advanceAdjusted)) > 0.01) bad("Advance adjustment is wrong");
    }
    if (action === "receipt.correct") {
      const rs = v.ups("receipts"), ss = v.ups("stock");
      const r = rs[0], cur = r && db.find("receipts", r.id);
      if (rs.length !== 1 || !cur || cur.type !== "Invoice") bad("One receipt at a time");
      if (cur.accepted && user.permissions.indexOf("master.manage") < 0) bad("Accounts has already accepted this bill. The Admin can correct it.", "ERROR");
      if (!r.note || r.note === cur.note) bad("Give a reason", "ERROR");
      if (!same(cur, r, ["poId", "vendorId", "invoiceNo", "invoiceDate", "receivedDate", "dueDate", "invoiceFile"])) bad("Only quantities can be corrected here");
      if (!ss.length) bad("Nothing was changed", "ERROR");
      const bal = balances(db);
      for (const s of ss) {
        const c2 = db.find("stock", s.id);
        if (!c2 || c2.type !== "IN" || c2.receiptId !== r.id || !same(c2, s, ["type", "receiptId", "itemId", "brand", "price", "taxRate", "date"])) bad("Invalid stock row");
        if (!(s.qty >= 0) || s.qty >= c2.qty) bad("A receipt can only be made smaller. If more arrived, receive it as a new delivery.", "ERROR");
        const k = stockKey(s.itemId, s.brand), item = db.find("items", s.itemId);
        if (c2.qty - s.qty > (bal[k] || 0) + 1e-6) bad(`Only ${bal[k] || 0} ${item ? item.unit + " of " + item.name : ""} still in stock. The rest was already issued.`, "ERROR");
      }
      const rows = db.rows("stock").filter((x) => x.receiptId === r.id && x.type === "IN").map((x) => v.get("stock", x.id));
      const empty = rows.every((x) => !x.qty);
      const other = empty ? 0 : cur.other || 0;
      const sub = r23(rows.reduce((a, x) => a + x.qty * x.price, 0)), tax = r23(rows.reduce((a, x) => a + x.qty * x.price * x.taxRate / 100, 0)), grand = r23(sub + tax + other);
      const near = (a, b) => Math.abs(a - b) <= 0.02;
      const adj = Math.min(cur.advanceAdjusted, grand);
      if (r.type !== (empty ? "Cancelled" : "Invoice") || r.accepted !== (empty ? true : cur.accepted) || !near(r.subtotal, sub) || !near(r.taxTotal, tax) || !near(r.other || 0, other) || !near(r.grandTotal, grand) || !near(r.advanceAdjusted, adj) || !near(r.payable, grand - adj)) bad("Totals are wrong", "ERROR");
      if (paidOn(db, r.id) > r.payable + 0.01) bad("This bill is already paid. Settle the money with the vendor and take the goods out under Stock \u2192 Issue (\u201CReturned to vendor\u201D).", "ERROR");
    }
    if (action === "invoice.accept") {
      for (const r of v.ups("receipts")) {
        const cur = db.find("receipts", r.id);
        if (!cur || cur.accepted || !r.accepted || !same(cur, r, ["poId", "vendorId", "invoiceNo", "type", "subtotal", "taxTotal"])) bad("Invoice cannot be accepted");
        const grand = r23(cur.subtotal + cur.taxTotal + (r.other || 0));
        const held = db.rows("payments").filter((x) => x.kind === "advance" && x.poId === cur.poId).reduce((a, x) => a + x.amount, 0) - db.rows("receipts").filter((x) => x.poId === cur.poId && x.id !== cur.id).reduce((a, x) => a + x.advanceAdjusted, 0);
        const adj = r23(Math.max(0, Math.min(held, grand)));
        if (!(grand > 0) || Math.abs(r.grandTotal - grand) > 0.02 || Math.abs(r.advanceAdjusted - adj) > 0.02 || Math.abs(r.payable - (grand - adj)) > 0.02) bad("Bill total does not add up", "ERROR");
      }
    }
    if (action === "opening.add") {
      const rs = v.ups("receipts");
      if (!rs.length) bad("Nothing to add");
      for (const r of rs) {
        if (db.find("receipts", r.id) || r.type !== "Opening" || r.poId || !r.accepted || !(r.payable > 0) || r.payable !== r.grandTotal || !r.invoiceNo || !db.find("vendors", r.vendorId)) bad("Invalid old balance", "ERROR");
      }
    }
    if (action === "payment.make") {
      for (const pay of v.ups("payments")) {
        const r = db.find("receipts", pay.receiptId);
        if (pay.kind !== "invoice" || !r || !r.accepted) bad("Accept the invoice before paying");
        if (!(pay.amount > 0)) bad("Amount must be positive", "ERROR");
        const paid = paidOn(db, r.id) + v.ups("payments").filter((x) => x !== pay && x.receiptId === r.id).reduce((a, x) => a + x.amount, 0);
        if (paid + pay.amount > r.payable + 0.01) bad("Payment is more than the balance payable", "ERROR");
      }
    }
    if (action === "query.raise") {
      for (const l of v.ups("poLines")) {
        const cur = db.find("poLines", l.id);
        if (!cur || !same(cur, l, ["qty", "price", "itemId", "brand", "poId"]) || l.queryStatus !== "Open" || !l.queryNote) bad("Invalid price query", "ERROR");
      }
    }
    if (action === "stock.return") {
      const bal = {};
      db.rows("stock").forEach((x) => {
        if (x.type === "OUT" || x.type === "ADJUST" && x.toDept && x.qty > 0) {
          const k = stockKey(x.itemId, x.brand);
          bal[k] = q6((bal[k] || 0) + (x.type === "OUT" ? x.qty : -x.qty));
        }
      });
      for (const s of v.ups("stock")) {
        const item = db.find("items", s.itemId), k = stockKey(s.itemId, s.brand);
        if (!item || s.type !== "ADJUST" || !(s.qty > 0) || !s.toDept || !s.note || !s.date) bad("Enter what came back and from where", "ERROR");
        if (s.price) bad("Stock prices are picked automatically (FIFO); only the quantity can be entered", "ERROR");
        if (s.qty > (bal[k] || 0) + 1e-6) bad(`Only ${Math.max(0, bal[k] || 0)} ${item.unit} of ${item.name} is out. More cannot come back.`, "ERROR");
        bal[k] = q6((bal[k] || 0) - s.qty);
      }
    }
    if (action === "stock.issue" || action === "stock.adjust") {
      const bal = balances(db);
      const out = {};
      for (const s of v.ups("stock")) {
        const item = db.find("items", s.itemId);
        if (!item || !item.active) bad("Unknown or inactive item", "ERROR");
        if (!s.date) bad("Enter the date", "ERROR");
        if (action === "stock.issue") {
          if (s.type !== "OUT" || !(s.qty > 0) || !s.toDept) bad("Enter quantity and who the stock is issued to", "ERROR");
          const k = stockKey(s.itemId, s.brand);
          out[k] = (out[k] || 0) + s.qty;
          if (out[k] > (bal[k] || 0) + 1e-6) bad(`Only ${bal[k] || 0} ${item.unit} of ${item.name}${normBrand(s.brand) ? " (" + normBrand(s.brand) + ")" : ""} in stock`, "ERROR");
        } else if (s.type !== "ADJUST" || !s.qty || !s.note) bad("Adjustments need a quantity (+/-) and a reason", "ERROR");
        if (s.price && user.permissions.indexOf("master.manage") < 0) bad("Stock prices are picked automatically (FIFO); only the quantity can be entered", "ERROR");
      }
    }
    if (action === "master.manage") {
      for (const i of v.ups("items")) {
        const cur = db.find("items", i.id);
        if (cur && lc(cur.unit) !== lc(i.unit) && db.rows("stock").some((x) => x.itemId === i.id)) bad(`${cur.name} already has stock in ${cur.unit}, so its unit cannot change. Make a new item with the new unit and set this one to not active.`, "ERROR");
      }
      for (const l of v.ups("poLines")) {
        const cur = db.find("poLines", l.id);
        if (!cur || !same(cur, l, ["qty", "price", "itemId", "brand", "poId", "queryNote", "queryBy"]) || l.queryStatus !== "Resolved") bad("Only the price query can be closed here");
      }
      for (const p of v.ups("prices")) {
        if (!db.find("vendors", p.vendorId) && !v.get("vendors", p.vendorId)) bad("Unknown vendor in price list", "ERROR");
        if (!db.find("items", p.itemId) && !v.get("items", p.itemId)) bad("Unknown item in price list", "ERROR");
        if (p.id !== lineKey(p.vendorId, p.itemId, p.brand) || p.price < 0) bad("Invalid price row", "ERROR");
      }
    }
  }
  function fillNames(db, k, e, v) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k;
    const vendor = (id) => {
      var _a2;
      return (_a2 = db.find("vendors", id) || v.get("vendors", id)) == null ? void 0 : _a2.name;
    };
    const item = (id) => {
      var _a2;
      return (_a2 = db.find("items", id) || v.get("items", id)) == null ? void 0 : _a2.name;
    };
    const po = (id) => db.find("pos", id) || v.get("pos", id);
    if ("itemName" in e || k === "stock" || k === "poLines" || k === "prices") e.itemName = (_b = (_a = item(e.itemId)) != null ? _a : e.itemName) != null ? _b : "";
    if (k === "prices") e.vendorName = (_d = (_c = vendor(e.vendorId)) != null ? _c : e.vendorName) != null ? _d : "";
    if (k === "pos") e.vendorName = (_e = vendor(e.vendorId)) != null ? _e : "";
    if (k === "poLines" || k === "receipts" || k === "payments") {
      const p = po(e.poId);
      if (p) {
        e.poNo = p.poNo || e.poNo || "";
        if (k !== "poLines") e.vendorName = (_f = vendor(p.vendorId)) != null ? _f : "";
      }
    }
    if (k === "receipts") e.vendorName = (_h = (_g = vendor(e.vendorId)) != null ? _g : e.vendorName) != null ? _h : "";
    if (k === "payments" && e.receiptId) {
      const r = db.find("receipts", e.receiptId);
      if (r) {
        e.vendorName = (_i = vendor(r.vendorId)) != null ? _i : "";
        e.poNo = e.poNo || r.invoiceNo;
      }
    }
    if (k === "stock" && e.receiptId) e.grnNo = (_k = (_j = db.find("receipts", e.receiptId) || v.get("receipts", e.receiptId)) == null ? void 0 : _j.grnNo) != null ? _k : "";
  }
  function nextNo(db, table, key, prefix) {
    const used = db.rows(table).reduce((m, r) => Math.max(m, r[key] ? Number(String(r[key]).replace(/\D/g, "")) || 0 : 0), 0);
    return prefix + String(used + 1).padStart(4, "0");
  }
  function commit(host, db, user, name, rawOps, note, rid = "") {
    const seen = rid ? host.cacheGet("rid:" + user.loginId + ":" + rid) : null;
    if (seen) {
      const r = JSON.parse(seen);
      return { applied: r.applied || [], deleted: r.deleted || [], stamp: host.stamp(), again: true, ...r.applied ? {} : { reload: true } };
    }
    const spec = ACTIONS[name];
    if (!spec) throw new ApiError("Unknown action " + name);
    need(user, name);
    if (!Array.isArray(rawOps) || rawOps.length > 300) throw new ApiError("Too many changes in one request");
    const ops = rawOps.map((o) => {
      if (!(o.table in TABLES) || TABLES[o.table].kind !== "data") throw new ApiError("Unknown table " + o.table);
      const cur = o.t === "upsert" && o.row ? db.find(o.table, String(o.row[def(o.table).id] || "")) : void 0;
      return { t: o.t, table: o.table, id: o.id, row: o.row ? sanitize(o.table, cur ? { ...clean(cur), _v: void 0, ...o.row } : o.row) : void 0 };
    });
    for (const o of ops) {
      if (spec.tables.indexOf(o.table) < 0) throw new ApiError(`${name} may not change ${o.table}`, "FORBIDDEN");
      if (o.t === "delete" && (DELETABLE[name] || []).indexOf(o.table) < 0) throw new ApiError("This cannot be deleted", "FORBIDDEN");
      if (o.t !== "upsert" && o.t !== "delete") throw new ApiError("Bad operation");
      if (o.t === "upsert" && !o.row[def(o.table).id]) throw new ApiError("Row without an ID");
    }
    for (const o of ops) {
      if (o.t !== "upsert") continue;
      const cur = db.find(o.table, o.row[def(o.table).id]);
      if (!cur) continue;
      if (spec.edit.indexOf(o.table) < 0) throw new ApiError("Existing records cannot be edited here", "FORBIDDEN");
      if (o.row._v !== void 0 && o.row._v !== (cur._v || 0)) {
        throw new ApiError("Someone else has just changed this record. The latest data has been loaded; please try again.", "CONFLICT");
      }
    }
    guards(name, user, ops, db);
    const now = host.now();
    const v = new View(db, ops);
    const applied = [];
    const deleted = [];
    db.atomic(() => {
      for (const table of APPLY_ORDER) {
        const bulk = ops.length > 5 && (table === "stock" || table === "items");
        const queue = [];
        for (const o of ops) {
          if (o.table !== table || o.t !== "upsert") continue;
          const d = def(table);
          const cur = db.find(table, o.row[d.id]);
          const e = { ...cur ? clean(cur) : {}, ...o.row };
          e._v = (cur ? cur._v || 0 : 0) + 1;
          e._at = now;
          e._by = user.loginId;
          if (table === "pos") {
            if (cur) e.poNo = cur.poNo;
            else {
              e.poNo = nextNo(db, "pos", "poNo", "PO-");
              e.createdBy = user.name;
              e.department = user.department;
            }
          }
          if (table === "receipts") {
            if (cur) e.grnNo = cur.grnNo;
            else {
              e.grnNo = e.type === "Invoice" ? nextNo(db, "receipts", "grnNo", "GRN-") : "";
              e.createdBy = user.name;
            }
          }
          if (table === "payments") e.paidBy = user.name;
          if (table === "stock") e.by = user.name;
          if (table === "poLines" && o.row.queryStatus === "Open") e.queryBy = user.name;
          fillNames(db, table, e, v);
          if (bulk) queue.push(e);
          else db.put(table, e);
          applied.push({ table, row: clean(e) });
        }
        if (queue.length) db.putAll(table, queue);
      }
      for (let i = 0; i < ops.length; i++) {
        const o = ops[i];
        if (o.t !== "delete" || ops.some((x, j) => j > i && x.t === "upsert" && x.table === o.table && x.row[def(o.table).id] === o.id)) continue;
        db.del(o.table, o.id);
        deleted.push({ table: o.table, id: o.id });
      }
    });
    const poRef = ops.map((o) => o.row ? o.table === "pos" ? o.row.id : o.row.poId : "").filter(Boolean)[0] || "";
    const detail = ops.map((o) => `${o.t} ${o.table}:${o.t === "upsert" ? o.row[def(o.table).id] : o.id}`).join("; ").slice(0, 1500);
    try {
      if (rid) {
        const full = JSON.stringify({ applied, deleted });
        host.cachePut("rid:" + user.loginId + ":" + rid, full.length < 9e4 ? full : "{}", SESSION_TTL);
      }
      db.append("log", { id: host.uuid(), time: now, user: user.name, role: user.role, action: name, event: String(note || "").slice(0, 300), ref: poRef, detail });
    } catch {
    }
    host.bumpStamp();
    return { applied, deleted, stamp: host.stamp() };
  }
  function history(host, ref) {
    const d = def("log");
    return { entries: host.findRows(d.sheet, "PO Key", ref).map((r) => fromSheet(d, r)).filter((r) => r.ref === ref && r.event).map((r) => ({ id: r.id, time: r.time, by: r.user, text: r.event })) };
  }
  function upload(host, db, user, req) {
    if (!user.permissions.some((p) => ["advance.pay", "payment.make", "receipt.create", "po.save", "master.manage"].indexOf(p) >= 0)) throw new ApiError("Not allowed to upload", "FORBIDDEN");
    const b64 = String(req.data || "");
    if (!b64 || b64.length * 0.75 > MAX_FILE_BYTES) throw new ApiError("File is empty or larger than 8 MB");
    if (!/^(image\/|application\/pdf$)/.test(String(req.mime))) throw new ApiError("Only images and PDF files are allowed");
    const safe = String(req.name || "file").replace(/[^\w.\- ]+/g, "_").slice(0, 80);
    const sub = String(req.folder || "General").replace(/[^\w.\- ]+/g, "_").slice(0, 40);
    const s = settingsOf(db);
    const f = host.saveFile(s.DriveFolderId || "", sub, `${host.now().slice(0, 10)}_${user.loginId}_${safe}`, String(req.mime), b64);
    if (f.folderId !== s.DriveFolderId) {
      const row = db.find("settings", "DriveFolderId");
      db.put("settings", { ...row || { key: "DriveFolderId", description: "" }, value: f.folderId });
    }
    return { fileId: f.id, name: safe };
  }
  function usersList(db) {
    return { users: db.rows("users").map((u) => ({ hasPassword: !!String(u.password).trim(), loginId: u.loginId, name: u.name, role: u.role, department: u.department, level: u.level, reportsTo: u.reportsTo, active: u.active })), roles: db.rows("roles").map((r) => ({ role: r.role, level: r.level })) };
  }
  var text100 = (s) => {
    const v = String(s != null ? s : "").slice(0, 100);
    return /^[=+@]/.test(v) ? " " + v : v;
  };
  function usersSave(host, db, req) {
    const u = req.user || {};
    const id = String(u.loginId || "").trim();
    if (!/^[A-Za-z0-9._-]{3,30}$/.test(id)) throw new ApiError("Login ID: 3-30 letters, numbers, . _ -");
    if (!db.rows("roles").some((r) => lc(r.role) === lc(u.role))) throw new ApiError("Unknown role. Add it to the Roles tab first.");
    const cur = db.rows("users").find((r) => lc(r.loginId) === lc(id));
    if (!cur && !u.password) throw new ApiError("Set a password for the new user");
    if (u.password && String(u.password).length < 6) throw new ApiError("Password must be at least 6 characters");
    db.put("users", {
      loginId: cur ? cur.loginId : id,
      password: u.password ? hashPw(id, String(u.password)) : cur.password,
      name: text100(u.name),
      role: text100(u.role),
      department: text100(u.department),
      level: Number(u.level) || 0,
      reportsTo: text100(u.reportsTo),
      active: u.active !== false
    });
    if (u.password) host.cacheRemove("fail:" + lc(id));
  }
  function changePassword(host, db, user, req) {
    const u = db.rows("users").find((r) => r.loginId === user.loginId);
    if (hashPw(u.loginId, String(req.oldPassword)) !== u.password && u.password !== String(req.oldPassword)) throw new ApiError("Current password is wrong");
    if (String(req.newPassword || "").length < 6) throw new ApiError("New password must be at least 6 characters");
    const next = { ...u, password: hashPw(u.loginId, String(req.newPassword)) };
    db.put("users", next);
    host.cachePut("sess:" + req.token, sessionOf(next), SESSION_TTL);
  }
  function handle(host, req) {
    try {
      if (!req || typeof req !== "object") throw new ApiError("Bad request");
      if (req.action === "ping") return { ok: true, pong: true, server: SERVER_VERSION };
      if (!host.read(TABLES.users.sheet).length) throw new ApiError("The Sheet is not set up yet. Run setup() in Apps Script first.", "SETUP");
      const fresh = () => new Db(host);
      switch (req.action) {
        case "login":
          return { ok: true, ...host.withLock(() => login(host, fresh(), req)) };
        case "logout":
          host.cacheRemove("sess:" + req.token);
          return { ok: true };
        case "stamp": {
          const who = host.cacheGet("sess:" + req.token);
          if (!who) throw new ApiError("Session expired. Please log in again.", "AUTH");
          host.cachePut("sess:" + req.token, who, SESSION_TTL);
          return { ok: true, stamp: host.stamp() };
        }
        case "bootstrap": {
          const d = fresh(), b = bootstrap(host, d, authenticate(host, d, req.token), !!req.all, false);
          if (!b.todo) return { ok: true, ...b };
          return { ok: true, ...host.withLock(() => {
            const d2 = fresh();
            return bootstrap(host, d2, authenticate(host, d2, req.token), !!req.all);
          }) };
        }
        case "commit":
          return { ok: true, ...host.withLock(() => {
            const d = fresh();
            return commit(host, d, authenticate(host, d, req.token), String(req.name), req.ops, req.note, String(req.rid || "").slice(0, 60));
          }) };
        case "history": {
          const d = fresh();
          authenticate(host, d, req.token);
          return { ok: true, ...history(host, String(req.ref)) };
        }
        case "upload":
          return { ok: true, ...host.withLock(() => {
            const d = fresh();
            return upload(host, d, authenticate(host, d, req.token), req);
          }) };
        case "file": {
          const d = fresh(), id = String(req.fileId || "");
          authenticate(host, d, req.token);
          if (!id || !(d.rows("receipts").some((r) => r.invoiceFile === id) || d.rows("payments").some((r) => r.screenshot === id) || d.rows("pos").some((r) => r.poFile === id))) throw new ApiError("This file is not part of the system", "FORBIDDEN");
          return { ok: true, ...host.readFile(String(req.fileId)) };
        }
        case "changePassword":
          return host.withLock(() => {
            const d = fresh();
            changePassword(host, d, authenticate(host, d, req.token), req);
            return { ok: true };
          });
        case "users.list": {
          const d = fresh();
          const u = authenticate(host, d, req.token);
          need(u, "users.manage");
          return { ok: true, ...usersList(d) };
        }
        case "users.save":
          return host.withLock(() => {
            var _a;
            const d = fresh();
            const u = authenticate(host, d, req.token);
            need(u, "users.manage");
            usersSave(host, d, req);
            d.append("log", { id: host.uuid(), time: host.now(), user: u.name, role: u.role, action: "users.save", event: "", ref: "", detail: "user " + String((_a = req.user) == null ? void 0 : _a.loginId) });
            host.bumpStamp();
            return { ok: true, ...usersList(d) };
          });
        default:
          throw new ApiError("Unknown request");
      }
    } catch (e) {
      if (e instanceof ApiError) return { ok: false, error: e.message, code: e.code };
      return { ok: false, error: "Server error: " + ((e == null ? void 0 : e.message) || e), code: "SERVER" };
    }
  }
  var OLD_LETTERHEAD_ROWS = {
    CompanyLegalName: ["", "Little Nap Recliners", "Little Nap Subhav India Pvt. Ltd."],
    CompanyAddress: ["", "Shree Shubham Logistics Park, 27-28, AB Road Bypass|Dewas, Indore, Madhya Pradesh 455001, India"],
    CompanyGSTIN: ["", "23AAFCL2047L1ZK"],
    CompanyCIN: ["", "U36999MP2022PTC063150"],
    CompanyPhone: ["", "+91 62320 05722"],
    CompanyEmail: ["", "inquiry@lnsindia.co.in"],
    CompanyWebsite: ["", "www.lnsindia.co.in"],
    DeliverTo: ["", "Little Nap Subhav Manufacturing Plant, Shree Shubham Logistics Park, 27-28, AB Road Bypass, Dewas, Madhya Pradesh 455001"]
  };
  var RENAMED_HEADERS = [["POLines", "Price Query to HO", "Price Query to Admin"]];
  function mergeCaHoIntoAdmin(host) {
    const db = new Db(host);
    const old = db.rows("roles").filter((r) => /^(ca|ho)$/i.test(String(r.role).trim()));
    if (!old.length) return;
    const now = host.now();
    const ca = old.find((r) => /^ca$/i.test(String(r.role).trim()));
    const admin = db.rows("roles").find((r) => lc(r.role) === "admin");
    if (admin && String(admin.approvesAbove).trim() === "") {
      const limit = ca && String(ca.approvesAbove).trim() !== "" ? ca.approvesAbove : "1000000";
      db.touch("roles", { ...admin, approvesAbove: limit });
    }
    const users = db.rows("users");
    const gone = users.filter((u) => /^(ca|ho)$/i.test(String(u.role).trim()) && lc(u.loginId).indexOf("demo.") === 0);
    users.filter((u) => /^(ca|ho)$/i.test(String(u.role).trim()) && gone.indexOf(u) < 0).forEach((u) => db.touch("users", { ...u, role: "Admin", level: 5 }));
    for (const p of db.rows("pos")) {
      const route = String(p.route).split(",").map((x) => lc(x) === "ca" ? "Admin" : x).join(",");
      const status = lc(p.status) === "pending ca" ? "Pending Admin" : p.status;
      if (route !== p.route || status !== p.status) db.touch("pos", { ...p, route, status, _v: (p._v || 0) + 1, _at: now, _by: "migration" });
    }
    gone.sort((a, b) => b.__row - a.__row).forEach((u) => host.remove(def("users").sheet, u.__row));
    old.sort((a, b) => b.__row - a.__row).forEach((r) => host.remove(def("roles").sheet, r.__row));
  }
  function fillDefaultScreens(host) {
    var _a, _b;
    const db = new Db(host);
    for (const r of db.rows("roles")) {
      const def_ = DEFAULT_SCREENS[String(r.role).trim()];
      const cell = String((_a = r.screens) != null ? _a : "").trim();
      const norm = (xs) => xs.map((x) => x.trim().toLowerCase()).sort().join("|");
      const wasStarting = ((_b = PREVIOUS_DEFAULT_SCREENS[String(r.role).trim()]) != null ? _b : []).some((old) => norm(old) === norm(cell.split(/[,;|]/)));
      if (def_ && (!cell || wasStarting)) db.touch("roles", { ...r, screens: def_.join(", ") });
    }
  }
  function standardiseDates(host) {
    for (const k of Object.keys(TABLES)) {
      const d = def(k);
      const dateCols = allCols(d).filter((c2) => c2.type === "date" || c2.type === "datetime");
      if (!dateCols.length) continue;
      for (const r of host.read(d.sheet)) {
        const patch = {};
        for (const c2 of dateCols) {
          const v = r[c2.header];
          if (v === "" || v == null) continue;
          const want = c2.type === "date" ? showDate(v) : showDateTime(parseDateTime(v));
          if (want !== String(v)) patch[c2.header] = want;
        }
        if (Object.keys(patch).length) host.update(d.sheet, r.__row, patch);
      }
    }
  }
  function setup(host, extra) {
    const keys = Object.keys(TABLES);
    for (const [sheet, from, to] of RENAMED_HEADERS) host.renameHeader(sheet, from, to);
    for (const k of keys) {
      const d = def(k);
      const cols = allCols(d);
      host.ensureSheet(d.sheet, cols.map((c2) => c2.header), cols.filter((c2) => c2.type === "text" || c2.type === "date" || c2.type === "datetime").map((c2) => c2.header), d.color);
    }
    const db = new Db(host);
    const fill = (rows) => {
      for (const k of Object.keys(rows)) {
        if (db.rows(k).length) continue;
        for (const r of rows[k]) db.put(k, def(k).kind === "data" ? { ...r, _v: 1, _at: host.now(), _by: "setup" } : r);
      }
    };
    if (extra) fill(extra);
    fill(configSeed());
    for (const s of configSeed().settings) if (!db.find("settings", s.key)) db.put("settings", s);
    const stale = db.rows("settings").filter((r) => OLD_LETTERHEAD_ROWS[r.key] && OLD_LETTERHEAD_ROWS[r.key].indexOf(r.value) >= 0);
    stale.sort((a, b) => b.__row - a.__row).forEach((r) => host.remove(def("settings").sheet, r.__row));
    mergeCaHoIntoAdmin(host);
    fillDefaultScreens(host);
    standardiseDates(host);
    tidy(host);
    return "Setup complete.";
  }
  function loadSample(host, today, full = false) {
    const db = new Db(host);
    if (DATA_TABLES.some((k) => db.rows(k).length > 0)) return "Not loaded: the spreadsheet already has data. Sample data is only added to an empty system.";
    const data = sampleData(today);
    const keys = Object.keys(data).filter((k) => full || k === "vendors" || k === "items" || k === "prices");
    for (const k of keys) for (const r of data[k]) db.put(k, r);
    for (const u of sampleUsers()) if (!db.rows("users").some((x) => lc(x.loginId) === lc(u.loginId))) db.put("users", u);
    host.bumpStamp();
    return (full ? "Sample data loaded: 7 vendors, 12 items, 19 vendor prices, 10 POs, receipts, payments, stock movements. " : "Sample data loaded: 7 vendors, 12 items and 19 vendor prices (no POs, receipts, payments or stock - you create those). ") + "Log in with demo.purchase / demo.factory / demo.accounts / demo.store (password Demo@1234), and use your own admin login for the Admin parts. Remove everything with clearAllDataBeforeGoingLive() before real use.";
  }
  function clearAllData(host) {
    let n = 0;
    const wipe = (sheet) => {
      const rows = host.read(sheet);
      rows.sort((a, b) => b.__row - a.__row).forEach((r) => {
        host.remove(sheet, r.__row);
        n++;
      });
    };
    DATA_TABLES.forEach((k) => wipe(def(k).sheet));
    wipe(def("log").sheet);
    host.read(def("users").sheet).filter((u) => lc(u[def("users").cols[0].header]).indexOf(SAMPLE_USER_PREFIX) === 0).sort((a, b) => b.__row - a.__row).forEach((u) => {
      host.remove(def("users").sheet, u.__row);
      n++;
    });
    host.bumpStamp();
    return n;
  }
  return __toCommonJS(core_exports);
})();
