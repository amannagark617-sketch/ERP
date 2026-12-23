import { DATA_TABLES, TableKey } from './shared/schema';
import { AppState } from './types';
import { lineKey } from './shared/keys';
import type { FifoBase } from './shared/fifo';

/** Flat rows exactly as stored in the Google Sheet tabs. */
export type Flat = Record<TableKey, any[]>;
export const emptyFlat = (): Flat => Object.fromEntries(DATA_TABLES.map(k => [k, []])) as unknown as Flat;

/** rows by one column, looked up in one go (thousands of rows) */
const index = (rows: any[], key: string) => {
  const m = new Map<string, any[]>();
  rows.forEach(r => { const l = m.get(r[key]); if (l) l.push(r); else m.set(r[key], [r]); });
  return (id: string) => m.get(id) ?? [];
};

/** Sheet rows → nested objects the screens work with. */
export function nest(f: Flat, stockBase: Record<string, number> = {}, fifoBase?: Record<string, FifoBase>): AppState {
  const ins = index(f.stock.filter(s => s.type === 'IN'), 'receiptId'), prices = index(f.prices, 'vendorId'), poLines = index(f.poLines, 'poId');
  return {
    items: f.items.map(x => ({ ...x })),
    vendors: f.vendors.map(v => ({
      ...v,
      items: prices(v.id).map(({ id: _i, vendorId: _v, vendorName: _n, itemName: _m, brand, ...rest }) => ({ ...rest, brand: brand ?? '' })),
    })),
    pos: f.pos.map(p => ({
      ...p,
      route: p.route ? String(p.route).split(',') : [],
      lines: poLines(p.id).map(({ id: _i, poId: _p, poNo: _n, itemName: _m, brand, ...rest }) => ({ ...rest, brand: brand ?? '' })),
    })),
    receipts: f.receipts.map(r => ({
      ...r,
      lines: ins(r.id).map(({ id: _i, receiptId: _r, date: _d, type: _t, itemName: _m, grnNo: _g, toDept: _x, note: _o, by: _b, brand, ...rest }) => ({ ...rest, brand: brand ?? '' })),
    })),
    payments: f.payments.map(x => ({ ...x })),
    stock: f.stock.filter(s => s.type !== 'IN').map(x => ({ ...x })),
    stockBase, fifoBase,
  } as AppState;
}

/** Nested objects → Sheet rows. */
export function flatten(s: AppState): Flat {
  const f = emptyFlat();
  f.items = s.items.map(x => ({ ...x }));
  for (const { items, ...v } of s.vendors) {
    f.vendors.push(v);
    items.forEach(i => f.prices.push({ ...i, id: lineKey(v.id, i.itemId, i.brand), vendorId: v.id }));
  }
  for (const { lines, route, ...p } of s.pos) {
    f.pos.push({ ...p, route: route.join(',') });
    lines.forEach(l => f.poLines.push({ ...l, id: lineKey(p.id, l.itemId, l.brand), poId: p.id }));
  }
  for (const { lines, ...r } of s.receipts) {
    f.receipts.push(r);
    lines.forEach(l => f.stock.push({ ...l, id: lineKey(r.id, l.itemId, l.brand), receiptId: r.id, type: 'IN', date: r.receivedDate, toDept: '', note: '' }));
  }
  f.payments = s.payments.map(x => ({ ...x }));
  f.stock.push(...s.stock.map(x => ({ ...x })));
  return f;
}

export interface Op { t: 'upsert' | 'delete'; table: TableKey; row?: any; id?: string }

// Helper / display columns are filled in by the server and must not count as changes.
const IGNORE = new Set(['_at', '_by', '_v', '__row', 'vendorName', 'itemName', 'poNo', 'grnNo', 'createdBy', 'department', 'paidBy', 'by', 'queryBy']);
const strip = (r: any) => {
  const o: any = {};
  Object.keys(r).filter(k => !IGNORE.has(k)).sort().forEach(k => { o[k] = r[k]; });
  return JSON.stringify(o);
};

/** Only what was changed (plus the ID and the version): cells somebody edits in the Sheet at the same time stay as they are. */
const changedOnly = (old: any, r: any) => {
  const o: any = { id: r.id, _v: r._v };
  Object.keys(r).forEach(k => { if (!IGNORE.has(k) && JSON.stringify(r[k]) !== JSON.stringify(old[k])) o[k] = r[k] === undefined ? '' : r[k]; });
  return o;
};

/** Changes needed to turn `a` into `b`. `whole` = send complete rows (an older Code.gs needs them). */
export function diff(a: Flat, b: Flat, whole = false): Op[] {
  const ops: Op[] = [];
  for (const k of DATA_TABLES) {
    const before = new Map<string, any>(a[k].map(r => [r.id, r]));
    const after = new Set<string>();
    for (const r of b[k]) {
      after.add(r.id);
      const old = before.get(r.id);
      if (!old || strip(old) !== strip(r)) ops.push({ t: 'upsert', table: k, row: old && !whole ? changedOnly(old, r) : r });
    }
    for (const id of before.keys()) if (!after.has(id)) ops.push({ t: 'delete', table: k, id });
  }
  return ops;
}

/** Are these changes already in the data? Tells a save whose answer got lost from one that never arrived. */
export function landed(ops: Op[], f: Flat): boolean {
  return ops.every(o => {
    const row = f[o.table].find(r => r.id === (o.t === 'delete' ? o.id : o.row.id));
    if (o.t === 'delete') return !row;
    return !!row && Object.keys(o.row).every(k => IGNORE.has(k) || String(o.row[k] ?? '') === String(row[k] ?? '') || (!o.row[k] && !row[k]) || (typeof o.row[k] === 'number' && Math.abs(o.row[k] - row[k]) < 1e-6));
  });
}

/** The same change typed again gets new random IDs; without them both look alike. */
export function likeness(name: string, ops: Op[], base: Flat): string {
  let text = name + JSON.stringify(ops);
  let n = 0;
  ops.forEach(o => { if (o.t === 'upsert' && !String(o.row.id).includes(':') && !base[o.table].some(r => r.id === o.row.id)) text = text.split(o.row.id).join('#' + n++); });
  return text;
}
