// The app's own saving code against the real server code, with a connection that breaks. Run: node tests/client.mjs
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const dir = mkdtempSync(join(tmpdir(), 'erp-cli-')), src = process.cwd() + '/src/';
const mem = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
globalThis.localStorage = mem(); globalThis.sessionStorage = mem(); globalThis.__s = src;
const realInterval = globalThis.setInterval; globalThis.setInterval = (...a) => { const t = realInterval(...a); t.unref?.(); return t; };
const realTimeout = globalThis.setTimeout; globalThis.setTimeout = (f, ms, ...a) => { const t = realTimeout(f, Math.min(ms, ms > 50_000 ? ms : 5), ...a); if (ms > 50_000) t.unref?.(); return t; };
writeFileSync(join(dir, 'e.ts'), [`export * as store from '${src}store';`, `export * as core from '${src}shared/core';`, `export * as mh from '${src}shared/memhost';`, `export * as dom from '${src}domain';`, `export * as fx from '${process.cwd()}/tests/fixture';`].join('\n'));
await build({ entryPoints: [join(dir, 'e.ts')], bundle: true, format: 'esm', outfile: join(dir, 'b.mjs'), platform: 'node', logLevel: 'error', define: { 'import.meta.env': '{"VITE_API_URL":"https://test"}' }, jsx: 'automatic', external: ['react'] , nodePaths: [process.cwd() + '/node_modules'], alias: { react: process.cwd() + '/node_modules/react/index.js' } });
const { store, core, mh, dom, fx } = await import(join(dir, 'b.mjs'));
const host = mh.createMemHost();
core.setup(host, fx.fixture(new Date().toISOString().slice(0, 10))); 

// how the next requests end: 'ok', 'lost' (saved, but the answer never arrives), 'down' (never arrives)
let plan = [], sent = [];
globalThis.fetch = async (_u, o) => {
  const req = JSON.parse(o.body), how = plan.shift() ?? 'ok';
  if (req.action === 'commit') sent.push(req);
  if (how === 'down') throw new Error('offline');
  const res = core.handle(host, req);
  if (how === 'lost') throw new Error('connection reset');
  return { json: async () => JSON.parse(JSON.stringify(res)) };
};
await store.login('admin', 'admin123');
const S = () => store.peek().state, stockRows = () => host.read('Stock').length, item = S().items.find(i => dom.stockOnHand(S(), i.id) > 5), have = () => dom.stockOnHand(S(), item.id), brand = dom.brandsInStock(S(), item.id)[0];
const issue = q => store.actions.issueMany([{ itemId: item.id, brand, qty: q }], 'Production', '2026-10-12');

{ // the answer gets lost once: the app asks again by itself and nothing is booked twice
  const n = stockRows(), h = have(); plan = ['lost'];
  await issue(1); assert.equal(stockRows(), n + 1); assert.equal(have(), h - 1); assert.equal(sent.at(-1).rid, sent.at(-2).rid);
}
{ // lost three times, but the reload shows that it was saved: success
  const n = stockRows(), h = have(); plan = ['lost', 'lost', 'lost'];
  await issue(1.5); assert.equal(stockRows(), n + 1); assert.equal(have(), h - 1.5);
}
{ // no connection at all: the screen goes back to what is in the Sheet, and pressing the button again later books it once
  const n = stockRows(), h = have(); plan = Array(4).fill('down');
  await assert.rejects(issue(2), /NOT saved/); assert.equal(have(), h, 'not shown as saved'); assert.equal(stockRows(), n);
  await issue(2); assert.equal(stockRows(), n + 1); assert.equal(have(), h - 2);
}
{ // saved, every answer lost, reload impossible; the user presses again
  const n = stockRows(), h = have(); plan = ['lost', 'lost', 'lost', 'down'];
  await assert.rejects(issue(3), /NOT saved/); assert.equal(stockRows(), n + 1);
  await issue(3); assert.equal(stockRows(), n + 1, 'still booked once'); await store.reload(); assert.equal(have(), h - 3);
  await issue(3); assert.equal(stockRows(), n + 2, 'a real second issue is a new one'); assert.equal(have(), h - 6);
}
{ // somebody edits the Sheet by hand while the app still shows the old value: only the changed field is written
  const row = host.read('Items').find(r => r['Item ID'] === item.id); host.update('Items', row.__row, { Category: 'By hand' });
  await store.actions.saveItem({ id: item.id, name: item.name, minStock: 7 });
  const now = host.read('Items').find(r => r['Item ID'] === item.id); assert.equal(now.Category, 'By hand'); assert.equal(+now['Min Stock Alert'] || +Object.entries(now).find(([k]) => /^Min/i.test(k))[1], 7);
}
{ // a vendor's own name for an item: saved next to the price, found by search, never used for two items, and a price change keeps it
  const v = S().vendors.find(x => x.items.length > 1), [a, b] = v.items, row = () => host.read('Prices').find(r => r['Vendor ID'] === v.id && r['Item ID'] === a.itemId && r.Brand === a.brand);
  await store.actions.setPrice(v.id, a.itemId, a.brand, a.price, ' Rec Mech M-1 ');
  assert.equal(row()["Vendor's Item Name (optional)"], 'Rec Mech M-1'); await store.reload();
  assert.equal(dom.theirName(S(), v.id, a), 'Rec Mech M-1'); assert.match(dom.otherNames(S()).get(a.itemId), /Rec Mech/);
  await assert.rejects(store.actions.setPrice(v.id, b.itemId, b.brand, b.price, 'rec mech m-1'), /already uses/);
  await store.actions.setPrice(v.id, a.itemId, a.brand, a.price + 5); assert.equal(row()["Vendor's Item Name (optional)"], 'Rec Mech M-1'); assert.equal(+row()['Agreed Price (Rs)'], a.price + 5);
  await store.actions.setPrice(v.id, a.itemId, a.brand, a.price, ''); assert.equal(row()["Vendor's Item Name (optional)"], '');
}
console.log('Saving with a bad connection passed');
process.exit(0);
