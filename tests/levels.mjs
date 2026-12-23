// Stock levels, what to order, count and import of an item list. Run: node tests/levels.mjs
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const dir = mkdtempSync(join(tmpdir(), 'erp-lvl-')), src = process.cwd() + '/src/';
writeFileSync(join(dir, 'e.ts'), ['levels', 'domain', 'importItems', 'utils', 'shared/pack'].map(m => `export * from '${src}${m}';`).join('\n'));
await build({ entryPoints: [join(dir, 'e.ts')], bundle: true, format: 'esm', outfile: join(dir, 'b.mjs'), platform: 'node', logLevel: 'error', define: { 'import.meta.env': '{}' } });
const M = await import(join(dir, 'b.mjs'));
const T = M.today(), ago = n => M.addDays(T, -n);
const item = (id, o = {}) => ({ id, name: 'Item ' + id, unit: 'pcs', category: '', minStock: 0, active: true, ...o });
const adj = (id, itemId, qty, date = T) => ({ id, date, itemId, brand: '', type: 'ADJUST', qty, toDept: '', note: 'Opening stock', price: 10 });
const out = (id, itemId, qty, date = T) => ({ id, date, itemId, brand: '', type: 'OUT', qty, toDept: 'Production', note: '' });
const lvl = { dailyUse: 2, leadDays: 10, safety: 1.5 }; // maximum 30
const s = {
  stockBase: {}, receipts: [], payments: [], vendors: [],
  items: [item('A', lvl), item('B', lvl), item('C', lvl), item('D', lvl), item('E', lvl), item('F', { minStock: 5 }), item('G', { leadDays: 10 }), item('H')],
  stock: [adj('1', 'A', 9), adj('2', 'B', 15), adj('3', 'C', 30), adj('4', 'D', 31), adj('6', 'F', 5), adj('7', 'G', 100, ago(29)), out('8', 'G', 60, ago(29)), adj('9', 'H', 1, ago(100))],
  pos: [{ id: 'P', poNo: 'PO-1', vendorId: 'V', status: 'Sent to Vendor', expectedDate: T, lines: [{ itemId: 'A', brand: '', qty: 6, price: 1 }] }, { id: 'Q', vendorId: 'V', status: 'Draft', expectedDate: T, lines: [{ itemId: 'A', brand: '', qty: 5, price: 1 }] }],
};
const it = id => s.items.find(i => i.id === id), band = id => M.levelOf(s, it(id)).band;
assert.deepEqual(['A', 'B', 'C', 'D', 'E', 'F', 'H'].map(band), ['low', 'mid', 'ok', 'excess', 'out', 'low', 'none']);
assert.equal(M.levelOf(s, it('A')).max, 30); assert.equal(M.levelOf(s, it('A')).days, 4);
assert.equal(M.levelOf(s, it('G')).use, 2, '60 issued over 30 days = 2 a day'); assert.equal(M.levelOf(s, it('G')).useFrom, 'issues');
assert.equal(M.orderNow(s, it('A')), 10, '30 - 9 on hand - 6 ordered - 5 on a draft'); assert.equal(M.orderNow(s, it('E')), 30); assert.equal(M.orderNow(s, it('F')), 5); assert.equal(M.orderNow(s, it('C')), 0);
assert.equal(M.idleDays(s, 'G'), 29); assert.equal(M.idleDays(s, 'H'), 100); assert.equal(M.idleDays(s, 'E'), null);
// adding a movement to the same object is noticed (the store changes a draft step by step)
s.stock.push(out('10', 'C', 25)); assert.equal(M.stockOnHand(s, 'C'), 5); s.stock.pop(); assert.equal(M.stockOnHand(s, 'C'), 30);

// the same example the user gave: 10@100, 20@120, 15@150, issue 15
const f = { ...s, pos: [], items: [item('W')], stock: [{ ...adj('a', 'W', 10, '2026-01-01'), price: 100 }, { ...adj('b', 'W', 20, '2026-01-10'), price: 120 }, { ...adj('c', 'W', 15, '2026-01-20'), price: 150 }, out('d', 'W', 15, '2026-01-25')] };
const r = M.fifo(f); assert.equal(Object.values(r.cost).filter(x => x === 1600).length, 1); assert.equal(M.fifoValue(r, 'W').value, 4050);

// import
const p = M.planImport({ ...s, items: [item('A', { name: 'Foam', code: 'F1', unit: 'kg' }), item('B', { name: 'Glue', unit: 'kg' })], stock: [adj('1', 'A', 9)] },
  'Item Code,Description,Unit,Avg Daily Consumption,Lead Time,Closing Qty,PRICE\r\nF1,"Foam, 40D",KGS,2,10,50,"1,250"\r\n,glue,Kgs,,,4,\r\n,"Bolt 8""",PCS,,,10,5\r\n,bolt 8",pcs,,,1,1\r\n,,pcs,,,,\r\nX1,Bad,pcs,abc,,,\r\n\r\n');
assert.deepEqual(p.add.map(x => [x.name, x.unit, x.qty, x.price]), [['Bolt 8"', 'pcs', 10, 5]]);
assert.equal(p.change[0].item.id, 'A'); assert.equal(p.change[0].row.name, 'Foam, 40D'); assert.equal(p.same, 1);
assert.deepEqual(p.opening.map(o => o.row.name), ['glue', 'Bolt 8"'], 'an item that already has stock entries is not doubled');
assert.equal(p.problems.length, 5, JSON.stringify(p.problems)); assert.equal(M.openingValue(p), 50);
assert.equal(M.planImport(s, 'a,b\n1,2').problems.length, 1); assert.equal(M.parseGrid('a\tb\n1\t2')[1][1], '2');

// rolls, hides, drums and sheets
const P = M.parsePack;
assert.deepEqual(P('1 roll = 25 mtr', 'mtr'), { kind: 'big', name: 'roll', size: 25 }); assert.deepEqual(P('Rolls=25', 'mtr'), { kind: 'big', name: 'rolls', size: 25 }); assert.equal(P('1 Roll = 25 Mtrs', 'Mtr').size, 25);
assert.deepEqual(P('1 drum = 60 kg', 'drum'), { kind: 'small', name: 'kg', size: 60 }); assert.equal(P('1 pkt = 1,000 pcs', 'pkt').size, 1000);
assert.deepEqual(P('1 sheet = 48 x 72 inch', 'sheet'), { kind: 'area', name: 'sheet', l: 48, w: 72, dim: 'inch' }); assert.equal(P("1 pcs = 8' x 4'", 'pcs').dim, 'ft'); assert.equal(P('1 sheet = 48" * 72"', 'sheet').w, 72);
for (const [t, u] of [['', 'mtr'], ['25', 'mtr'], ['roll', 'mtr'], ['1 drum = 25', 'drum'], ['1 roll = 25 kg', 'mtr'], ['1 roll = 0 mtr', 'mtr'], ['1 sheet = 48 x', 'sheet']]) assert.equal(P(t, u), null, t);
assert.deepEqual(M.addUp('25 + 23.5 + 24'), { total: 72.5, count: 3 }); assert.deepEqual(M.addUp('3 x 25, 10'), { total: 85, count: 4 }); assert.equal(M.addUp('25 + abc'), null); assert.equal(M.addUp(' '), null);
const sheet = P('1 sheet = 48 x 72 inch', 'sheet');
assert.equal(M.cutShare(sheet, 4, 24, 36), 1); assert.equal(M.cutShare(sheet, 1, 72, 24), 0.5); assert.equal(M.cutShare(sheet, 1, 80, 10), null); assert.equal(M.cutShare(sheet, 1, 50, 50), null);
assert.equal(M.wholePacks(P('1 roll = 25 mtr', 'mtr'), 51), 75); assert.equal(M.wholePacks(P('1 roll = 25 mtr', 'mtr'), 50), 50); assert.equal(M.otherUnit(P('1 drum = 25 kg', 'drum'), 2.5), '62.5 kg');
{ // a 60 kg drum given out 1 kg at a time ends at nothing, at the full price of the drum
  const kg = M.q6(1 / 60), g = { ...s, pos: [], items: [item('D1', { unit: 'drum' })], stock: [{ ...adj('a', 'D1', 1), price: 10200 }] };
  let paid = 0;
  for (let i = 0; i < 60; i++) { const have = M.stockOnHand(g, 'D1'); g.stock.push(out('o' + i, 'D1', M.snapTo(kg, have))); }
  assert.equal(M.stockOnHand(g, 'D1'), 0); const r = M.fifo(g); for (const [k, c] of Object.entries(r.cost)) if (k !== 'a') paid += c; assert.ok(Math.abs(paid - 10200) < 0.5, paid);
}
{ const g = { ...s, pos: [], items: [item('R', { ...lvl, unit: 'mtr', pack: '1 roll = 25 mtr' })], stock: [adj('a', 'R', 1)] }; assert.equal(M.orderNow(g, g.items[0]), 50, '29 metres short = 2 whole rolls'); }
{ const q = M.planImport({ ...s, items: [], stock: [] }, 'Item Name,Unit,Pack Size\nFabric,Mtrs,1 roll = 25 mtr\nGlue,drum,rubbish'); assert.equal(q.add[0].pack, '1 roll = 25 mtr'); assert.equal(q.add[1].pack, undefined); assert.equal(q.problems.length, 1); }
console.log('Level, order and import tests passed');
