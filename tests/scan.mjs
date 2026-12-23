// Scan codes: our labels, makers' barcodes, brands. Run: node tests/scan.mjs
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const dir = mkdtempSync(join(tmpdir(), 'erp-scan-'));
writeFileSync(join(dir, 'e.ts'), `export * from '${process.cwd()}/src/scan';`);
await build({ entryPoints: [join(dir, 'e.ts')], bundle: true, format: 'esm', outfile: join(dir, 'b.mjs'), platform: 'node', logLevel: 'error' });
const { labelCode, resolveScan, matchScan, parseBarcodes, barcodeClash } = await import(join(dir, 'b.mjs'));
const item = (id, name, barcode = '', active = true) => ({ id, name, unit: 'pcs', category: '', minStock: 0, barcode, active });
const s = {
  stockBase: {}, receipts: [],
  stock: [{ id: 'A', date: '2026-01-01', itemId: 'I3', brand: 'Kurlon', type: 'ADJUST', qty: 5, note: 'x' }],
  items: [item('I3', 'Foam', '8901234567890, 777=Kurlon'), item('I31', 'Frame', '012345678905'), item('I9', 'Old', '555', false), item('k3xq9ab1zz', 'App item')],
  vendors: [{ id: 'V', active: true, items: [{ itemId: 'I3', brand: 'Sleepwell', price: 1 }] }],
  pos: [{ id: 'P', lines: [{ itemId: 'I3', brand: 'Duro Flex', qty: 1, price: 1 }] }],
};
// labels: plain ASCII a USB scanner can type; round trip for every source of a brand; any letter case
for (const b of ['', 'Kurlon', 'Sleepwell', 'Duro Flex']) {
  const c = labelCode('I3', b); assert.match(c, /^[A-Za-z0-9-]+$/);
  assert.deepEqual(resolveScan(s, c), [{ itemId: 'I3', brand: b }]);
  assert.deepEqual(resolveScan(s, ' ' + c.toLowerCase() + '\n'), [{ itemId: 'I3', brand: b }]);
}
assert.equal(labelCode('I3', 'KURLON '), labelCode('I3', 'kurlon'));
assert.deepEqual(resolveScan(s, labelCode('I31')), [{ itemId: 'I31', brand: '' }], 'I3 and I31 are not mixed up');
assert.deepEqual(resolveScan(s, labelCode('k3xq9ab1zz')), [{ itemId: 'k3xq9ab1zz', brand: '' }]);
// makers' barcodes, with and without a brand; Sheets drops leading zeros
assert.deepEqual(resolveScan(s, '8901234567890'), [{ itemId: 'I3', brand: undefined }]);
assert.deepEqual(resolveScan(s, '777'), [{ itemId: 'I3', brand: 'Kurlon' }]);
assert.equal(resolveScan(s, '12345678905')[0].itemId, 'I31');
for (const x of ['', '  ', 'nonsense', '555', labelCode('I3', 'Unknown brand')]) assert.deepEqual(resolveScan(s, x), []);
// choosing between lines
const lines = [{ itemId: 'I3', brand: 'Kurlon' }, { itemId: 'I3', brand: 'Sleepwell' }, { itemId: 'I31', brand: '' }];
assert.equal(matchScan(resolveScan(s, '8901234567890'), lines).length, 2, 'no brand in the barcode: the user chooses');
assert.deepEqual(matchScan(resolveScan(s, labelCode('I3', 'kurlon')), lines), [lines[0]]);
assert.equal(matchScan(resolveScan(s, labelCode('I3')), lines).length, 0);
assert.equal(barcodeClash(s, 'I31', '12345678905'), undefined);
assert.equal(barcodeClash(s, undefined, 'x, 777').name, 'Foam');
assert.deepEqual(parseBarcodes(' ,; '), []);
console.log('Scan tests passed');
