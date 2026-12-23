import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const dir = mkdtempSync(join(tmpdir(), 'erp-test-'));
const entry = join(dir, 'entry.ts');
const cwd = process.cwd();
writeFileSync(entry, ['core', 'memhost', 'sha256', 'schema'].map(m => `export * from '${cwd}/src/shared/${m}';`).join('\n') + `\nexport * from '${cwd}/tests/fixture';`);
const out = join(dir, 'bundle.mjs');
await build({ entryPoints: [entry], bundle: true, format: 'esm', outfile: out, platform: 'node', logLevel: 'error' });
const M = await import(out);

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓', name); } catch (e) { console.error('  ✗', name, '\n   ', e.message); process.exitCode = 1; } };
const TODAY = new Date().toISOString().slice(0, 10);

for (const s of ['', 'abc', 'ünïcode ₹ 123', 'x'.repeat(200)]) assert.equal(M.sha256(s), createHash('sha256').update(s).digest('hex'));

const host = M.createMemHost();
M.setup(host, M.fixture(TODAY));
const call = (req) => M.handle(host, req);
const login = (id, pw = id + '123') => call({ action: 'login', loginId: id, password: pw });
const tokenOf = (id) => { const r = login(id); assert.ok(r.ok, r.error); return r.token; };
const T = Object.fromEntries(['admin', 'navneet', 'factoryhead', 'accounts', 'inventory'].map(u => [u, tokenOf(u)]));
const boot = (u, all = false) => call({ action: 'bootstrap', token: T[u], all });
const commit = (u, name, ops, note = '') => call({ action: 'commit', token: T[u], name, ops, note });
const up = (table, row) => ({ t: 'upsert', table, row });
const sheetRow = (tab, pred) => host.read(tab).find(pred);
const sheetRowsOf = (tab, poKey) => host.read(tab).filter(r => r['PO Key'] === poKey);

console.log('single spreadsheet layout');
await test('12 tabs, logins and data in the same file', () => {
  const tabs = Object.values(M.TABLES).map(t => t.sheet);
  assert.equal(tabs.length, 12);
  assert.deepEqual(tabs.slice(0, 3), ['Users', 'Roles', 'Settings']);
  assert.equal(host.read('Users').length, 5); assert.ok(host.read('Vendors').length >= 4);
});

console.log('auth');
await test('plain-text password is hashed on first login', () => {
  assert.ok(sheetRow('Users', r => r['Login ID'] === 'navneet').Password.startsWith('sha256:'));
});
await test('wrong password rejected, 5 failures lock the account', () => {
  assert.equal(login('accounts', 'nope').ok, false);
  for (let i = 0; i < 5; i++) login('accounts', 'bad' + i);
  assert.match(login('accounts').error, /Too many/);
  host.cacheRemove('fail:accounts');
});
await test('inactive user cannot log in; bogus token rejected', () => {
  const r = sheetRow('Users', x => x['Login ID'] === 'inventory');
  host.update('Users', r.__row, { 'Active (Yes/No)': 'No' });
  assert.equal(login('inventory').ok, false);
  host.update('Users', r.__row, { 'Active (Yes/No)': 'Yes' });
  assert.equal(call({ action: 'bootstrap', token: 'bogus' }).code, 'AUTH');
});
await test('bootstrap never leaks users/passwords; permissions come from the Roles tab', () => {
  const b = boot('navneet');
  assert.ok(b.ok); assert.equal(b.data.users, undefined); assert.ok(!JSON.stringify(b).includes('sha256:'));
  assert.ok(b.user.permissions.includes('po.save')); assert.ok(!b.user.permissions.includes('po.approve'));
  assert.ok(boot('factoryhead').user.permissions.includes('po.approve') && boot('admin').user.permissions.includes('po.approve'), 'Factory Head and Admin are the approvers');
  assert.ok(!boot('navneet').user.permissions.includes('po.approve') && !boot('accounts').user.permissions.includes('po.approve') && !boot('inventory').user.permissions.includes('po.approve'));
  const inv = boot('inventory').user.permissions;
  assert.ok(inv.includes('receipt.create') && inv.includes('stock.issue') && !inv.includes('stock.adjust'));
  assert.ok(boot('admin').user.permissions.includes('users.manage'));
  const adm = boot('admin').user.permissions;
  for (const p of ['po.save', 'advance.pay', 'receipt.create', 'stock.issue', 'stock.adjust', 'payment.make', 'master.manage', 'users.manage']) assert.ok(adm.includes(p), 'Admin can ' + p);
});

console.log('PO workflow');
const mkPO = (qty, extra = {}) => [
  up('pos', { id: 'p1', vendorId: 'V2', terms: 't', advanceRequired: false, advanceAmount: 0, expectedDate: '2026-11-01', status: 'Draft', advanceStatus: 'Not Required', route: '', step: 0, date: TODAY, ...extra }),
  up('poLines', { id: 'p1:I3', poId: 'p1', itemId: 'I3', qty, price: 1850 }),
];
await test('price cannot be tampered at PO creation; wrong role / table refused', () => {
  const ops = mkPO(600); ops[1].row.price = 1;
  assert.match(commit('navneet', 'po.save', ops).error, /vendor price/);
  assert.equal(commit('inventory', 'po.save', mkPO(10)).code, 'FORBIDDEN');
  assert.equal(commit('navneet', 'po.save', [up('vendors', { id: 'V9', name: 'x' })]).code, 'FORBIDDEN');
  assert.equal(commit('navneet', 'master.manage', [up('vendors', { id: 'V9', name: 'x' })]).code, 'FORBIDDEN');
});
await test('PO saved as draft: server assigns number and fills readable names', () => {
  const r = commit('navneet', 'po.save', mkPO(600), 'Draft created');
  assert.ok(r.ok, r.error);
  assert.equal(r.applied.find(a => a.table === 'pos').row.poNo, 'PO-0004');
  const row = sheetRow('PurchaseOrders', x => x['PO No'] === 'PO-0004');
  assert.equal(row.Vendor, 'Foam & Fabric Traders');
  assert.equal(sheetRow('POLines', x => x['PO No'] === 'PO-0004').Item, 'Foam sheet 40D');
});
await test('cannot skip approval by submitting as Approved or with a short route', () => {
  const v = boot('navneet').data.pos.find(p => p.id === 'p1')._v;
  const base = { id: 'p1', vendorId: 'V2', terms: 't', advanceRequired: false, advanceAmount: 0, expectedDate: '2026-11-01', advanceStatus: 'Not Required', date: TODAY, _v: v };
  assert.match(commit('navneet', 'po.submit', [up('pos', { ...base, status: 'Approved', route: '', step: 0 })]).error, /route/);
  assert.match(commit('navneet', 'po.submit', [up('pos', { ...base, status: 'Pending Factory Head', route: 'Factory Head', step: 0 })]).error, /route/);
});
await test('submit, Factory Head approves, Admin approves, Purchase sends; history recorded', () => {
  let v = boot('navneet').data.pos.find(p => p.id === 'p1')._v;
  const base = { id: 'p1', vendorId: 'V2', terms: 't', advanceRequired: false, advanceAmount: 0, expectedDate: '2026-11-01', advanceStatus: 'Not Required', date: TODAY };
  const R = 'Factory Head,Admin';
  let r = commit('navneet', 'po.submit', [up('pos', { ...base, status: 'Pending Factory Head', route: R, step: 0, _v: v })], 'Submitted for approval');
  assert.ok(r.ok, r.error); v = r.applied[0].row._v;
  assert.equal(commit('admin', 'po.approve', [up('pos', { ...base, status: 'Approved', route: R, step: 2, _v: v })]).code, 'FORBIDDEN');
  assert.equal(commit('navneet', 'po.approve', [up('pos', { ...base, status: 'Approved', route: R, step: 2, _v: v })]).code, 'FORBIDDEN');
  assert.match(commit('factoryhead', 'po.approve', [up('pos', { ...base, status: 'Approved', route: R, step: 2, _v: v })]).error, /Invalid approval step/);
  r = commit('factoryhead', 'po.approve', [up('pos', { ...base, status: 'Pending Admin', route: R, step: 1, _v: v })], 'Approved – looks fine');
  assert.ok(r.ok, r.error); v = r.applied[0].row._v;
  r = commit('admin', 'po.approve', [up('pos', { ...base, status: 'Approved', route: R, step: 2, _v: v })], 'Approved');
  assert.ok(r.ok, r.error); v = r.applied[0].row._v;
  assert.equal(commit('accounts', 'po.send', [up('pos', { ...base, status: 'Sent to Vendor', route: R, step: 2, sentVia: 'Email', sentTo: 'x', _v: v })]).code, 'FORBIDDEN');
  r = commit('navneet', 'po.send', [up('pos', { ...base, status: 'Sent to Vendor', route: R, step: 2, sentVia: 'Email', sentTo: 'x', _v: v })], 'Sent to vendor via Email');
  assert.ok(r.ok, r.error);
  const h = call({ action: 'history', token: T.navneet, ref: 'p1' }).entries.map(e => e.text);
  assert.deepEqual(h, ['Draft created', 'Submitted for approval', 'Approved – looks fine', 'Approved', 'Sent to vendor via Email']);
});
await test('stale version is a conflict', () => {
  const po3 = boot('navneet').data.pos.find(p => p.id === 'po3');
  const row = { ...po3, terms: 'a' };
  assert.ok(commit('navneet', 'po.save', [up('pos', row)]).ok);
  assert.equal(commit('navneet', 'po.save', [up('pos', { ...row, terms: 'b' })]).code, 'CONFLICT');
});

console.log('goods receipt = stock in');
const rcpt = (o = {}) => {
  const { price = 2400, qty = 100, total = 283200, invoiceNo = 'INV-1', adj = 100000, payable } = o;
  return [
    up('receipts', { id: 'r1', grnNo: '', type: 'Invoice', poId: 'po1', vendorId: 'V1', invoiceNo, invoiceDate: TODAY, receivedDate: TODAY, subtotal: 240000, taxTotal: 43200, grandTotal: total, advanceAdjusted: adj, payable: payable ?? total - adj, dueDate: TODAY, accepted: false, acceptedDate: '', invoiceFile: '' }),
    up('stock', { id: 'r1:I1', date: TODAY, itemId: 'I1', type: 'IN', qty, price, taxRate: 18, receiptId: 'r1', toDept: '', note: '' }),
  ];
};
await test('receipt is verified on the server: price, total, quantity, advance, duplicate invoice', () => {
  assert.match(commit('inventory', 'receipt.create', rcpt({ price: 1 })).error, /PO price/);
  assert.match(commit('inventory', 'receipt.create', rcpt({ total: 1000 })).error, /does not match/);
  assert.match(commit('inventory', 'receipt.create', rcpt({ qty: 250, total: 708000 })).error, /more than the pending/);
  assert.match(commit('inventory', 'receipt.create', rcpt({ adj: 0 })).error, /Advance adjustment/);
  assert.equal(commit('purchase' in T ? 'navneet' : 'navneet', 'receipt.create', rcpt()).code, 'FORBIDDEN');
  const r = commit('inventory', 'receipt.create', rcpt(), 'Goods received, invoice INV-1');
  assert.ok(r.ok, r.error);
  assert.equal(r.applied.find(a => a.table === 'receipts').row.grnNo, 'GRN-0001');
  assert.equal(sheetRow('Receipts', x => x['GRN No'] === 'GRN-0001').Vendor, 'Sharma Mechanisms');
  assert.equal(sheetRow('Stock', x => x.Key === 'r1:I1')['GRN No'], 'GRN-0001');
  const dup = rcpt({ invoiceNo: 'inv-1' }); dup[0].row.id = 'r2'; dup[1].row.id = 'r2:I1'; dup[1].row.receiptId = 'r2';
  assert.match(commit('inventory', 'receipt.create', dup).error, /already booked/);
});
await test('stock in from the receipt shows in balances', () => {
  const b = boot('inventory');
  const bal = (id) => (b.stockBase[id] || 0) + b.data.stock.reduce((a, s) => a + (s.itemId === id ? (s.type === 'OUT' ? -s.qty : s.qty) : 0), 0);
  assert.equal(bal('I1'), 100); assert.equal(bal('I3'), 100);
});
await test('accept invoice (Accounts only) then pay; overpay and edits refused', () => {
  const rr = boot('accounts').data.receipts.find(x => x.id === 'r1');
  const pay = (amount, id = 'pay-' + amount) => [up('payments', { id, kind: 'invoice', poId: 'po1', receiptId: 'r1', amount, date: TODAY, screenshot: '' })];
  assert.match(commit('accounts', 'payment.make', pay(100)).error, /Accept the invoice/);
  assert.equal(commit('inventory', 'invoice.accept', [up('receipts', { ...rr, accepted: true })]).code, 'FORBIDDEN');
  assert.ok(commit('accounts', 'invoice.accept', [up('receipts', { ...rr, accepted: true, acceptedDate: TODAY })]).ok);
  assert.match(commit('accounts', 'payment.make', pay(999999)).error, /more than the balance/);
  assert.ok(commit('accounts', 'payment.make', pay(183200)).ok);
  assert.match(commit('accounts', 'payment.make', pay(1)).error, /more than the balance/);
  const p = boot('accounts').data.payments.find(x => x.id === 'pay-183200');
  assert.equal(commit('accounts', 'payment.make', [up('payments', { ...p, amount: 1 })]).code, 'FORBIDDEN');
  assert.equal(commit('accounts', 'payment.make', [{ t: 'delete', table: 'payments', id: p.id }]).code, 'FORBIDDEN');
});
await test('old pending balance is a receipt of type Opening, paid like an invoice', () => {
  const ob = (o = {}) => [up('receipts', { id: 'ob2', grnNo: '', type: 'Opening', poId: '', vendorId: 'V1', invoiceNo: 'Old bill A-9', invoiceDate: TODAY, receivedDate: TODAY, subtotal: 5000, taxTotal: 0, grandTotal: 5000, advanceAdjusted: 0, payable: 5000, dueDate: TODAY, accepted: true, acceptedDate: TODAY, invoiceFile: '', ...o })];
  assert.equal(commit('inventory', 'opening.add', ob()).code, 'FORBIDDEN');
  assert.match(commit('accounts', 'opening.add', ob({ accepted: false })).error, /Invalid old balance/);
  assert.ok(commit('accounts', 'opening.add', ob()).ok);
  assert.ok(commit('accounts', 'payment.make', [up('payments', { id: 'pob', kind: 'invoice', poId: '', receiptId: 'ob2', amount: 5000, date: TODAY, screenshot: '' })]).ok);
});

console.log('stock out & adjustments');
const stk = (o) => [up('stock', { id: 's-' + Math.random().toString(36).slice(2), date: TODAY, itemId: 'I1', type: 'OUT', qty: 30, toDept: 'Production', note: '', receiptId: '', price: 0, taxRate: 0, ...o })];
await test('issue stock: needs permission, a destination and enough on hand', () => {
  assert.equal(commit('navneet', 'stock.issue', stk({})).code, 'FORBIDDEN');
  assert.match(commit('inventory', 'stock.issue', stk({ toDept: '' })).error, /who the stock is issued to/);
  assert.match(commit('inventory', 'stock.issue', stk({ qty: 500 })).error, /Only 100 pcs/);
  assert.ok(commit('inventory', 'stock.issue', stk({}), 'Issued 30 to Production').ok);
  const b = boot('inventory');
  assert.equal(b.stockBase['I1|'] + b.data.stock.filter(s => s.itemId === 'I1').reduce((a, s) => a + (s.type === 'OUT' ? -s.qty : s.qty), 0), 70);
});
await test('adjustments need the Adjust Stock capability and a reason', () => {
  assert.equal(commit('inventory', 'stock.adjust', stk({ type: 'ADJUST', qty: -2, note: 'damaged' })).code, 'FORBIDDEN');
  assert.match(commit('admin', 'stock.adjust', stk({ type: 'ADJUST', qty: -2, note: '' })).error, /reason/);
  assert.ok(commit('admin', 'stock.adjust', stk({ type: 'ADJUST', qty: -2, note: 'damaged in handling' })).ok);
});

console.log('price queries');
await test('Inventory raises a query on a PO line, Admin resolves it, nobody can change the PO through it', () => {
  const l = boot('inventory').data.poLines.find(x => x.id === 'po1:I1');
  assert.match(commit('inventory', 'query.raise', [up('poLines', { ...l, queryNote: '', queryStatus: 'Open' })]).error, /Invalid price query/);
  assert.match(commit('inventory', 'query.raise', [up('poLines', { ...l, qty: 1, queryNote: 'x', queryStatus: 'Open' })]).error, /Invalid price query/);
  assert.ok(commit('inventory', 'query.raise', [up('poLines', { ...l, queryNote: 'Invoice shows 2500', queryStatus: 'Open' })]).ok);
  const l2 = boot('admin').data.poLines.find(x => x.id === 'po1:I1');
  assert.equal(l2.queryBy, 'Inventory (Factory)');
  assert.equal(commit('navneet', 'master.manage', [up('poLines', { ...l2, queryStatus: 'Resolved' })]).code, 'FORBIDDEN');
  assert.match(commit('admin', 'master.manage', [up('poLines', { ...l2, queryStatus: 'Resolved', price: 1 })]).error, /price query/);
  assert.ok(commit('admin', 'master.manage', [up('poLines', { ...l2, queryStatus: 'Resolved' })]).ok);
});

console.log('master data: several vendors, one item');
await test('same item from several vendors at different prices; add and remove prices', () => {
  const prices = () => boot('admin').data.prices.filter(p => p.itemId === 'I3').map(p => [p.vendorId, p.price]).sort();
  assert.deepEqual(prices(), [['V2', 1850], ['V4', 1790]]);
  assert.ok(commit('admin', 'master.manage', [up('prices', { id: 'V1:I3', vendorId: 'V1', itemId: 'I3', price: 1700 })]).ok);
  assert.equal(prices().length, 3);
  assert.equal(sheetRow('Prices', r => r['Key (auto)'] === 'V1:I3')['Vendor Name'], 'Sharma Mechanisms');
  assert.match(commit('admin', 'master.manage', [up('prices', { id: 'V9:I3', vendorId: 'V9', itemId: 'I3', price: 1 })]).error, /Unknown vendor/);
  assert.equal(commit('navneet', 'master.manage', [up('prices', { id: 'V1:I3', vendorId: 'V1', itemId: 'I3', price: 1 })]).code, 'FORBIDDEN');
  assert.ok(commit('admin', 'master.manage', [{ t: 'delete', table: 'prices', id: 'V1:I3' }]).ok);
  assert.equal(prices().length, 2);
  assert.equal(commit('admin', 'master.manage', [{ t: 'delete', table: 'vendors', id: 'V1' }]).code, 'FORBIDDEN');
});
await test('new PO price follows the vendor-specific price list', () => {
  const ops = [up('pos', { id: 'pv4', vendorId: 'V4', terms: '', advanceRequired: false, advanceAmount: 0, expectedDate: '2026-12-01', status: 'Draft', advanceStatus: 'Not Required', route: '', step: 0, date: TODAY }),
    up('poLines', { id: 'pv4:I3', poId: 'pv4', itemId: 'I3', qty: 10, price: 1850 })];
  assert.match(commit('navneet', 'po.save', ops).error, /vendor price/);
  ops[1].row.price = 1790;
  assert.ok(commit('navneet', 'po.save', ops).ok);
});
await test('formula injection neutralised; Admin edits Udyam details', () => {
  const v = boot('admin').data.vendors.find(x => x.id === 'V1');
  assert.equal(v.udyamNo, 'UDYAM-DL-01-0000001');
  assert.ok(commit('admin', 'master.manage', [up('vendors', { ...v, contact: '=HYPERLINK("http://evil")', udyamNo: 'UDYAM-DL-09-9999999' })]).ok);
  const row = sheetRow('Vendors', r => r['Vendor ID'] === 'V1');
  assert.ok(row['Contact Person'].startsWith(' =') && row['Udyam Registration No'] === 'UDYAM-DL-09-9999999');
});

console.log('editing the Sheet by hand');
await test('vendor / item rows typed by hand get IDs and default to Active', () => {
  host.append('Vendors', { 'Vendor Name': 'Hand Typed Co', 'MSME (Yes/No)': 'Yes', 'Udyam Registration No': 'UDYAM-XX-00-0000000' });
  host.append('Items', { 'Item Name': 'Zip', Unit: 'pcs' });
  const b = boot('admin');
  const v = b.data.vendors.find(x => x.name === 'Hand Typed Co'); const i = b.data.items.find(x => x.name === 'Zip');
  assert.ok(/^V\d+$/.test(v.id) && v.active && v.msme); assert.ok(/^I\d+$/.test(i.id) && i.active);
});
await test('price typed by names only is resolved to IDs', () => {
  host.append('Prices', { 'Vendor Name': 'bharat foam', 'Item Name': 'LEATHERETTE FABRIC', 'Agreed Price (Rs)': 400 });
  const p = boot('admin').data.prices.find(x => x.vendorId === 'V4' && x.itemId === 'I4');
  assert.ok(p && p.price === 400 && p.id === 'V4:I4');
  assert.equal(sheetRow('Prices', r => r['Key (auto)'] === 'V4:I4')['Vendor Name'], 'Bharat Foam');
});
await test('Roles tab edits change permissions and the approval chain immediately', () => {
  const ca = sheetRow('Roles', x => x.Role === 'Admin');
  const key = 'Approves POs above Rs (blank = not an approver)';
  host.update('Roles', ca.__row, { [key]: 5000000 });
  assert.deepEqual(boot('navneet').config.approvers.map(a => [a.role, a.above]), [['Factory Head', 0], ['Admin', 5000000]]);
  const base = { id: 'p5', vendorId: 'V2', terms: '', advanceRequired: false, advanceAmount: 0, expectedDate: '2026-11-01', advanceStatus: 'Not Required', date: TODAY };
  const lines = [up('poLines', { id: 'p5:I3', poId: 'p5', itemId: 'I3', qty: 600, price: 1850 })]; // 1.11M: now only Factory Head
  assert.match(commit('navneet', 'po.save', [up('pos', { ...base, status: 'Pending Factory Head', route: 'Factory Head,Admin', step: 0 }), ...lines]).error, /route/);
  assert.ok(commit('navneet', 'po.save', [up('pos', { ...base, status: 'Pending Factory Head', route: 'Factory Head', step: 0 }), ...lines]).ok);
  host.update('Roles', ca.__row, { [key]: 1000000 });
  const pur = sheetRow('Roles', x => x.Role === 'Purchase');
  host.update('Roles', pur.__row, { 'Create & Send POs': 'No' });
  assert.ok(!boot('navneet').user.permissions.includes('po.save'));
  host.update('Roles', pur.__row, { 'Create & Send POs': 'Yes' });
});

console.log('long-term use: only recent / open records load by default');
await test('a PO settled two years ago stays in the Sheet but is not loaded unless asked', () => {
  const b = boot('accounts');
  assert.ok(b.partial);
  assert.ok(!b.data.pos.some(p => p.id === 'po9') && !b.data.stock.some(s => s.id === 'r9:I4') && !b.data.payments.some(p => p.id === 'pay9'));
  assert.equal(b.stockBase['I4|'], 10, 'its stock is still counted');
  const all = boot('accounts', true);
  assert.ok(all.data.pos.some(p => p.id === 'po9') && all.data.stock.some(s => s.id === 'r9:I4') && !all.partial);
  assert.equal(all.stockBase['I4|'] || 0, 0);
});
await test('open work always loads, even if old', () => {
  const b = boot('accounts');
  assert.ok(b.data.pos.some(p => p.id === 'po1'));
  assert.ok(b.data.receipts.some(r => r.id === 'ob1'), 'unpaid old balance still loads');
});
await test('the change stamp moves on every save (cheap polling)', () => {
  const s1 = call({ action: 'stamp', token: T.navneet }).stamp;
  commit('inventory', 'stock.issue', stk({ qty: 1 }));
  assert.notEqual(call({ action: 'stamp', token: T.navneet }).stamp, s1);
  assert.equal(call({ action: 'stamp', token: 'bogus' }).code, 'AUTH');
});

console.log('users, files');
await test('admin manages users; password reset works; non-admin refused', () => {
  assert.equal(call({ action: 'users.list', token: T.navneet }).code, 'FORBIDDEN');
  const r = call({ action: 'users.save', token: T.admin, user: { loginId: 'newbie', name: 'New B', role: 'Purchase', department: 'Purchase', level: 2, active: true, password: 'secret1' } });
  assert.ok(r.ok, r.error); assert.ok(login('newbie', 'secret1').ok);
  assert.match(call({ action: 'users.save', token: T.admin, user: { loginId: 'bad one', role: 'Purchase', password: 'secret1' } }).error, /Login ID/);
  assert.match(call({ action: 'users.save', token: T.admin, user: { loginId: 'zed', role: 'Nonexistent', password: 'secret1' } }).error, /role/i);
  assert.equal(call({ action: 'changePassword', token: T.navneet, oldPassword: 'wrong', newPassword: 'abcdef' }).ok, false);
  assert.ok(call({ action: 'changePassword', token: T.navneet, oldPassword: 'navneet123', newPassword: 'abcdef' }).ok);
  assert.ok(login('navneet', 'abcdef').ok);
});
await test('files: images/pdf only, round-trip, login required', () => {
  const b64 = Buffer.from('hello').toString('base64');
  assert.equal(call({ action: 'upload', token: T.accounts, name: 'a.exe', mime: 'application/x-msdownload', data: b64 }).ok, false);
  const r = call({ action: 'upload', token: T.accounts, name: 'shot.png', mime: 'image/png', data: b64, folder: 'PO-0001' });
  assert.ok(r.ok, r.error);
  assert.equal(call({ action: 'file', token: T.accounts, fileId: r.fileId }).code, 'FORBIDDEN', 'a file that belongs to no record is not handed out');
  const pay = sheetRow('Payments', x => x.Key === 'pob'); host.update('Payments', pay.__row, { 'Screenshot (Drive ID)': r.fileId });
  assert.equal(call({ action: 'file', token: T.accounts, fileId: r.fileId }).base64, b64);
  assert.equal(call({ action: 'file', token: 'bogus', fileId: r.fileId }).ok, false);
});
await test('log records every write', () => assert.ok(host.read('Log').some(a => a.Action === 'po.approve') && host.read('Log').length > 10));

console.log('fresh install (no sample data)');
await test('a fresh setup has no business data and no usable password', () => {
  const h2 = M.createMemHost();
  M.setup(h2);
  for (const tab of ['Vendors', 'Items', 'Prices', 'PurchaseOrders', 'POLines', 'Receipts', 'Payments', 'Stock']) assert.equal(h2.read(tab).length, 0, tab);
  assert.equal(h2.read('Users').length, 1); assert.equal(h2.read('Roles').length, 5);
  assert.match(M.handle(h2, { action: 'login', loginId: 'admin', password: 'anything' }).error, /No password has been set/);
  h2.update('Users', h2.read('Users')[0].__row, { Password: 'My-Secret-1' });
  const ok = M.handle(h2, { action: 'login', loginId: 'admin', password: 'My-Secret-1' });
  assert.ok(ok.ok, ok.error);
  assert.ok(h2.read('Users')[0].Password.startsWith('sha256:'));
  const b = M.handle(h2, { action: 'bootstrap', token: ok.token });
  assert.equal(b.data.vendors.length, 0); assert.ok(b.user.permissions.includes('users.manage'));
  assert.equal(M.handle(h2, { action: 'bootstrap', token: ok.token }).partial, false);
});

console.log('optional sample data');
await test('sample data loads into an empty system, is consistent, and works with the real workflow', () => {
  const h = M.createMemHost();
  M.setup(h);
  h.update('Users', h.read('Users')[0].__row, { Password: 'Admin-Pass-1' });
  const msg = M.loadSample(h, TODAY, true);
  assert.match(msg, /Sample data loaded/);
  assert.match(M.loadSample(h, TODAY, true), /Not loaded/, 'never loads on top of existing data');
  const tk = (id) => { const r = M.handle(h, { action: 'login', loginId: id, password: 'Demo@1234' }); assert.ok(r.ok, id + ': ' + r.error); return r.token; };
  const B = (t) => M.handle(h, { action: 'bootstrap', token: t, all: true });
  const C = (t, name, ops, note = '') => M.handle(h, { action: 'commit', token: t, name, ops, note });
  const b = B(tk('demo.purchase'));
  assert.equal(b.data.pos.length, 10); assert.equal(b.data.vendors.length, 7); assert.equal(b.data.items.length, 12); assert.equal(b.data.prices.length, 19);
  assert.equal(b.data.prices.filter(p => p.itemId === 'I3').length, 4, 'one item: three vendors, one of them in two brands');
  assert.deepEqual([...new Set(b.data.prices.filter(p => p.itemId === 'I3').map(p => p.brand))].sort(), ['ComfortPlus', 'Duraflex', 'SoftRest']);
  // stock on hand & low-stock alerts
  const onHand = (id, brand) => Object.entries(b.stockBase).filter(([k]) => k.startsWith(id + '|') && (brand === undefined || k === id + '|' + brand.toLowerCase())).reduce((a, [, v]) => a + v, 0)
    + b.data.stock.reduce((a, s) => a + (s.itemId === id && (brand === undefined || s.brand.toLowerCase() === brand.toLowerCase()) ? (s.type === 'OUT' ? -s.qty : s.qty) : 0), 0);
  assert.deepEqual(['I1', 'I2', 'I3', 'I4', 'I5', 'I6'].map(i => onHand(i)), [40, 8, 245, 650, 55, 350]);
  assert.equal(onHand('I3', 'ComfortPlus'), 215); assert.equal(onHand('I3', 'Duraflex'), 30); assert.equal(onHand('I3', 'SoftRest'), 0, 'stock is tracked per brand');
  const low = b.data.items.filter(i => i.minStock > 0 && onHand(i.id) <= i.minStock).map(i => i.id);
  assert.deepEqual(low, ['I1', 'I2'], 'two low-stock items');
  // payments never exceed what is payable; the story the sample tells
  const paid = (rid) => b.data.payments.filter(p => p.receiptId === rid).reduce((a, p) => a + p.amount, 0);
  b.data.receipts.forEach(r => assert.ok(paid(r.id) <= r.payable + 0.01, r.id));
  assert.equal(paid('r1'), 48144); assert.equal(paid('r2'), 150000, 'part-paid MSME invoice'); assert.ok(b.data.receipts.find(r => r.id === 'r2').dueDate < TODAY, 'and it is overdue'); assert.equal(b.data.receipts.find(r => r.id === 'r3').payable - paid('r3'), 551380);
  assert.equal(b.data.receipts.find(r => r.id === 'ob1').dueDate < TODAY, true, 'an overdue MSME old balance');
  assert.equal(b.data.poLines.find(l => l.id === 'po5:I6').queryStatus, 'Open', 'an open price query');
  assert.equal(M.handle(h, { action: 'history', token: tk('demo.purchase'), ref: 'po2' }).entries.length, 7);
  // the sample can be worked through by the real rules
  const po9 = b.data.pos.find(p => p.id === 'po9'), po7 = b.data.pos.find(p => p.id === 'po7');
  assert.ok(C(tk('demo.factory'), 'po.approve', [up('pos', { ...po9, status: 'Approved', step: 1, advanceStatus: 'Not Required' })], 'Approved').ok);
  assert.ok(C(M.handle(h, { action: 'login', loginId: 'admin', password: 'Admin-Pass-1' }).token, 'po.approve', [up('pos', { ...po7, status: 'Approved', step: 2, advanceStatus: 'Requested' })], 'Approved').ok);
  const r4 = b.data.receipts.find(r => r.id === 'r4');
  assert.ok(C(tk('demo.accounts'), 'invoice.accept', [up('receipts', { ...r4, accepted: true, acceptedDate: TODAY })]).ok);
  assert.ok(C(tk('demo.accounts'), 'payment.make', [up('payments', { id: 'px', kind: 'invoice', poId: 'po4', receiptId: 'r4', amount: r4.payable, date: TODAY, screenshot: '' })]).ok);
  assert.ok(C(tk('demo.store'), 'stock.issue', [up('stock', { id: 'sx', date: TODAY, itemId: 'I3', brand: 'ComfortPlus', type: 'OUT', qty: 10, toDept: 'Production', note: '' })]).ok);
  // cleanup before going live keeps the admin, roles and settings
  const n = M.clearAllData(h);
  assert.ok(n > 100);
  for (const tab of ['Vendors', 'Items', 'Prices', 'PurchaseOrders', 'POLines', 'Receipts', 'Payments', 'Stock', 'Log']) assert.equal(h.read(tab).length, 0, tab);
  assert.deepEqual(h.read('Users').map(u => u['Login ID']), ['admin']); assert.equal(h.read('Roles').length, 5); assert.ok(h.read('Settings').length >= 5);
  assert.ok(M.handle(h, { action: 'login', loginId: 'admin', password: 'Admin-Pass-1' }).ok, 'admin still works');
  assert.match(M.loadSample(h, TODAY, true), /Sample data loaded/, 'and it can be loaded again');
});

await test('default sample = only vendors, items and prices (plus demo logins); no POs, receipts, payments, stock or log', () => {
  const h = M.createMemHost();
  M.setup(h);
  M.loadSample(h, TODAY);
  assert.equal(h.read('Vendors').length, 7); assert.equal(h.read('Items').length, 12); assert.equal(h.read('Prices').length, 19);
  for (const tab of ['PurchaseOrders', 'POLines', 'Receipts', 'Payments', 'Stock']) assert.equal(h.read(tab).length, 0, tab);
  assert.ok(h.read('Users').some(u => u['Login ID'] === 'demo.purchase'));
  assert.match(M.loadSample(h, TODAY), /Not loaded/);
});

console.log('role views');
await test('each role gets its own menu (screens) from the Roles tab', () => {
  const screens = (u) => boot(u).user.screens;
  assert.deepEqual(screens('navneet'), ['Dashboard', 'Purchase Orders', 'Stock', 'Accounts', 'Vendors', 'Items & Prices']);
  assert.deepEqual(screens('factoryhead'), ['Dashboard', 'Purchase Orders', 'Stock', 'Accounts']);
  assert.deepEqual(screens('inventory'), ['Dashboard', 'Purchase Orders', 'Goods Receipt', 'Stock']);
  assert.deepEqual(screens('accounts'), ['Dashboard', 'Purchase Orders', 'Stock', 'Accounts', 'Vendors']);
  assert.deepEqual(screens('admin'), ['Dashboard', 'Purchase Orders', 'Goods Receipt', 'Stock', 'Accounts', 'Vendors', 'Items & Prices', 'Users & Access']);
});
await test('the menu is editable in the Roles tab: spelling is forgiven, Dashboard is always there, unknown names are ignored, All works, blank = standard menu', () => {
  const col = 'Screens this role sees (comma separated, or All)';
  const row = (role) => sheetRow('Roles', r => r.Role === role);
  const was = row('Inventory')[col];
  host.update('Roles', row('Inventory').__row, { [col]: 'stock ,  GOODS RECEIPT; Nonsense' });
  assert.deepEqual(boot('inventory').user.screens, ['Dashboard', 'Goods Receipt', 'Stock']);
  host.update('Roles', row('Inventory').__row, { [col]: 'All' });
  assert.equal(boot('inventory').user.screens.length, 8);
  host.update('Roles', row('Inventory').__row, { [col]: '' });
  assert.deepEqual(boot('inventory').user.screens, ['Dashboard', 'Purchase Orders', 'Goods Receipt', 'Stock'], 'blank falls back to the standard menu for a standard role');
  host.update('Roles', row('Inventory').__row, { [col]: was });
});
await test('a custom role nobody configured sees only the bare minimum', () => {
  const h = M.createMemHost(); M.setup(h);
  const no = { 'Create & Send POs': 'No', 'Pay Advances': 'No', 'Receive Goods (Stock In)': 'No', 'Issue Stock (Stock Out)': 'No', 'Adjust Stock': 'No', 'Accept Invoices & Pay': 'No', 'Manage Vendors, Items & Prices': 'No', 'Manage Users': 'No' };
  h.append('Roles', { Role: 'Visitor', Level: 1, ...no });
  h.update('Users', h.read('Users')[0].__row, { Password: 'Pw-123456' });
  const ad = M.handle(h, { action: 'login', loginId: 'admin', password: 'Pw-123456' }).token;
  assert.ok(M.handle(h, { action: 'users.save', token: ad, user: { loginId: 'guest1', name: 'G', role: 'Visitor', level: 1, active: true, password: 'secret12' } }).ok);
  const tk = M.handle(h, { action: 'login', loginId: 'guest1', password: 'secret12' }).token;
  assert.deepEqual(M.handle(h, { action: 'bootstrap', token: tk }).user.screens, ['Dashboard', 'Purchase Orders']);
});
await test('vendor bank details are sent only to roles that pay or maintain vendors', () => {
  const bank = (u) => boot(u).data.vendors.find(v => v.id === 'V1');
  for (const u of ['navneet', 'inventory', 'factoryhead']) { const v = bank(u); assert.equal(v.accountNo, ''); assert.equal(v.bankName, ''); assert.equal(v.ifsc, ''); assert.equal(v.name, 'Sharma Mechanisms', u + ' still sees the rest'); }
  for (const u of ['accounts', 'admin']) { const v = bank(u); assert.ok(v.accountNo && v.bankName && v.ifsc, u + ' sees bank details'); }
  assert.ok(!JSON.stringify(boot('navneet')).includes('5010000000'), 'not anywhere in the Purchase payload');
});
await test('an older sheet whose Roles rows have an empty Screens cell gets the standard menus on setup(), custom values kept', () => {
  const h = M.createMemHost(); M.setup(h);
  const col = 'Screens this role sees (comma separated, or All)';
  const rows = h.read('Roles');
  h.update('Roles', rows.find(r => r.Role === 'Purchase').__row, { [col]: '' });
  h.update('Roles', rows.find(r => r.Role === 'Accounts').__row, { [col]: 'Dashboard, Accounts' });
  M.setup(h);
  const get = (n) => h.read('Roles').find(r => r.Role === n)[col];
  assert.equal(get('Purchase'), 'Dashboard, Purchase Orders, Stock, Accounts, Vendors, Items & Prices');
  assert.equal(get('Accounts'), 'Dashboard, Accounts', 'your own choice is never overwritten');
});

await test('menus from the previous version are upgraded by setup(); a menu you changed yourself is left alone', () => {
  const h = M.createMemHost();
  M.setup(h);
  const row = (role) => h.read('Roles').find(r => r['Role'] === role).__row;
  const col = 'Screens this role sees (comma separated, or All)';
  h.update('Roles', row('Factory Head'), { [col]: 'Dashboard, Purchase Orders, Stock' });          // the old starting menu
  h.update('Roles', row('Purchase'), { [col]: 'Dashboard, Purchase Orders, Vendors' });              // someone's own choice
  M.setup(h);
  const get = (role) => h.read('Roles').find(r => r['Role'] === role)[col];
  assert.equal(get('Factory Head'), 'Dashboard, Purchase Orders, Stock, Accounts');
  assert.equal(get('Purchase'), 'Dashboard, Purchase Orders, Vendors');
});

console.log('brand');
await test('brand: a vendor can sell one item in several brands; keys include the brand; blank brand keeps the old key', () => {
  const price = (vendorId, itemId, brand, p, id) => up('prices', { id: id ?? (brand ? `${vendorId}:${itemId}:${brand.toLowerCase()}` : `${vendorId}:${itemId}`), vendorId, itemId, brand, price: p });
  assert.ok(commit('admin', 'master.manage', [price('V2', 'I3', 'SoftRest', 1925)]).ok);
  assert.ok(commit('admin', 'master.manage', [price('V2', 'I3', 'ComfortPlus', 1850)]).ok);
  const rows = boot('admin').data.prices.filter(p => p.vendorId === 'V2' && p.itemId === 'I3');
  assert.deepEqual(rows.map(r => [r.id, r.brand, r.price]).sort(), [['V2:I3', '', 1850], ['V2:I3:comfortplus', 'ComfortPlus', 1850], ['V2:I3:softrest', 'SoftRest', 1925]]);
  assert.match(commit('admin', 'master.manage', [price('V2', 'I3', 'SoftRest', 1900, 'V2:I3')]).error, /Invalid price row/, 'key must match the brand');
  assert.equal(sheetRow('Prices', r => r['Key (auto)'] === 'V2:I3:softrest').Brand, 'SoftRest');
  const c = commit('admin', 'master.manage', [price('V2', 'I3', 'Weird:|Brand', 1, 'V2:I3:weird brand')]); assert.ok(c.ok, c.error);
  assert.equal(c.applied[0].row.brand, 'Weird Brand', 'separators removed from a typed brand');
  assert.ok(commit('admin', 'master.manage', [{ t: 'delete', table: 'prices', id: c.applied[0].row.id }]).ok);
});
await test('brand: PO line price must be that brand\'s price; the brand must be on the vendor\'s list', () => {
  const po = (lines) => [up('pos', { id: 'pb1', vendorId: 'V2', terms: '', advanceRequired: false, advanceAmount: 0, expectedDate: '2026-12-01', status: 'Draft', advanceStatus: 'Not Required', route: '', step: 0, date: TODAY }),
    ...lines.map(([brand, qty, price]) => up('poLines', { id: brand ? `pb1:I3:${brand.toLowerCase()}` : 'pb1:I3', poId: 'pb1', itemId: 'I3', brand, qty, price }))];
  assert.match(commit('navneet', 'po.save', po([['SoftRest', 10, 1850]])).error, /vendor price/, 'ComfortPlus price on a SoftRest line');
  assert.match(commit('navneet', 'po.save', po([['NoSuchBrand', 10, 1850]])).error, /vendor price/, 'brand not on the list');
  const r = commit('navneet', 'po.save', po([['SoftRest', 10, 1925], ['', 5, 1850]]), 'Draft created');
  assert.ok(r.ok, r.error);
  const lines = sheetRowsOf('POLines', 'pb1');
  assert.deepEqual(lines.map(l => [l.Brand, l.Quantity, l.Price]).sort(), [['', 5, 1850], ['SoftRest', 10, 1925]]);
});
await test('brand: receipts, pending quantity and stock are all per brand', () => {
  const b0 = boot('navneet').data.pos.find(p => p.id === 'pb1');
  const base = { id: 'pb1', vendorId: 'V2', terms: '', advanceRequired: false, advanceAmount: 0, expectedDate: '2026-12-01', advanceStatus: 'Not Required', date: TODAY };
  let r = commit('navneet', 'po.submit', [up('pos', { ...b0, status: 'Pending Factory Head', route: 'Factory Head', step: 0 })]); assert.ok(r.ok, r.error);
  r = commit('factoryhead', 'po.approve', [up('pos', { ...r.applied[0].row, status: 'Approved', step: 1, advanceStatus: 'Not Required' })]); assert.ok(r.ok, r.error);
  r = commit('navneet', 'po.send', [up('pos', { ...r.applied[0].row, status: 'Sent to Vendor', sentVia: 'Email', sentTo: 'x' })]); assert.ok(r.ok, r.error);
  const i3 = boot('admin').data.items.find(i => i.id === 'I3');
  assert.ok(commit('admin', 'master.manage', [up('items', { ...i3, tax: '0' })]).ok, 'the Admin sets the item tax');
  const rc = (n, brand, qty, price = 1925, inv = 'BR-' + n) => [
    up('receipts', { id: 'rb' + n, grnNo: '', type: 'Invoice', poId: 'pb1', vendorId: 'V2', invoiceNo: inv, invoiceDate: TODAY, receivedDate: TODAY, subtotal: qty * price, taxTotal: 0, grandTotal: qty * price, advanceAdjusted: 0, payable: qty * price, dueDate: TODAY, accepted: false, acceptedDate: '', invoiceFile: '' }),
    up('stock', { id: brand ? `rb${n}:I3:${brand.toLowerCase()}` : `rb${n}:I3`, date: TODAY, itemId: 'I3', brand, type: 'IN', qty, price, taxRate: 0, receiptId: 'rb' + n, toDept: '', note: '' })];
  assert.match(commit('inventory', 'receipt.create', rc(1, 'ComfortPlus', 5, 1850)).error, /not on the PO/, 'ComfortPlus is not on this PO');
  assert.match(commit('inventory', 'receipt.create', rc(1, 'SoftRest', 12)).error, /more than the pending/, '12 of 10 SoftRest');
  assert.ok(commit('inventory', 'receipt.create', rc(1, 'SoftRest', 6)).ok);
  assert.match(commit('inventory', 'receipt.create', rc(2, 'SoftRest', 5)).error, /more than the pending/, 'only 4 SoftRest left, even though 5 unbranded are still pending');
  assert.ok(commit('inventory', 'receipt.create', rc(2, 'SoftRest', 4)).ok);
  assert.ok(commit('inventory', 'receipt.create', rc(3, '', 5, 1850)).ok, 'the unbranded line is separate');
  const st = boot('inventory');
  const bal = (brand) => (st.stockBase['I3|' + brand.toLowerCase()] || 0) + st.data.stock.filter(s => s.itemId === 'I3' && s.brand.toLowerCase() === brand.toLowerCase()).reduce((a, s) => a + (s.type === 'OUT' ? -s.qty : s.qty), 0);
  assert.equal(bal('SoftRest'), 10); assert.equal(bal(''), 105, 'unbranded foam: 100 opening + 5 received');
  assert.equal(sheetRow('Stock', x => x.Key === 'rb1:I3:softrest').Brand, 'SoftRest');
  // issuing: limited by the stock of THAT brand
  const out = (brand, qty) => commit('inventory', 'stock.issue', stk({ itemId: 'I3', brand, qty }));
  assert.match(out('SoftRest', 11).error, /Only 10 pcs of Foam sheet 40D \(SoftRest\)/);
  assert.match(out('Duraflex', 1).error, /Only 0 pcs of Foam sheet 40D \(Duraflex\)/);
  assert.ok(out('SoftRest', 10).ok);
  assert.ok(out('', 100).ok);
});
await test('brand: a price row typed by hand with a Brand cell gets its key; editing the Brand cell re-keys it', () => {
  host.append('Prices', { 'Vendor Name': 'bharat foam', 'Item Name': 'wooden frame set', Brand: 'TeakCo', 'Agreed Price (Rs)': 3100 });
  let p = boot('admin').data.prices.find(x => x.vendorId === 'V4' && x.itemId === 'I5');
  assert.ok(p && p.id === 'V4:I5:teakco' && p.brand === 'TeakCo' && p.price === 3100);
  const row = sheetRow('Prices', r => r['Key (auto)'] === 'V4:I5:teakco');
  host.update('Prices', row.__row, { Brand: 'Oakline' });
  p = boot('admin').data.prices.find(x => x.vendorId === 'V4' && x.itemId === 'I5');
  assert.equal(p.id, 'V4:I5:oakline'); assert.equal(p.brand, 'Oakline');
});

console.log('five roles: CA and HO merged into Admin');
await test('a fresh sheet has exactly five roles; Admin is the second-level approver above Rs 10 Lac', () => {
  const h = M.createMemHost();
  M.setup(h);
  assert.deepEqual(h.read('Roles').map(r => r.Role), ['Admin', 'Factory Head', 'Purchase', 'Accounts', 'Inventory']);
  const admin = h.read('Roles').find(r => r.Role === 'Admin');
  assert.equal(admin['Approves POs above Rs (blank = not an approver)'], '1000000');
  assert.ok(!JSON.stringify(h.read('Roles')).match(/"CA"|"HO"/));
});
await test('an existing sheet that still has CA / HO is migrated once: users, roles, pending POs and routes become Admin; demo.ca / demo.ho are removed', () => {
  // build the previous release's sheet by hand (old tabs, old column title), then run the new setup() on it
  const h = M.createMemHost();
  const tab = (k) => { const d = M.TABLES[k]; h.ensureSheet(d.sheet, M.allCols(d).map(c => c.header), [], ''); };
  ['roles', 'users', 'pos'].forEach(tab);
  h.ensureSheet('POLines', ['PO Key', 'Item ID', 'Price Query to HO'], [], '');
  const rk = 'Approves POs above Rs (blank = not an approver)';
  const no = { 'Create & Send POs': 'No', 'Pay Advances': 'No', 'Receive Goods (Stock In)': 'No', 'Issue Stock (Stock Out)': 'No', 'Adjust Stock': 'No', 'Accept Invoices & Pay': 'No', 'Manage Vendors, Items & Prices': 'No', 'Manage Users': 'No' };
  const role = (name, level, above, extra = {}) => h.append('Roles', { Role: name, Level: level, [rk]: above, ...no, ...extra });
  role('Admin', 5, '', Object.fromEntries(Object.keys(no).map(k => [k, 'Yes']))); role('CA', 4, '2500000'); role('HO', 4, '', { 'Manage Vendors, Items & Prices': 'Yes' });
  role('Factory Head', 3, '0'); role('Purchase', 2, '', { 'Create & Send POs': 'Yes' });
  const user = (id, r, lvl) => h.append('Users', { 'Login ID': id, Password: 'x', 'Full Name': id, Role: r, Level: lvl, 'Active (Yes/No)': 'Yes' });
  user('admin', 'Admin', 5); user('mohit', 'CA', 4); user('hoteam', 'HO', 4); user('demo.ca', 'CA', 4); user('demo.ho', 'HO', 4); user('navneet', 'Purchase', 2);
  const po = (id, status, route) => h.append('PurchaseOrders', { 'PO Key': id, 'PO No': id, Status: status, 'Approval Route': route, Version: 1 });
  po('pA', 'Pending CA', 'Factory Head,CA'); po('pB', 'Pending Factory Head', 'Factory Head,CA'); po('pC', 'Sent to Vendor', 'Factory Head');
  h.append('POLines', { 'PO Key': 'pA', 'Item ID': 'I1', 'Price Query to HO': 'carton price?' });

  M.setup(h);

  assert.deepEqual(h.read('Roles').map(r => r.Role), ['Admin', 'Factory Head', 'Purchase']);
  assert.equal(h.read('Roles').find(r => r.Role === 'Admin')[rk], '2500000', 'Admin inherits the limit CA had');
  const u = Object.fromEntries(h.read('Users').map(r => [r['Login ID'], r.Role]));
  assert.equal(u.mohit, 'Admin'); assert.equal(u.hoteam, 'Admin'); assert.equal(u.navneet, 'Purchase');
  assert.ok(!('demo.ca' in u) && !('demo.ho' in u), 'demo CA/HO logins removed');
  const p = Object.fromEntries(h.read('PurchaseOrders').map(r => [r['PO Key'], [r.Status, r['Approval Route']]]));
  assert.deepEqual(p.pA, ['Pending Admin', 'Factory Head,Admin']); assert.deepEqual(p.pB, ['Pending Factory Head', 'Factory Head,Admin']); assert.deepEqual(p.pC, ['Sent to Vendor', 'Factory Head']);
  const line = h.read('POLines').find(r => r['PO Key'] === 'pA');
  assert.equal(line['Price Query to Admin'], 'carton price?'); assert.ok(!('Price Query to HO' in line), 'column renamed in place, data kept');
  const snapshot = () => JSON.stringify([h.read('Roles'), h.read('Users'), h.read('PurchaseOrders'), h.read('POLines')]);
  const again = snapshot();
  M.setup(h);
  assert.equal(snapshot(), again, 'running setup again changes nothing');
});

console.log('PO letterhead settings & archived PDF');
await test('the PO has no letterhead: no company-detail settings; old letterhead rows are removed by setup() unless you typed your own value', () => {
  const h = M.createMemHost();
  M.setup(h);
  const get = () => Object.fromEntries(h.read('Settings').map(r => [r.Setting, r.Value]));
  for (const k of ['PoSignatory', 'PoTerms', 'CompanyName']) assert.ok(k in get(), k);
  for (const k of ['CompanyLegalName', 'CompanyAddress', 'CompanyGSTIN', 'CompanyCIN', 'CompanyPhone', 'CompanyEmail', 'CompanyWebsite', 'DeliverTo']) assert.ok(!(k in get()), k + ' not in a fresh sheet');
  assert.ok(!JSON.stringify(get()).match(/Subhav|Dewas|lnsindia|23AAFC|U36999/), 'nobody else\'s company details');
  // a sheet created by the earlier releases, which had those rows (blank, or pre-filled with the wrong company's details)
  const add = (k, v) => h.append('Settings', { Setting: k, Value: v, Meaning: '' });
  add('CompanyLegalName', 'Little Nap Subhav India Pvt. Ltd.'); add('CompanyGSTIN', '23AAFCL2047L1ZK'); add('CompanyAddress', ''); add('CompanyEmail', 'accounts@my-own-company.example');
  M.setup(h);
  const after = get();
  for (const k of ['CompanyLegalName', 'CompanyGSTIN', 'CompanyAddress']) assert.ok(!(k in after), k + ' removed');
  assert.equal(after.CompanyEmail, 'accounts@my-own-company.example', 'a value you typed yourself is kept');
  assert.equal(after.CompanyName, 'Little Nap Recliners'); assert.ok(after.PoTerms.includes('|'));
  h.update('Users', h.read('Users')[0].__row, { Password: 'Pw-123456' });
  const tk = M.handle(h, { action: 'login', loginId: 'admin', password: 'Pw-123456' }).token;
  const cfg = M.handle(h, { action: 'bootstrap', token: tk }).config.settings;
  assert.equal(cfg.CompanyName, 'Little Nap Recliners'); assert.ok(cfg.PoTerms.includes('|'));
});
await test('the PDF that was sent is stored on the PO (po.send may set it, nothing else about the PO changes)', () => {
  const b = boot('navneet');
  const po = b.data.pos.find(p => p.id === 'pv4');
  // pv4 (from the earlier test) is a draft; push it through approval + send using the real rules
  const ap = (u, name, row) => commit(u, name, [up('pos', row)], '');
  let r = ap('navneet', 'po.submit', { ...po, status: 'Pending Factory Head', route: 'Factory Head', step: 0 }); assert.ok(r.ok, r.error);
  r = ap('factoryhead', 'po.approve', { ...r.applied[0].row, status: 'Approved', step: 1, advanceStatus: 'Not Required' }); assert.ok(r.ok, r.error);
  const row = r.applied[0].row;
  assert.match(ap('navneet', 'po.send', { ...row, status: 'Sent to Vendor', sentVia: 'Email', sentTo: 'x', terms: 'changed!' }).error, /Only sending details/);
  r = ap('navneet', 'po.send', { ...row, status: 'Sent to Vendor', sentVia: 'Email', sentTo: 'x', poFile: 'file-abc' });
  assert.ok(r.ok, r.error);
  assert.equal(boot('navneet').data.pos.find(p => p.id === 'pv4').poFile, 'file-abc');
  assert.equal(sheetRow('PurchaseOrders', x => x['PO Key'] === 'pv4')['PO PDF sent (Drive ID)'], 'file-abc');
});

console.log('direct receiving');
await test('Inventory can receive an APPROVED PO directly: it becomes sent, and nothing else on the PO may change', () => {
  const po2 = boot('admin').data.pos.find(p => p.id === 'po2');
  const ap = commit('factoryhead', 'po.approve', [up('pos', { ...po2, status: 'Approved', step: 1, advanceStatus: po2.advanceRequired ? 'Requested' : 'Not Required' })], '');
  assert.ok(ap.ok, ap.error);
  const approved = ap.applied[0].row;
  const lines = (qty, total) => [
    up('receipts', { id: 'rd1', grnNo: '', type: 'Invoice', poId: 'po2', vendorId: 'V2', invoiceNo: 'DC-77', invoiceDate: TODAY, receivedDate: TODAY, subtotal: qty * 1850, taxTotal: 0, grandTotal: total, advanceAdjusted: 0, payable: total, dueDate: TODAY, accepted: false, acceptedDate: '', invoiceFile: '' }),
    up('stock', { id: 'rd1:I3', date: TODAY, itemId: 'I3', type: 'IN', qty, price: 1850, taxRate: 0, receiptId: 'rd1', toDept: '', note: '' }),
  ];
  const sent = { ...approved, status: 'Sent to Vendor', sentVia: 'Received directly', sentTo: 'Factory' };
  // without marking the PO as received-directly: refused
  assert.match(commit('inventory', 'receipt.create', lines(100, 185000)).error, /not open for receipt/);
  // trying to slip other PO changes in with it: refused
  assert.match(commit('inventory', 'receipt.create', [...lines(100, 185000), up('pos', { ...sent, terms: 'changed' })]).error, /sending details/);
  assert.match(commit('inventory', 'receipt.create', [...lines(100, 185000), up('pos', { ...sent, expectedDate: '2030-01-01' })]).error, /sending details/);
  // other roles still cannot
  assert.equal(commit('navneet', 'receipt.create', [...lines(100, 185000), up('pos', sent)]).code, 'FORBIDDEN');
  const r = commit('inventory', 'receipt.create', [...lines(100, 185000), up('pos', sent)], 'Goods received, invoice DC-77');
  assert.ok(r.ok, r.error);
  const after = boot('inventory').data.pos.find(p => p.id === 'po2');
  assert.equal(after.status, 'Sent to Vendor'); assert.equal(after.sentVia, 'Received directly');
  // a second, partial receipt now goes the normal way
  const again = lines(50, 92500); again[0].row.id = 'rd2'; again[0].row.invoiceNo = 'DC-78'; again[1].row.id = 'rd2:I3'; again[1].row.receiptId = 'rd2';
  assert.ok(commit('inventory', 'receipt.create', again).ok);
  // a PO that is still only Pending cannot be received
  const pend = boot('admin').data.pos.find(p => p.status.startsWith('Pending'));
  if (pend) assert.match(commit('inventory', 'receipt.create', [up('pos', { ...pend, status: 'Sent to Vendor', sentVia: 'Received directly' })]).error || 'x', /not open|Only an approved|FORBIDDEN|PO/);
});

console.log('prices are never typed by Inventory');
await test('stock prices are automatic: Inventory cannot send a price or a tax %; the Admin can still set a cost in the Sheet flow', () => {
  const adj = (price) => [up('stock', { id: 'adj-' + Math.random().toString(36).slice(2), date: TODAY, itemId: 'I5', brand: '', type: 'ADJUST', qty: 3, note: 'count', toDept: '', receiptId: '', price, taxRate: 0 })];
  assert.equal(commit('inventory', 'stock.adjust', adj(500)).code, 'FORBIDDEN', 'Inventory cannot adjust stock values at all');
  assert.ok(commit('admin', 'stock.adjust', adj(0)).ok, 'a quantity-only adjustment is fine');
  // tax % must be the item's own: I1 has no tax set -> standard 18
  const wrongTax = rcpt(); wrongTax[0].row.id = 'rt1'; wrongTax[0].row.invoiceNo = 'TAX-1'; wrongTax[1].row.id = 'rt1:I1'; wrongTax[1].row.receiptId = 'rt1'; wrongTax[1].row.taxRate = 5;
  assert.match(commit('inventory', 'receipt.create', wrongTax).error, /Tax % comes from the Items tab/);
});

console.log('scanner');
await test('several scanned items are issued in one save; one line over stock refuses the whole save; no price can come with it', () => {
  const mv = (id, itemId, qty, extra = {}) => up('stock', { id, date: TODAY, itemId, brand: '', type: 'OUT', qty, toDept: 'Production', note: 'Scanned', receiptId: '', price: 0, taxRate: 0, ...extra });
  const rows = () => host.read('Stock').length;
  const n = rows();
  assert.equal(commit('inventory', 'stock.issue', [mv('sc1', 'I5', 1), mv('sc2', 'I3', 999999)]).ok, false);
  assert.equal(rows(), n, 'nothing saved when one line is refused');
  assert.match(commit('inventory', 'stock.issue', [mv('sc3', 'I5', 1, { price: 5 })]).error, /picked automatically/);
  const r = commit('inventory', 'stock.issue', [mv('sc4', 'I5', 1), mv('sc5', 'I3', 2)]);
  assert.ok(r.ok, r.error); assert.equal(rows(), n + 2);
});
await test('barcodes are saved on the item by the Admin only', () => {
  const it = boot('admin').data.items.find(i => i.id === 'I2');
  assert.equal(commit('inventory', 'master.manage', [up('items', { ...it, barcode: '1' })]).code, 'FORBIDDEN');
  assert.ok(commit('admin', 'master.manage', [up('items', { ...it, barcode: '08901234567890, 8902=Kurlon' })]).ok);
  assert.equal(boot('inventory').data.items.find(i => i.id === 'I2').barcode, '08901234567890, 8902=Kurlon');
});

console.log('logins');
await test('a role decides access, not the Level typed next to the person', () => {
  host.append('Users', { 'Login ID': 'typed', Password: 'typed123', 'Full Name': 'Typed In Sheet', Role: 'Purchase', Level: 5 }); // Active left blank = Yes
  const r = login('typed', 'typed123');
  assert.ok(r.ok, r.error); assert.ok(!r.user.permissions.includes('users.manage')); assert.ok(!r.user.screens.includes('Users & Access'));
  assert.ok(boot('admin').user.permissions.includes('users.manage'));
});
await test('a space added by a phone keyboard does not matter; login brings the first screen along', () => {
  const r = call({ action: 'login', loginId: ' FactoryHead ', password: 'factoryhead123 ', boot: true });
  assert.ok(r.ok, r.error); assert.ok(r.boot.data.items.length > 0 && r.boot.server > 0); assert.ok(!JSON.stringify(r).includes('sha256:'));
});
await test('unknown role / switched off login say so; wrong password never does', () => {
  const r = sheetRow('Users', x => x['Login ID'] === 'typed');
  host.update('Users', r.__row, { Role: 'Purchse' });
  assert.match(login('typed', 'typed123').error, /Purchse.*does not exist/);
  host.update('Users', r.__row, { Role: 'Purchase', 'Active (Yes/No)': 'No' });
  assert.match(login('typed', 'typed123').error, /switched off/); assert.match(login('typed', 'x').error, /Wrong Login/); assert.match(login('nobody', 'x').error, /Wrong Login/);
  host.update('Users', r.__row, { 'Active (Yes/No)': 'Yes' });
});
await test('a new password from the Admin unlocks a locked login', () => {
  for (let i = 0; i < 6; i++) login('typed', 'bad');
  assert.match(login('typed', 'typed123').error, /Too many/);
  assert.ok(call({ action: 'users.save', token: T.admin, user: { loginId: 'typed', name: 'T', role: 'Purchase', level: 2, active: true, password: 'fresh-pass' } }).ok);
  assert.ok(login('typed', 'fresh-pass').ok);
});

console.log('easy editing in the Google Sheet');
await test('a copied item row (same hidden ID) becomes a new item; the original keeps its history', () => {
  const src = sheetRow('Items', x => x['Item ID'] === 'I3');
  const { __row, ...copy } = src;
  host.append('Items', { ...copy, 'Item Name': 'Foam sheet 50D' });
  const items = boot('admin').data.items;
  assert.equal(items.find(i => i.id === 'I3').name, src['Item Name']);
  const n = items.find(i => i.name === 'Foam sheet 50D'); assert.ok(n && n.id !== 'I3');
  assert.equal(new Set(items.map(i => i.id)).size, items.length);
});
await test('changing the vendor or item NAME on a Prices row is taken over', () => {
  const p = sheetRow('Prices', x => x['Vendor Name'] === 'Bharat Foam' && x['Item ID'] === 'I4');
  host.update('Prices', p.__row, { 'Item Name': 'Foam sheet 50D', 'Agreed Price (Rs)': 'Rs 2,150' });
  const b = boot('admin'), id = b.data.items.find(i => i.name === 'Foam sheet 50D').id;
  assert.equal(b.data.prices.find(x => x.vendorId === 'V4' && x.itemId === id).price, 2150);
  assert.ok(!b.data.prices.some(x => x.vendorId === 'V4' && x.itemId === 'I4'));
});
await test('renaming an item in the Items tab updates its price rows', () => {
  const i = sheetRow('Items', x => x['Item Name'] === 'Foam sheet 50D');
  host.update('Items', i.__row, { 'Item Name': 'Foam sheet 50 density' }); boot('admin');
  assert.ok(sheetRow('Prices', x => x['Item Name'] === 'Foam sheet 50 density'));
});
await test('a stock correction typed by hand counts; a copied stock row is a new entry', () => {
  const have = () => { const b = boot('admin', true); return (b.stockBase['I2|'] || 0) + b.data.stock.filter(r => r.itemId === 'I2' && !r.brand).reduce((a, r) => a + (r.type === 'OUT' ? -r.qty : r.qty), 0); };
  const before = have(), name = sheetRow('Items', x => x['Item ID'] === 'I2')['Item Name'];
  host.append('Stock', { Item: name.toUpperCase(), Quantity: 7, Note: 'found' });
  assert.equal(have(), before + 7);
  const { __row, ...row } = sheetRow('Stock', x => x.Note === 'found');
  host.append('Stock', { ...row, Quantity: -2, Note: 'damaged' });
  assert.equal(have(), before + 5);
});
await test('mistakes are listed for the Admin in plain words, nobody else sees them', () => {
  host.append('Prices', { 'Vendor Name': 'No Such Vendor', 'Item Name': 'Zip', 'Agreed Price (Rs)': 5 });
  host.append('Stock', { Item: 'No Such Item', Quantity: 5 });
  host.append('Items', { 'Item Name': 'zip', 'Min Stock (low-stock alert)': 'ten' });
  const l = boot('admin').issues.join('\n');
  assert.match(l, /Prices row \d+: vendor “No Such Vendor”/); assert.match(l, /Stock row \d+: item “No Such Item”/); assert.match(l, /“zip” is also in row/); assert.match(l, /must be a number/);
  assert.equal(sheetRow('Items', x => x['Item Name'] === 'zip')['Min Stock (low-stock alert)'], 'ten', 'what was typed is not wiped');
  assert.equal(boot('inventory').issues, undefined);
  assert.deepEqual(M.checkSheet(host).length > 0, true);
});
await test('quarter sheets and odd metres: stock ends at exactly zero, a wrong Pack Size is reported', () => {
  const r = commit('admin', 'master.manage', [up('items', { id: 'SH', name: 'Test foam sheet', unit: 'sheet', category: '', pack: '1 sheet = 48 x 72 inch', active: true })]); assert.ok(r.ok, r.error);
  assert.ok(commit('admin', 'stock.adjust', [up('stock', { id: 'sh0', date: TODAY, itemId: 'SH', type: 'ADJUST', qty: 1, note: 'Opening stock', price: 550 })]).ok);
  const out = (id, qty) => commit('inventory', 'stock.issue', [up('stock', { id, date: TODAY, itemId: 'SH', type: 'OUT', qty, toDept: 'Cutting', note: '1 pcs 24x24 inch' })]);
  for (const [i, q] of [0.333333, 0.333333, 0.333334].entries()) { const x = out('sh' + (i + 1), q); assert.ok(x.ok, x.error); }
  assert.match(out('sh9', 0.01).error, /Only 0 sheet/);
  const it = sheetRow('Items', x => x['Item ID'] === 'SH'); host.update('Items', it.__row, { 'Pack Size': '1 sheet = big' });
  assert.match(boot('admin').issues.join('\n'), /Pack Size “1 sheet = big” is not understood/);
});
await test('300 rows in one save (count / import)', () => {
  const n = host.read('Items').length;
  const r = commit('admin', 'master.manage', Array.from({ length: 300 }, (_, i) => up('items', { id: 'bulk' + i, name: 'Bulk ' + i, unit: 'pcs', category: 'c', group: 'Domestic', dailyUse: 2, leadDays: 5, safety: 1.5, active: true })));
  assert.ok(r.ok, r.error); assert.equal(host.read('Items').length, n + 300);
  assert.equal(sheetRow('Items', x => x['Item Name'] === 'Bulk 7')['Daily Use'], 2);
  assert.ok(commit('admin', 'stock.adjust', Array.from({ length: 300 }, (_, i) => up('stock', { id: 'bs' + i, date: TODAY, itemId: 'bulk' + i, type: 'ADJUST', qty: 3, note: 'Opening stock', price: 10 }))).ok);
});

console.log('found by the review');
// a system of its own: 1 vendor, 2 items, one PO on its way
const mini = () => {
  const h = M.createMemHost(); M.setup(h, M.fixtureUsers());
  h.append('Vendors', { 'Vendor ID': 'V1', 'Vendor Name': 'Mech', 'Payment Terms (days)': 30, 'Active (Yes/No)': 'Yes' });
  for (const i of ['I1', 'I2']) { h.append('Items', { 'Item ID': i, 'Item Name': 'Item ' + i, Unit: 'pcs', 'Tax % (blank = standard rate)': '0', 'Active (Yes/No)': 'Yes' }); h.append('Prices', { 'Vendor ID': 'V1', 'Item ID': i, 'Agreed Price (Rs)': 100 }); }
  const tk = {}; for (const u of ['admin', 'navneet', 'factoryhead', 'accounts', 'inventory']) tk[u] = M.handle(h, { action: 'login', loginId: u, password: u + '123' }).token;
  const c = (u, name, ops, x = {}) => M.handle(h, { action: 'commit', token: tk[u], name, ops, note: '', ...x });
  const b = (u = 'admin', all = false) => M.handle(h, { action: 'bootstrap', token: tk[u], all });
  const row = (t, id) => b('admin', true).data[t].find(x => x.id === id);
  const po = (id, qty, x = {}) => {
    const r = c('navneet', 'po.save', [up('pos', { id, vendorId: 'V1', terms: '', advanceRequired: false, advanceAmount: 0, expectedDate: TODAY, status: 'Pending Factory Head', advanceStatus: 'Not Required', route: 'Factory Head', step: 0, date: TODAY, ...x }), up('poLines', { id: id + ':I1', poId: id, itemId: 'I1', qty, price: 100 })]);
    assert.ok(r.ok, r.error);
    const a = c('factoryhead', 'po.approve', [up('pos', { id, _v: row('pos', id)._v, status: 'Approved', step: 1, advanceStatus: x.advanceRequired ? 'Requested' : 'Not Required' })]); assert.ok(a.ok, a.error);
  };
  const recv = (id, poId, qty, x = {}, who = 'inventory') => c(who, 'receipt.create', [up('receipts', { id, type: 'Invoice', poId, vendorId: 'V1', invoiceNo: 'B-' + id, invoiceDate: TODAY, receivedDate: TODAY, subtotal: qty * 100, taxTotal: 0, grandTotal: qty * 100, advanceAdjusted: 0, payable: qty * 100, dueDate: TODAY, accepted: false, ...x }),
    up('stock', { id: id + ':I1', date: TODAY, itemId: 'I1', type: 'IN', qty, price: 100, taxRate: 0, receiptId: id }),
    ...(row('pos', poId).status === 'Approved' ? [up('pos', { id: poId, _v: row('pos', poId)._v, status: 'Sent to Vendor', sentVia: 'Received directly', sentTo: 'Factory', ...(row('pos', poId).advanceStatus === 'Requested' ? { advanceStatus: 'Not Required' } : {}) })] : [])]);
  const have = (i = 'I1') => b('admin', true).data.stock.filter(s => s.itemId === i).reduce((a, s) => a + (s.type === 'OUT' ? -s.qty : s.qty), 0);
  return { h, tk, c, b, row, po, recv, have };
};
await test('a little extra may be received, much more only by the Admin; the PO itself is never changed', () => {
  const m = mini(); m.po('p1', 100);
  assert.match(m.recv('r1', 'p1', 106).error, /more than the pending/);
  assert.ok(m.recv('r1', 'p1', 105).ok); assert.equal(m.row('poLines', 'p1:I1').qty, 100);
  assert.match(m.recv('r2', 'p1', 1).error, /more than the pending/); assert.ok(m.recv('r3', 'p1', 50, {}, 'admin').ok); assert.equal(m.have(), 155);
});
await test('goods sent back: stock and the bill go down together, never below what is issued or paid', () => {
  const m = mini(); m.po('p1', 100); assert.ok(m.recv('r1', 'p1', 100).ok);
  const fix = (qty, x = {}, who = 'inventory') => { const n = qty * 100; return m.c(who, 'receipt.correct', [up('receipts', { id: 'r1', _v: m.row('receipts', 'r1')._v, subtotal: n, taxTotal: 0, grandTotal: n, advanceAdjusted: 0, payable: n, note: 'Damaged', ...x }), up('stock', { id: 'r1:I1', _v: m.row('stock', 'r1:I1')._v, qty })]); };
  assert.equal(fix(90, {}, 'navneet').code, 'FORBIDDEN'); assert.match(fix(110).error, /only be made smaller/); assert.match(fix(90, { note: '' }).error, /reason/); assert.match(fix(90, { payable: 5 }).error, /Totals/);
  assert.ok(fix(90).ok, fix(90).error); assert.equal(m.have(), 90); assert.equal(m.row('receipts', 'r1').payable, 9000);
  assert.ok(m.c('inventory', 'stock.issue', [up('stock', { id: 'o1', date: TODAY, itemId: 'I1', type: 'OUT', qty: 60, toDept: 'Cutting' })]).ok);
  assert.match(fix(10, { note: 'again' }).error, /Only 30 pcs/);
  assert.ok(m.c('accounts', 'invoice.accept', [up('receipts', { id: 'r1', _v: m.row('receipts', 'r1')._v, accepted: true, acceptedDate: TODAY })]).ok);
  assert.match(fix(80, { note: 'more' }).error, /already accepted/);
  assert.ok(m.c('accounts', 'payment.make', [up('payments', { id: 'y1', kind: 'invoice', poId: 'p1', receiptId: 'r1', amount: 8500, date: TODAY })]).ok);
  assert.match(fix(80, { note: 'more' }, 'admin').error, /already paid/);
  // a receipt booked by mistake disappears completely and its invoice number can be used again
  assert.ok(m.recv('r2', 'p1', 5).ok);
  const z = m.c('inventory', 'receipt.correct', [up('receipts', { id: 'r2', _v: m.row('receipts', 'r2')._v, type: 'Cancelled', accepted: true, subtotal: 0, taxTotal: 0, grandTotal: 0, payable: 0, note: 'Wrong PO' }), up('stock', { id: 'r2:I1', _v: m.row('stock', 'r2:I1')._v, qty: 0 })]); assert.ok(z.ok, z.error);
  assert.equal(m.have(), 30); assert.ok(m.recv('r3', 'p1', 5, { invoiceNo: 'B-r2' }).ok);
});
await test('a PO whose rest will not come is closed; nothing more can be received', () => {
  const m = mini(); m.po('p1', 100); assert.ok(m.recv('r1', 'p1', 40).ok);
  const cl = (who, x = {}) => m.c(who, 'po.close', [up('pos', { id: 'p1', _v: m.row('pos', 'p1')._v, status: 'Closed', ...x })]);
  assert.equal(cl('inventory').code, 'FORBIDDEN'); assert.match(cl('navneet', { terms: 'x' }).error, /Only closing/); assert.ok(cl('navneet').ok); assert.match(m.recv('r2', 'p1', 5).error, /not open/);
});
await test('advance: never above the approved amount, never after the goods and the full bill', () => {
  const m = mini(), adv = (id, n, who = 'accounts') => m.c(who, 'advance.pay', [up('pos', { id, _v: m.row('pos', id)._v, advanceStatus: 'Advance Paid' }), up('payments', { id: 'a' + id + n, kind: 'advance', poId: id, amount: n, date: TODAY })]);
  m.po('p1', 100, { advanceRequired: true, advanceAmount: 3000 }); assert.match(adv('p1', 30000).error, /approved advance is Rs 3000/); assert.ok(adv('p1', 3000).ok);
  m.po('p2', 100, { advanceRequired: true, advanceAmount: 3000 }); assert.ok(m.recv('r2', 'p2', 100).ok, 'goods may come first'); assert.equal(m.row('pos', 'p2').advanceStatus, 'Not Required');
  assert.equal(adv('p2', 3000).ok, false);
  const big = m.c('navneet', 'po.save', [up('pos', { id: 'p3', vendorId: 'V1', advanceRequired: true, advanceAmount: 99999, expectedDate: TODAY, status: 'Pending Factory Head', advanceStatus: 'Not Required', route: 'Factory Head', step: 0, date: TODAY }), up('poLines', { id: 'p3:I1', poId: 'p3', itemId: 'I1', qty: 1, price: 100 })]); assert.match(big.error, /more than the PO is worth/);
});
await test('freight on the bill is added when Accounts accepts it, and must add up', () => {
  const m = mini(); m.po('p1', 10); m.recv('r1', 'p1', 10);
  const acc = x => m.c('accounts', 'invoice.accept', [up('receipts', { id: 'r1', _v: m.row('receipts', 'r1')._v, accepted: true, acceptedDate: TODAY, ...x })]);
  assert.match(acc({ grandTotal: 5000, payable: 5000 }).error, /add up/); const r = acc({ other: 250, grandTotal: 1250, payable: 1250 }); assert.ok(r.ok, r.error);
  // advance still held covers the freight too
  const n = mini(); n.po('p1', 10, { advanceRequired: true, advanceAmount: 1100 });
  assert.ok(n.c('accounts', 'advance.pay', [up('pos', { id: 'p1', _v: n.row('pos', 'p1')._v, advanceStatus: 'Advance Paid' }), up('payments', { id: 'a1', kind: 'advance', poId: 'p1', amount: 1100, date: TODAY })]).ok);
  assert.ok(n.recv('r1', 'p1', 10, { advanceAdjusted: 1000, payable: 0 }).ok);
  const ac = x => n.c('accounts', 'invoice.accept', [up('receipts', { id: 'r1', _v: n.row('receipts', 'r1')._v, accepted: true, acceptedDate: TODAY, other: 250, grandTotal: 1250, ...x })]);
  assert.match(ac({ payable: 250 }).error, /add up/); const z = ac({ advanceAdjusted: 1100, payable: 150 }); assert.ok(z.ok, z.error);
});
await test('lines of a sent PO cannot be changed; a rejected PO takes the new vendor price', () => {
  const m = mini(); m.po('p1', 10);
  assert.match(m.c('navneet', 'po.save', [up('poLines', { id: 'p1:I1', _v: m.row('poLines', 'p1:I1')._v, qty: 900 })]).error, /no longer be edited/);
  assert.match(m.c('navneet', 'po.save', [{ t: 'delete', table: 'poLines', id: 'p1:I1' }]).error, /no longer be edited/);
  const po = m.h.read('PurchaseOrders')[0]; m.h.update('PurchaseOrders', po.__row, { Status: 'Rejected' }); const p = m.h.read('Prices')[0]; m.h.update('Prices', p.__row, { 'Agreed Price (Rs)': 90 });
  const s = m.c('navneet', 'po.save', [up('poLines', { id: 'p1:I1', _v: m.row('poLines', 'p1:I1')._v, price: 90 })]); assert.ok(s.ok, s.error); assert.equal(m.row('poLines', 'p1:I1').price, 90);
});
await test('returned material: not more than went out, at the cost it went out with', () => {
  const m = mini(); m.po('p1', 10); m.recv('r1', 'p1', 10);
  m.c('inventory', 'stock.issue', [up('stock', { id: 'o1', date: TODAY, itemId: 'I1', type: 'OUT', qty: 4, toDept: 'Cutting' })]);
  const back = (id, qty, x = {}) => m.c('inventory', 'stock.return', [up('stock', { id, date: TODAY, itemId: 'I1', type: 'ADJUST', qty, toDept: 'Cutting', note: 'Returned', ...x })]);
  assert.match(back('b1', 5).error, /Only 4 pcs/); assert.match(back('b1', 1, { price: 9 }).error, /automatically/); assert.ok(back('b1', 3).ok); assert.match(back('b2', 2).error, /Only 1 pcs/); assert.equal(m.have(), 9);
});
await test('years that are not loaded keep their value (oldest price first)', () => {
  const m = mini();
  m.h.append('Stock', { Key: 'old1', Date: '2020-01-01', 'Item ID': 'I1', 'Type (IN / OUT / ADJUST)': 'ADJUST', Quantity: 10, Price: 50, Note: 'Opening stock' });
  m.h.append('Stock', { Key: 'old2', Date: '2020-01-05', 'Item ID': 'I1', 'Type (IN / OUT / ADJUST)': 'ADJUST', Quantity: 10, Price: 70, Note: 'Opening stock' });
  m.h.append('Stock', { Key: 'old3', Date: '2020-02-01', 'Item ID': 'I1', 'Type (IN / OUT / ADJUST)': 'OUT', Quantity: 12, 'Issued To (Dept / Purpose)': 'Cutting' });
  const b = m.b(); assert.equal(b.stockBase['I1|'], 8); assert.deepEqual(b.fifoBase['I1|'].b, [['2020-01-05', 8, 70]]); assert.equal(b.fifoBase['I1|'].moved, '2020-02-01');
});
await test('the same request twice is booked once; a deleted ID never comes back; a cell edited by hand stays', () => {
  const m = mini(), ops = [up('stock', { id: 'x1', date: TODAY, itemId: 'I1', type: 'ADJUST', qty: 5, note: 'Opening stock' })];
  assert.ok(m.c('admin', 'stock.adjust', ops, { rid: 'q1' }).ok); const r = m.c('admin', 'stock.adjust', ops, { rid: 'q1' }); assert.ok(r.again && r.applied.length === 1); assert.equal(m.have(), 5);
  m.po('p1', 5); const it = m.h.read('Items').find(x => x['Item ID'] === 'I2'); m.h.append('Stock', { Key: 'z', Date: TODAY, 'Item ID': 'I2', 'Type (IN / OUT / ADJUST)': 'ADJUST', Quantity: 9, Note: 'x' }); m.h.remove('Items', it.__row); m.h.append('Items', { 'Item Name': 'New thing', Unit: 'pcs' });
  assert.equal(m.b().data.items.find(i => i.name === 'New thing').id, 'I3', 'not I2, which still has stock');
  const v = m.b().data.vendors[0], w = m.h.read('Vendors')[0]; m.h.update('Vendors', w.__row, { City: 'Delhi' }); assert.ok(m.c('admin', 'master.manage', [up('vendors', { id: 'V1', _v: v._v, contact: 'Ravi' })]).ok);
  assert.equal(m.h.read('Vendors')[0].City, 'Delhi');
});
await test('another item picked in a stock row by hand is taken over; words in money cells are reported and stop a payment', () => {
  const m = mini(); m.c('admin', 'stock.adjust', [up('stock', { id: 'x1', date: TODAY, itemId: 'I1', type: 'ADJUST', qty: 5, note: 'Opening stock' })]);
  const r = m.h.read('Stock')[0]; m.h.update('Stock', r.__row, { Item: 'Item I2' }); m.b(); assert.equal(m.have('I2'), 5); assert.equal(m.have('I1'), 0);
  m.po('p1', 10); m.recv('r1', 'p1', 10); m.c('accounts', 'invoice.accept', [up('receipts', { id: 'r1', _v: 1, accepted: true, acceptedDate: TODAY })]);
  const pay = id => m.c('accounts', 'payment.make', [up('payments', { id, kind: 'invoice', poId: 'p1', receiptId: 'r1', amount: 400, date: TODAY })]);
  assert.ok(pay('y1').ok, pay('y1').error); const y = m.h.read('Payments')[0]; m.h.update('Payments', y.__row, { [Object.keys(y).find(k => /^Amount/.test(k))]: '400 paid' });
  assert.match(m.b().issues.join(), /Payments row/); assert.match(pay('y2').error, /must be a number/);
});
await test('a unit with stock is fixed; a new password signs the other devices out', () => {
  const m = mini(); m.c('admin', 'stock.adjust', [up('stock', { id: 'x1', date: TODAY, itemId: 'I1', type: 'ADJUST', qty: 5, note: 'Opening stock' })]);
  assert.match(m.c('admin', 'master.manage', [up('items', { id: 'I1', _v: m.row('items', 'I1')._v, unit: 'kg' })]).error, /unit cannot change/); assert.ok(m.c('admin', 'master.manage', [up('items', { id: 'I2', _v: m.row('items', 'I2')._v, unit: 'kg' })]).ok);
  const phone = M.handle(m.h, { action: 'login', loginId: 'inventory', password: 'inventory123' }).token, here = m.tk.inventory;
  assert.ok(M.handle(m.h, { action: 'changePassword', token: here, oldPassword: 'inventory123', newPassword: 'other-123' }).ok);
  assert.equal(M.handle(m.h, { action: 'stamp', token: here }).ok, true); assert.equal(M.handle(m.h, { action: 'bootstrap', token: phone }).code, 'AUTH'); assert.equal(M.handle(m.h, { action: 'bootstrap', token: here }).ok, true);
});

console.log(`\n${passed} passed`);
