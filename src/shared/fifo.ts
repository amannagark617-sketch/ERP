import { q6 } from './pack';
import { stockKey } from './keys';

/** First-In-First-Out, used by the app AND by the server (which sums up the older years), so both always agree. */
export interface FifoEvent {
  /** item|brand */ key: string; date: string; id: string; kind: 'in' | 'out'; qty: number; price: number; ref: string;
  /** stock added without a price: it gets the latest purchase price, else the price list */ auto?: boolean;
  /** goods that came back from production: they return at the cost they went out with */ back?: boolean;
  /** received against a PO (ref = its GRN number) */ bill?: boolean;
}
export interface FifoBatch { date: string; ref: string; qty: number; remaining: number; price: number; unknownCost?: boolean }
/** What is left of the years that are not loaded. `owed` = more went out than had come in; `moved` = last movement. */
export interface FifoBase { b: [date: string, qty: number, price: number, unknown?: 1][]; last?: number; owed?: number; moved?: string }
export interface FifoRun { batches: Record<string, FifoBatch[]>; cost: Record<string, number>; last: Record<string, number>; owed: Record<string, number> }

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** One stock row as a FIFO event. */
export const fifoEvent = (x: any): FifoEvent => ({
  key: stockKey(x.itemId, x.brand), date: x.date, id: x.id, kind: x.type === 'IN' || (x.type === 'ADJUST' && x.qty > 0) ? 'in' : 'out', qty: Math.abs(x.qty),
  price: x.price || 0, auto: x.type === 'ADJUST' && !x.price, back: x.type === 'ADJUST' && !!x.toDept, ref: x.grnNo || x.note || '', bill: x.type === 'IN',
});

/** Within one day: what was already in the store, then deliveries (in GRN order), then issues, then what came back from production. */
const rank = (e: FifoEvent) => (e.kind === 'out' ? 3 : e.back ? 4 : e.bill ? 2 : e.auto ? 1 : 0);

export function runFifo(events: FifoEvent[], listPrice: (key: string) => number | undefined, base: Record<string, FifoBase> = {}): FifoRun {
  const batches: Record<string, FifoBatch[]> = {}, cost: Record<string, number> = {}, last: Record<string, number> = {}, lastOut: Record<string, number> = {};
  // Issued before the goods were booked in (a late or back-dated entry): the next arrivals settle it, so quantity and value never drift apart
  const debts: Record<string, { id?: string; qty: number }[]> = {};
  Object.keys(base).forEach(k => {
    const x = base[k];
    batches[k] = x.b.map(([date, qty, price, unknown]) => ({ date, ref: 'Older stock', qty, remaining: qty, price, unknownCost: unknown ? true : undefined }));
    if (x.last) last[k] = x.last;
    if (x.owed) debts[k] = [{ qty: x.owed }];
  });
  const ev = events.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : rank(a) !== rank(b) ? rank(a) - rank(b) : a.bill && a.ref !== b.ref ? (a.ref < b.ref ? -1 : 1) : 0)); // else: in the order they were entered
  for (const e of ev) {
    if (!e.qty) continue;
    const q = batches[e.key] || (batches[e.key] = []);
    if (e.kind === 'in') {
      let price = e.price, unknown = false, ref = e.ref;
      if (e.auto) {
        const p = (e.back ? lastOut[e.key] : undefined) ?? last[e.key] ?? listPrice(e.key);
        if (p === undefined) unknown = true; else { price = p; ref += ' (cost taken automatically)'; }
      } else if (e.price > 0) last[e.key] = e.price;
      const b: FifoBatch = { date: e.date, ref, qty: e.qty, remaining: e.qty, price, unknownCost: unknown || undefined };
      cost[e.id] = r2(e.qty * price);
      const d = debts[e.key];
      while (d && d.length && b.remaining > 0) {
        const take = Math.min(b.remaining, d[0].qty);
        b.remaining = q6(b.remaining - take); d[0].qty = q6(d[0].qty - take);
        if (d[0].id) cost[d[0].id!] = r2((cost[d[0].id!] || 0) + take * price);
        if (d[0].qty <= 0) d.shift();
      }
      q.push(b);
      continue;
    }
    let need = e.qty, c = 0;
    for (const b of q) {
      if (need <= 0) break;
      const take = Math.min(b.remaining, need);
      b.remaining = q6(b.remaining - take); need = q6(need - take); c += take * b.price;
    }
    cost[e.id] = r2(c);
    if (need > 0) (debts[e.key] || (debts[e.key] = [])).push({ id: e.id, qty: need });
    else if (e.qty > 0) lastOut[e.key] = c / e.qty;
  }
  const owed: Record<string, number> = {};
  Object.keys(debts).forEach(k => { const n = q6(debts[k].reduce((a, d) => a + d.qty, 0)); if (n > 0) owed[k] = n; });
  return { batches, cost, last, owed };
}
