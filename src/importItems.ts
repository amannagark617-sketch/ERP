import { AppState, Item } from './types';
import { parsePack } from './shared/pack';
import { parseBarcodes } from './scan';
import { round2 } from './utils';

/** One line of a pasted / uploaded stock list. undefined = the list does not have that column (so it is left alone). */
export interface ImportRow {
  line: number; name: string; code?: string; group?: string; category?: string; unit?: string; tax?: string; barcode?: string;
  pack?: string; dailyUse?: number; leadDays?: number; safety?: number; minStock?: number; qty?: number; price?: number; brand?: string;
}
export interface ImportPlan {
  add: ImportRow[]; change: { row: ImportRow; item: Item }[]; same: number;
  /** rows whose opening quantity will be put into stock */ opening: { row: ImportRow; item?: Item }[];
  problems: { line: number; text: string }[];
}

const norm = (h: string) => h.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9%]+/g, ' ').trim();
const HEADERS: Record<Exclude<keyof ImportRow, 'line'>, string[]> = {
  name: ['item name', 'name', 'description', 'item', 'item description', 'material'],
  code: ['item code', 'code', 'part no', 'part number'],
  group: ['group', 'item group', 'supplier group'],
  category: ['category', 'item category'],
  unit: ['unit', 'uom'],
  pack: ['pack size', 'pack', 'packing'],
  tax: ['tax %', 'gst %', 'tax', 'gst'],
  barcode: ['barcodes', 'barcode'],
  dailyUse: ['daily use', 'avg daily use', 'avg daily consumption', 'average daily consumption', 'daily consumption'],
  leadDays: ['lead time', 'lead days', 'lead time days'],
  safety: ['safety factor', 'safety'],
  minStock: ['min stock', 'minimum stock', 'min', 'minimum'],
  qty: ['opening qty', 'opening quantity', 'opening stock', 'stock qty', 'quantity', 'qty', 'closing qty', 'closing stock'],
  price: ['price', 'unit price', 'rate', 'opening price', 'cost'],
  brand: ['brand', 'make'],
};
const NUMS = ['dailyUse', 'leadDays', 'safety', 'minStock', 'qty', 'price'] as const;

/** CSV, semicolon or tab separated (what you get when copying cells from Excel / Google Sheets), with "quoted" cells. */
export function parseGrid(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, '');
  const head = t.slice(0, t.indexOf('\n') < 0 ? t.length : t.indexOf('\n'));
  const sep = head.includes('\t') ? '\t' : (head.match(/;/g)?.length ?? 0) > (head.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; }
    else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const UNITS: Record<string, string> = { pc: 'pcs', pcs: 'pcs', piece: 'pcs', pieces: 'pcs', nos: 'pcs', no: 'pcs', mtr: 'mtr', mtrs: 'mtr', meter: 'mtr', metre: 'mtr', m: 'mtr', kg: 'kg', kgs: 'kg', set: 'set', sets: 'set', roll: 'roll', rolls: 'roll', box: 'box', pair: 'pair', pairs: 'pair', sqft: 'sq ft', 'sq ft': 'sq ft', ltr: 'ltr', ltrs: 'ltr' };
export const cleanUnit = (u: string) => UNITS[u.trim().toLowerCase().replace(/\.$/, '')] ?? u.trim();
const key = (x?: string) => (x ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** Work out what an import would do. Nothing is saved here. */
export function planImport(s: AppState, text: string): ImportPlan {
  const grid = parseGrid(text);
  const plan: ImportPlan = { add: [], change: [], same: 0, opening: [], problems: [] };
  const h = grid.findIndex(r => r.some(c => HEADERS.name.includes(norm(c))));
  if (h < 0) { if (text.trim()) plan.problems.push({ line: 1, text: 'No heading row found. The first row must name the columns, e.g. Item Name, Item Code, Unit, Qty, Price.' }); return plan; }
  const cols = new Map<keyof typeof HEADERS, number>();
  // the best-named column wins (a sheet may have both "Item Name" and "Description")
  (Object.keys(HEADERS) as (keyof typeof HEADERS)[]).forEach(k => { for (const n of HEADERS[k]) { const i = grid[h].findIndex(c => norm(c) === n); if (i >= 0) { cols.set(k, i); break; } } });

  const byName = new Map(s.items.map(i => [key(i.name), i])), byCode = new Map(s.items.filter(i => i.code).map(i => [key(i.code), i]));
  const moved = new Set([...s.stock.map(m => m.itemId), ...s.receipts.flatMap(r => r.lines.map(l => l.itemId)), ...Object.keys(s.stockBase).map(k => k.slice(0, k.indexOf('|')))]);
  const names = new Map<string, number>(), codes = new Map<string, number>(), brands = new Set<string>();
  const bars = new Map<string, string>(s.items.filter(i => i.active).flatMap(i => parseBarcodes(i.barcode).map(b => [b.code, key(i.name)] as [string, string])));
  for (let n = h + 1; n < grid.length; n++) {
    const line = n + 1, cells = grid[n];
    if (cells.every(c => !c.trim())) continue;
    const row: ImportRow = { line, name: '' };
    let bad = '';
    cols.forEach((i, k) => {
      const v = (cells[i] ?? '').trim().replace(/\s+/g, ' ');
      if ((NUMS as readonly string[]).includes(k)) {
        if (v === '') return;
        const x = Number(v.replace(/[₹,\s]/g, ''));
        if (!Number.isFinite(x)) bad = `“${v}” is not a number (${k === 'qty' ? 'quantity' : k})`;
        else if (x < 0) bad = `${k === 'qty' ? 'Quantity' : k} cannot be negative`;
        else (row as any)[k] = x;
      } else if (k === 'unit') { if (v) row.unit = cleanUnit(v); } else if (v || k === 'name') (row as any)[k] = v;
    });
    if (!row.name) { plan.problems.push({ line, text: 'No item name – skipped' }); continue; }
    if (bad) { plan.problems.push({ line, text: `${row.name}: ${bad} – skipped` }); continue; }
    if (names.has(key(row.name)) && row.brand && !brands.has(key(row.name) + '|' + key(row.brand))) { // the same item in a second brand: only its stock counts
      brands.add(key(row.name) + '|' + key(row.brand));
      const it = byName.get(key(row.name));
      if (!row.qty) continue;
      if (it && moved.has(it.id)) plan.problems.push({ line, text: `${row.name}: already has stock entries, so its quantity is not touched. Use Stock → More → Count stock instead.` });
      else plan.opening.push({ row, item: it });
      continue;
    }
    if (names.has(key(row.name))) { plan.problems.push({ line, text: `${row.name}: same name as line ${names.get(key(row.name))} – skipped` }); continue; }
    if (row.code && codes.has(key(row.code))) { plan.problems.push({ line, text: `${row.name}: item code ${row.code} is already used on line ${codes.get(key(row.code))} – skipped` }); continue; }
    const named = byName.get(key(row.name)), coded = row.code ? byCode.get(key(row.code)) : undefined;
    if (named && coded && named !== coded) { plan.problems.push({ line, text: `${row.name}: item code ${row.code} belongs to “${coded.name}” – skipped` }); continue; }
    const unit = row.unit ?? (coded ?? named)?.unit ?? 'pcs';
    if (row.pack && !parsePack(row.pack, unit)) { plan.problems.push({ line, text: `${row.name}: pack size “${row.pack}” is not understood and was left out. Write it like “1 roll = 25 ${unit}”.` }); delete row.pack; }
    const dup = parseBarcodes(row.barcode).find(b => bars.has(b.code) && bars.get(b.code) !== key((coded ?? named)?.name ?? row.name));
    if (dup) { plan.problems.push({ line, text: `${row.name}: barcode ${dup.code} is already used for another item and was left out` }); delete row.barcode; }
    parseBarcodes(row.barcode).forEach(b => bars.set(b.code, key((coded ?? named)?.name ?? row.name)));
    if (coded ?? named) { // a unit cannot change once there is stock in it
      const it = (coded ?? named)!;
      if (row.unit && row.unit.toLowerCase() !== it.unit.toLowerCase() && moved.has(it.id)) { plan.problems.push({ line, text: `${row.name}: has stock in ${it.unit}, so its unit stays ${it.unit}` }); delete row.unit; }
    }
    brands.add(key(row.name) + '|' + key(row.brand));
    names.set(key(row.name), line); if (row.code) codes.set(key(row.code), line);
    const item = coded ?? named;
    if (!item) plan.add.push(row);
    else if (Object.keys(patchOf(row, item)).length) plan.change.push({ row, item });
    else plan.same++;
    if (row.qty) {
      if (item && moved.has(item.id)) plan.problems.push({ line, text: `${row.name}: already has stock entries, so its quantity is not touched. Use Stock → More → Count stock instead.` });
      else { plan.opening.push({ row, item }); if (!row.price) plan.problems.push({ line, text: `${row.name}: no price – its stock value will show as “no cost”` }); }
    }
  }
  return plan;
}

/** The details in the list that differ from the item. A blank cell never wipes what is there. */
export function patchOf(row: ImportRow, item?: Item): Partial<Item> {
  const p: any = {};
  for (const k of ['name', 'code', 'group', 'category', 'unit', 'pack', 'tax', 'barcode', 'dailyUse', 'leadDays', 'safety', 'minStock'] as const) {
    const v = row[k];
    if (k === 'name' && item && key(row.name) === key(item.name)) continue; // only capitals differ
    if (v !== undefined && v !== '' && v !== (item as any)?.[k]) p[k] = v;
  }
  return p;
}
export const openingValue = (p: ImportPlan) => round2(p.opening.reduce((a, o) => a + (o.row.qty ?? 0) * (o.row.price ?? 0), 0));
