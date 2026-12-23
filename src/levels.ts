import { AppState, Item, StockMove } from './types';
import { normBrand, stockKey } from './shared/keys';
import { parsePack, q6, wholePacks } from './shared/pack';
import { round2, today, addDays } from './utils';

/**
 * Everything the stock screens ask for, added up ONCE per change instead of once per row
 * (with ~1000 items the per-row way made the page freeze).
 */
export interface StockIndex {
  /** item|brand → quantity on hand */ pos: Map<string, number>;
  /** item → quantity on hand, all brands */ total: Map<string, number>;
  /** item → its item|brand keys */ keys: Map<string, string[]>;
  /** item|brand → brand as typed */ spelling: Map<string, string>;
  /** item → issued in the last 90 days, and since when */ used: Map<string, { qty: number; first: string }>;
  /** item → date it last came in or went out (a count correction is not a movement; opening stock counts from its own date) */ last: Map<string, string>;
}
const WINDOW_DAYS = 90, MIN_DAYS = 14;

type Cached<T> = { sig: string; v: T };
/** Remember a result per state object; a draft that is being changed gets a new signature and is worked out again. */
export function perState<T>(fn: (s: AppState) => T): (s: AppState) => T {
  const cache = new WeakMap<AppState, Cached<T>>();
  return s => {
    const sig = `${s.stock.length}|${s.receipts.length}|${s.items.length}|${s.pos.length}|${s.vendors.length}`;
    const hit = cache.get(s);
    if (hit && hit.sig === sig) return hit.v;
    const v = fn(s);
    cache.set(s, { sig, v });
    return v;
  };
}

export const stockIndex = perState((s): StockIndex => {
  const pos = new Map<string, number>(), keys = new Map<string, string[]>(), spelling = new Map<string, string>();
  const used = new Map<string, { qty: number; first: string }>(), last = new Map<string, string>(), born = new Map<string, string>();
  const spell = (itemId: string, brand?: string) => { const b = normBrand(brand), k = stockKey(itemId, b); if (b && !spelling.has(k)) spelling.set(k, b); return k; };
  const add = (itemId: string, k: string, q: number) => {
    if (!pos.has(k)) { const l = keys.get(itemId); if (l) l.push(k); else keys.set(itemId, [k]); }
    pos.set(k, (pos.get(k) ?? 0) + q);
  };
  const seen = (itemId: string, d: string) => { if (d > (last.get(itemId) ?? '')) last.set(itemId, d); };
  s.vendors.forEach(v => v.items.forEach(i => spell(i.itemId, i.brand)));
  s.pos.forEach(p => p.lines.forEach(l => spell(l.itemId, l.brand)));
  Object.entries(s.stockBase).forEach(([k, q]) => add(k.slice(0, k.indexOf('|')), k, q));
  s.receipts.forEach(r => r.lines.forEach(l => { add(l.itemId, spell(l.itemId, l.brand), l.qty); seen(l.itemId, r.receivedDate); }));
  const from = addDays(today(), -WINDOW_DAYS);
  s.stock.forEach((m: StockMove) => {
    add(m.itemId, spell(m.itemId, m.brand), m.type === 'OUT' ? -m.qty : m.qty);
    if (m.type === 'OUT') seen(m.itemId, m.date); else if (m.date < (born.get(m.itemId) ?? '9')) born.set(m.itemId, m.date);
    if (m.type === 'OUT' && m.date >= from) {
      const u = used.get(m.itemId);
      if (u) { u.qty += m.qty; if (m.date < u.first) u.first = m.date; } else used.set(m.itemId, { qty: m.qty, first: m.date });
    }
  });
  // what came back from production was not used
  s.stock.forEach(m => { if (m.type === 'ADJUST' && m.toDept && m.qty > 0 && m.date >= from) { const u = used.get(m.itemId); if (u) u.qty = Math.max(0, u.qty - m.qty); } });
  Object.entries(s.fifoBase ?? {}).forEach(([k, b]) => { const id = k.slice(0, k.indexOf('|')); if (b.moved && !last.has(id)) seen(id, b.moved); });
  born.forEach((d, id) => { if (!last.has(id)) last.set(id, d); });
  const total = new Map<string, number>();
  pos.forEach((q, k) => pos.set(k, q6(q)));
  keys.forEach((ks, id) => total.set(id, q6(ks.reduce((a, k) => a + pos.get(k)!, 0))));
  return { pos, total, keys, spelling, used, last };
});

export type Band = 'out' | 'low' | 'mid' | 'ok' | 'excess' | 'none';
export const BANDS: Record<Band, { label: string; tone: string }> = {
  out: { label: 'Out of stock', tone: 'red' },
  low: { label: 'Order now', tone: 'red' },
  mid: { label: 'Running down', tone: 'amber' },
  ok: { label: 'Healthy', tone: 'green' },
  excess: { label: 'Too much', tone: 'purple' },
  none: { label: 'No level set', tone: 'gray' },
};
export interface Level {
  /** quantity used per day and where it comes from */ use: number; useFrom: 'typed' | 'issues' | '';
  /** maximum level: daily use x lead time x safety factor (0 = cannot be worked out) */ max: number;
  /** on hand as % of the maximum */ pct: number | null;
  band: Band;
  /** days the stock lasts at the present use */ days: number | null;
}

/** Days since an item last came in or went out; null = no movement in the loaded history. */
export function idleDays(s: AppState, itemId: string): number | null {
  const d = stockIndex(s).last.get(itemId);
  return d ? Math.max(0, Math.round((Date.parse(today()) - Date.parse(d)) / 864e5)) : null;
}

/** The same colour rule as the old stock sheet: under 33% red, 33-66% amber, 66-100% green, above 100% too much. */
export function levelOf(s: AppState, item: Item): Level {
  const ix = stockIndex(s);
  const have = ix.total.get(item.id) ?? 0;
  let use = item.dailyUse || 0, useFrom: Level['useFrom'] = use > 0 ? 'typed' : '';
  if (!use) {
    const u = ix.used.get(item.id);
    if (u?.qty) {
      const days = Math.max(MIN_DAYS, Math.round((Date.parse(today()) - Date.parse(u.first)) / 864e5) + 1);
      use = Math.round((u.qty / Math.min(days, WINDOW_DAYS)) * 1000) / 1000; useFrom = 'issues';
    }
  }
  const max = use > 0 && (item.leadDays || 0) > 0 ? round2(use * item.leadDays! * (item.safety || 1)) : 0;
  const pct = max > 0 ? Math.round((have / max) * 100) : null;
  const min = item.minStock || 0;
  let band: Band = 'none';
  if (max > 0 || min > 0) {
    if (have <= 0) band = 'out';
    else if ((min > 0 && have <= min) || (pct !== null && pct < 33)) band = 'low';
    else if (pct !== null && pct < 66) band = 'mid';
    else if (pct !== null && pct > 100) band = 'excess';
    else band = 'ok';
  }
  return { use, useFrom, max, pct, band, days: use > 0 ? Math.floor(have / use) : null };
}

/** How much to order now: up to the maximum level (or twice the minimum when no maximum can be worked out), less what is already coming. */
export function suggestOrder(s: AppState, item: Item, coming: number): number {
  const l = levelOf(s, item);
  if (l.band !== 'out' && l.band !== 'low') return 0; // exactly the items marked “Order now”
  const target = l.max > 0 ? Math.max(l.max, item.minStock || 0) : 2 * (item.minStock || 0);
  return wholePacks(parsePack(item.pack, item.unit), Math.max(0, Math.ceil(target - (stockIndex(s).total.get(item.id) ?? 0) - coming)));
}
