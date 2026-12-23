// Runs the generated apps-script/Code.gs inside a vm with a fake SpreadsheetApp/Drive/Script services (ONE spreadsheet).
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const chain = (o) => new Proxy(o, { get: (t, p) => (p in t ? t[p] : typeof p === 'symbol' ? undefined : () => chain(t)) });
function makeEnv() {
const grids = new Map([['Sheet1', { rows: [], color: '' }]]);
const calls = { n: 0 };   // every call into the fake Sheets API (each is a slow network round trip on the real one)
const C = (f) => (...a) => { calls.n++; return f(...a); };
let uiAnswer = 'YES';
const order = []; // what happened around the lock
const mkSheet = (name) => {
  const g = grids.get(name);
  if (g.max === undefined) g.max = 1000; // a new tab has 1,000 rows, and nothing can be written below the last one
  if (g.obj) return g.obj; // stable identity, like the real API
  const ensure = (r, c) => { while (g.rows.length < r) g.rows.push([]); g.rows.forEach(row => { while (row.length < c) row.push(''); }); };
  const inside = (last) => { if (last > g.max) throw new Error('The coordinates of the range are outside the dimensions of the sheet.'); };
  const range = (r, c, nr = 1, nc = 1) => (inside(r + nr - 1), chain({ setDataValidation: (v) => { (g.dv = g.dv || {})[c] = v; }, setNote: (v) => { (g.notes = g.notes || {})[c] = v; },
    getValues: C(() => { ensure(r + nr - 1, c + nc - 1); return Array.from({ length: nr }, (_, i) => g.rows[r - 1 + i].slice(c - 1, c - 1 + nc)); }),
    setValues: C((v) => { ensure(r + nr - 1, c + nc - 1); v.forEach((row, i) => row.forEach((x, j) => { g.rows[r - 1 + i][c - 1 + j] = x; })); return range(r, c, nr, nc); }),
    setValue: (x) => { ensure(r, c); g.rows[r - 1][c - 1] = x; return range(r, c, nr, nc); },
    setFontWeight: () => range(r, c, nr, nc), setBackground: () => range(r, c, nr, nc), setNumberFormat: () => range(r, c, nr, nc),
  }));
  return (g.obj = chain({
    getFilter: () => g.filter, hideColumns: (c) => { (g.hidden = g.hidden || new Set()).add(c); },
    insertColumnAfter: (c) => { ensure(1, 1); g.rows.forEach(r => r.splice(c, 0, '')); },
    setFrozenRows: () => {}, setTabColor: (c) => { g.color = c; }, getLastColumn: C(() => Math.max(0, ...g.rows.map(r => r.length))),
    getLastRow: C(() => g.rows.filter(r => r.some(x => x !== '')).length), getMaxRows: C(() => g.max), insertRowsAfter: (at, n) => { assert.ok(at <= g.max); g.max += n; }, getRange: C(range),
    getDataRange: C(() => range(1, 1, g.rows.length, Math.max(1, ...g.rows.map(r => r.length)))), deleteRow: (i) => { inside(i); g.rows.splice(i - 1, 1); g.max--; },
  }));
};
const ss = {
  getId: () => 'BOOK1', getName: () => 'Little Nap ERP', getUrl: () => 'https://docs.google.com/spreadsheets/d/BOOK1', getSpreadsheetTimeZone: () => 'Asia/Kolkata',
  getSheetByName: (n) => (grids.has(n) ? mkSheet(n) : null), insertSheet: (n) => { grids.set(n, { rows: [], color: '' }); return mkSheet(n); },
  getSheets: () => [...grids.keys()].map(mkSheet), deleteSheet: (s) => { for (const [n] of grids) if (mkSheet(n) === s) grids.delete(n); },
};
const props = {}, cache = new Map(), triggers = [], copies = [];
let updated = 1;
const ctx = {
  SpreadsheetApp: { flush: () => order.push('flush'), newDataValidation: () => { const o = {}; const b = { requireValueInList: (l) => { o.list = l; return b; }, requireValueInRange: () => { o.range = true; return b; }, setAllowInvalid: () => b, build: () => o }; return b; }, getActiveSpreadsheet: () => ss, openById: () => ss, getUi: () => ({ ButtonSet: { YES_NO: 'YES_NO' }, Button: { YES: 'YES' }, alert: (...a) => (a.length === 3 ? uiAnswer : undefined) }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
  CacheService: { getScriptCache: () => ({ get: k => cache.get(k) ?? null, put: (k, v) => cache.set(k, v), remove: k => cache.delete(k) }) },
  LockService: { getScriptLock: () => ({ waitLock: () => order.push('lock'), releaseLock: () => order.push('release') }) },
  DriveApp: {
    getFileById: () => ({ getName: () => 'Little Nap ERP', getLastUpdated: () => ({ getTime: () => updated++ }), makeCopy: (n) => { copies.push(n); } }),
    getFoldersByName: () => ({ hasNext: () => false }), createFolder: () => ({ getFiles: () => ({ hasNext: () => false }) }),
  },
  ScriptApp: { getProjectTriggers: () => triggers, deleteTrigger: (t) => { triggers.splice(triggers.indexOf(t), 1); }, newTrigger: (fn) => ({ timeBased: () => ({ everyDays: () => ({ atHour: () => ({ create: () => triggers.push({ getHandlerFunction: () => fn }) }) }) }) }) },
  Utilities: {
    getUuid: randomUUID, formatDate: (d) => d.toISOString().slice(0, 10),
    newBlob: (bytes, mime, name) => ({ bytes, mime, name }), base64Decode: (s) => [...Buffer.from(s, 'base64')], base64Encode: (b) => Buffer.from(b).toString('base64'),
  },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ s, setMimeType() { return this; }, getContent() { return this.s; } }) },
  Logger: { log: () => {} }, console,
};
vm.createContext(ctx);
vm.runInContext(readFileSync('apps-script/Code.gs', 'utf8'), ctx);
return { ctx, order, grids, props, triggers, copies, calls, setAnswer: (a) => { uiAnswer = a; } };
}

const env = makeEnv();
const { ctx, grids, props, triggers, copies, calls } = env;
const post = (o) => JSON.parse(vm.runInContext('doPost', ctx)({ postData: { contents: JSON.stringify(o) } }).getContent());
const up = (table, row) => ({ t: 'upsert', table, row });

assert.equal(post({ action: 'login', loginId: 'admin', password: 'x' }).code, 'SETUP', 'not set up yet');
const msg = vm.runInContext('setup()', ctx);
assert.match(msg, /Your spreadsheet/);
assert.equal([...grids.keys()].length, 12, 'exactly 12 tabs, no leftover Sheet1: ' + [...grids.keys()].join(','));
assert.equal(grids.get('Users').color, '#e69138'); assert.equal(grids.get('Vendors').color, '#38761d'); assert.equal(grids.get('Stock').color, '#999999');
assert.equal(grids.get('Vendors').rows.length, 1, 'no sample data: only the header row');

{ // made for people: drop-downs, notes, technical columns out of sight; running setup again changes nothing
  const col = (t, h) => grids.get(t).rows[0].indexOf(h) + 1;
  for (const [t, h] of [['Prices', 'Item ID'], ['Prices', 'Key (auto)'], ['Items', 'Version'], ['Stock', 'Key']]) assert.ok(grids.get(t).hidden.has(col(t, h)), t + ' ' + h + ' hidden');
  assert.ok(!grids.get('Prices').hidden.has(col('Prices', 'Vendor Name')));
  assert.ok(grids.get('Prices').dv[col('Prices', 'Item Name')].range && grids.get('Users').dv[col('Users', 'Role')].range);
  assert.deepEqual([...grids.get('Items').dv[col('Items', 'Active (Yes/No)')].list], ['Yes', 'No']);
  assert.match(grids.get('Users').notes[col('Users', 'Password')], /long code/);
  const before = JSON.stringify([...grids].map(([n, x]) => [n, x.rows]));
  vm.runInContext('setup()', ctx); vm.runInContext('tidySheet()', ctx);
  assert.equal(JSON.stringify([...grids].map(([n, x]) => [n, x.rows])), before);
}
{ // a sheet from the previous version: new columns land next to their neighbours and no value moves to a wrong heading
  const e = makeEnv(); vm.runInContext('setup()', e.ctx);
  const it = e.grids.get('Items'), drop = ['Item Code', 'Group', 'Daily Use', 'Lead Time (days)', 'Safety Factor'];
  const keep = it.rows[0].map((h, i) => [h, i]).filter(([h]) => !drop.includes(h)); it.rows[0] = keep.map(x => x[0]);
  it.rows.length = 1; it.rows.push(it.rows[0].map(h => 'v:' + h));
  vm.runInContext('setup()', e.ctx);
  assert.equal(it.rows[0].indexOf('Item Code'), it.rows[0].indexOf('Item Name') + 1);
  it.rows[0].forEach((h, i) => assert.equal(it.rows[1][i], drop.includes(h) ? '' : 'v:' + h, h));
}
assert.match(post({ action: 'login', loginId: 'admin', password: 'x' }).error, /No password/);
const hdr = grids.get('Users').rows[0];
grids.get('Users').rows[1][hdr.indexOf('Password')] = 'First-Pass-1';
const adm = post({ action: 'login', loginId: 'admin', password: 'First-Pass-1' });
assert.ok(adm.ok, adm.error);
assert.ok(String(grids.get('Users').rows[1][hdr.indexOf('Password')]).startsWith('sha256:'), 'password hashed in the sheet');

for (const [id, role, level] of [['boss', 'Admin', 5], ['buyer', 'Purchase', 2], ['store', 'Inventory', 1]]) {
  const r = post({ action: 'users.save', token: adm.token, user: { loginId: id, name: id, role, department: role, level, active: true, password: 'pass-' + id } });
  assert.ok(r.ok, r.error);
}
const tok = (id) => post({ action: 'login', loginId: id, password: 'pass-' + id }).token;
const ho = tok('boss'), buyer = tok('buyer'), store = tok('store');

// Admin builds master data: one item, two vendors with different prices
let r = post({ action: 'commit', token: ho, name: 'master.manage', note: 'master', ops: [
  up('items', { id: 'I1', name: 'Foam sheet', unit: 'sheet', category: '', minStock: 10, active: true }),
  ...['V1', 'V2'].map((id, n) => up('vendors', { id, name: 'Vendor ' + id, contact: '', email: '', whatsapp: '', msme: n === 0, msmeType: 'Small', udyamNo: 'UDYAM-DL-01-000000' + n, gstin: '', pan: '', address: '', city: '', state: '', paymentTermsDays: 30, bankName: '', accountNo: '', ifsc: '', active: true })),
  up('prices', { id: 'V1:I1', vendorId: 'V1', itemId: 'I1', price: 1850 }), up('prices', { id: 'V2:I1', vendorId: 'V2', itemId: 'I1', price: 1790 }),
] });
assert.ok(r.ok, r.error);
const b = post({ action: 'bootstrap', token: buyer });
assert.ok(b.ok && b.data.vendors.length === 2 && b.data.prices.length === 2 && b.data.users === undefined);
const row = grids.get('Prices').rows;
assert.ok(row[1].includes('Vendor V1') && row[1].includes('Foam sheet'), 'readable names are written next to the IDs');

// Purchase creates a PO at Vendor 2's price; tampered price refused
const po = (price) => [up('pos', { id: 'p1', vendorId: 'V2', terms: 'x', advanceRequired: false, advanceAmount: 0, expectedDate: '2026-12-01', status: 'Draft', advanceStatus: 'Not Required', route: '', step: 0, date: '2026-10-12' }), up('poLines', { id: 'p1:I1', poId: 'p1', itemId: 'I1', qty: 5, price })];
assert.match(post({ action: 'commit', token: buyer, name: 'po.save', ops: po(1850) }).error, /vendor price/, "Vendor 1's price can't be used on Vendor 2's PO");
r = post({ action: 'commit', token: buyer, name: 'po.save', note: 'Draft created', ops: po(1790) });
assert.ok(r.ok, r.error);
assert.equal(r.applied.find(a => a.table === 'pos').row.poNo, 'PO-0001');
r = post({ action: 'commit', token: buyer, name: 'po.save', ops: [{ t: 'delete', table: 'poLines', id: 'p1:I1' }, up('poLines', { id: 'p1:I1b', poId: 'p1', itemId: 'I1', qty: 7, price: 1790 })] });
assert.match(r.error || '', /Invalid PO line/);
r = post({ action: 'commit', token: buyer, name: 'po.save', ops: [{ t: 'delete', table: 'poLines', id: 'p1:I1' }, up('poLines', { id: 'p1:I1', poId: 'p1', itemId: 'I1', qty: 7, price: 1790 })] });
assert.ok(r.ok, r.error); // changing quantity of a line works
// stock: adjust-in needs the Admin; store issues
assert.equal(post({ action: 'commit', token: store, name: 'stock.adjust', ops: [up('stock', { id: 'a1', date: '2026-10-12', itemId: 'I1', type: 'ADJUST', qty: 50, note: 'Opening stock' })] }).code, 'FORBIDDEN');
assert.ok(post({ action: 'commit', token: ho, name: 'stock.adjust', note: 'Opening', ops: [up('stock', { id: 'a1', date: '2026-10-12', itemId: 'I1', type: 'ADJUST', qty: 50, note: 'Opening stock' })] }).ok);
assert.match(post({ action: 'commit', token: store, name: 'stock.issue', ops: [up('stock', { id: 'o1', date: '2026-10-12', itemId: 'I1', type: 'OUT', qty: 80, toDept: 'Production' })] }).error, /Only 50/);
assert.ok(post({ action: 'commit', token: store, name: 'stock.issue', note: 'Issued', ops: [up('stock', { id: 'o1', date: '2026-10-12', itemId: 'I1', type: 'OUT', qty: 20, toDept: 'Production' })] }).ok);
assert.ok(grids.get('Stock').rows.length === 3, 'stock ledger rows written');
assert.ok(grids.get('Log').rows.length > 5, 'log written to the same spreadsheet');
const s1 = post({ action: 'stamp', token: buyer }).stamp;
post({ action: 'commit', token: store, name: 'stock.issue', ops: [up('stock', { id: 'o2', date: '2026-10-12', itemId: 'I1', type: 'OUT', qty: 1, toDept: 'Production' })] });
assert.notEqual(post({ action: 'stamp', token: buyer }).stamp, s1, 'stamp changes after a save');

// backups
vm.runInContext('installBackup()', ctx);
assert.equal(triggers.length, 1, 'one nightly backup, however often it is switched on'); assert.ok(copies.length >= 2, 'setup makes a copy before it changes an existing sheet');
console.log('Code.gs smoke test passed (one spreadsheet, 12 tabs, setup, password in sheet, users, multi-vendor prices, PO, stock, stamp, backup)');

// ---- optional sample data through the real Code.gs
{
  const e2 = makeEnv();
  const post2 = (o) => JSON.parse(vm.runInContext('doPost', e2.ctx)({ postData: { contents: JSON.stringify(o) } }).getContent());
  vm.runInContext('setup()', e2.ctx);
  const msg = vm.runInContext('loadSampleData()', e2.ctx);
  assert.match(msg, /Sample data loaded/);
  assert.equal(e2.grids.get('Vendors').rows.length, 8, 'sample vendors are in the sheet');
  assert.equal(e2.grids.get('Items').rows.length, 13);
  for (const tab of ['PurchaseOrders', 'POLines', 'Receipts', 'Payments', 'Stock']) assert.equal(e2.grids.get(tab).rows.length, 1, tab + ' is empty: you create POs, receipts and stock yourself');
  assert.match(vm.runInContext('loadSampleData()', e2.ctx), /Not loaded/);
  const login = post2({ action: 'login', loginId: 'demo.purchase', password: 'Demo@1234' });
  assert.ok(login.ok, login.error);
  const bt = post2({ action: 'bootstrap', token: login.token });
  assert.equal(bt.data.pos.length, 0); assert.equal(bt.data.vendors.length, 7);
  // the readable text columns in the sheet
  const vrow = e2.grids.get('Vendors').rows[1];
  assert.ok(vrow.includes('Sharma Mechanisms Pvt Ltd') && vrow.some(x => String(x).startsWith('UDYAM-')));
  // clearing needs a YES
  e2.setAnswer('NO');
  assert.match(vm.runInContext('clearAllDataBeforeGoingLive()', e2.ctx), /Cancelled/);
  assert.equal(e2.grids.get('Vendors').rows.length, 8);
  e2.setAnswer('YES');
  assert.match(vm.runInContext('clearAllDataBeforeGoingLive()', e2.ctx), /rows deleted/);
  for (const tab of ['Vendors', 'Items', 'Prices', 'PurchaseOrders', 'POLines', 'Receipts', 'Payments', 'Stock', 'Log']) assert.equal(e2.grids.get(tab).rows.length, 1, tab + ' has only its header row again');
  assert.equal(e2.grids.get('Users').rows.length, 2, 'admin kept, demo.* logins removed');
  console.log('Code.gs sample data + cleanup passed');
}

// ---- a real tab has 1,000 rows: saves must go on when it is full, and a save that fails leaves nothing behind
{
  const L = grids.get('Log'), S = grids.get('Stock'), issue = (id, rid) => post({ action: 'commit', token: store, name: 'stock.issue', rid, ops: [up('stock', { id, date: '2026-10-13', itemId: 'I1', type: 'OUT', qty: 1, toDept: 'Production' })] });
  while (L.rows.length < L.max) L.rows.push(L.rows[1].map(x => (x === '' ? '' : 'old')));
  while (S.rows.length < S.max) S.rows.push([...S.rows[1].map((x, i) => (S.rows[0][i] === 'Key' ? 'full' + S.rows.length : x))]);
  const n = S.rows.length;
  r = issue('full-1', 'req-1'); assert.ok(r.ok, r.error);
  assert.equal(S.rows.length, n + 1); assert.equal(S.max, 1500); assert.ok(L.max > 1000, 'the Log grows too');
  // the answer got lost and the app sends the same request again: same answer, no second row
  const again = issue('full-1', 'req-1'); assert.ok(again.ok && again.again, again.error); assert.equal(S.rows.length, n + 1);
  // everything is in the Sheet before the lock is given back
  assert.deepEqual(env.order.slice(-2), ['flush', 'release']);
  // a write that breaks in the middle (receipt saved, stock refused) is taken back completely
  const R = grids.get('Receipts'), keep = R.rows.length, poRow = () => JSON.stringify(grids.get('PurchaseOrders').rows);
  grids.get('PurchaseOrders').rows[1][grids.get('PurchaseOrders').rows[0].indexOf('Status')] = 'Sent to Vendor';
  const before = poRow(), many = S.obj, real = many.getRange;
  S.obj = new Proxy(many, { get: (t, p) => (p === 'getRange' ? (a, ...x) => { if (a > n + 1) throw new Error('quota'); return real(a, ...x); } : t[p]) });
  const rec = (id) => [up('receipts', { id, type: 'Invoice', poId: 'p1', vendorId: 'V2', invoiceNo: 'B1', invoiceDate: '2026-10-13', receivedDate: '2026-10-13', subtotal: 12530, taxTotal: 2255.4, grandTotal: 14785.4, advanceAdjusted: 0, payable: 14785.4, dueDate: '2026-11-13', accepted: false }),
    up('stock', { id: id + ':I1', date: '2026-10-13', itemId: 'I1', type: 'IN', qty: 7, price: 1790, taxRate: 18, receiptId: id })];
  r = post({ action: 'commit', token: store, name: 'receipt.create', ops: rec('rx') });
  assert.equal(r.ok, false); assert.match(r.error, /quota/); assert.equal(R.rows.length, keep, 'no receipt without its stock'); assert.equal(poRow(), before);
  S.obj = many;
  r = post({ action: 'commit', token: store, name: 'receipt.create', ops: rec('rx') }); assert.ok(r.ok, r.error);
}
{ // somebody sorts a tab between reading and writing: the right row is changed all the same
  const e = makeEnv(), H = vm.runInContext('host', e.ctx);
  vm.runInContext('setup()', e.ctx);
  const V = e.grids.get('Vendors'), h = V.rows[0], name = h.indexOf('Vendor Name'), id = h.indexOf('Vendor ID');
  for (const x of ['A', 'B', 'C']) { const row = h.map(() => ''); row[id] = 'V' + x; row[name] = 'Vendor ' + x; V.rows.push(row); }
  const was = (value) => ({ header: 'Vendor ID', value }), names = () => V.rows.slice(1).map(x => x[id] + '=' + x[name]).join();
  V.rows = [h, ...V.rows.slice(1).reverse()];
  H.update('Vendors', 2, { 'Vendor Name': 'First' }, was('VA')); assert.equal(names(), 'VC=Vendor C,VB=Vendor B,VA=First');
  H.updateMany('Vendors', [{ idx: 2, row: { 'Vendor Name': 'One' }, was: was('VA') }, { idx: 3, row: { 'Vendor Name': 'Two' }, was: was('VB') }]); assert.equal(names(), 'VC=Vendor C,VB=Two,VA=One');
  H.remove('Vendors', 2, was('VA')); assert.equal(names(), 'VC=Vendor C,VB=Two');
  assert.throws(() => H.update('Vendors', 2, { 'Vendor Name': 'x' }, was('VZ')), /changed at the same moment/);
  console.log('Full tabs, repeated requests, undo and sorted tabs passed');
}

// ---- speed: number of calls into the Sheets API per request (each one is a network round trip on Google's side)
{
  const measure = (fn) => { const n0 = calls.n; fn(); return calls.n - n0; };
  const nBoot = measure(() => post({ action: 'bootstrap', token: ho }));
  const nPoSave = measure(() => post({ action: 'commit', token: buyer, name: 'po.save', note: 'x', ops: [up('pos', { id: 'p9', vendorId: 'V2', terms: 'x', advanceRequired: false, advanceAmount: 0, expectedDate: '2026-12-01', status: 'Draft', advanceStatus: 'Not Required', route: '', step: 0, date: '2026-10-12' }), up('poLines', { id: 'p9:I1', poId: 'p9', itemId: 'I1', qty: 5, price: 1790 })] }));
  const nLogin = measure(() => post({ action: 'login', loginId: 'buyer', password: 'pass-buyer' }));
  console.log(`Sheets calls: bootstrap ${nBoot}, PO save ${nPoSave}, login ${nLogin}`);
  assert.ok(nBoot <= 28, 'bootstrap reads each tab once: ' + nBoot);
  assert.ok(nPoSave <= 34, 'a PO save stays cheap: ' + nPoSave);
}
