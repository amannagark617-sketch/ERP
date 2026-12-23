import { AppState, PurchaseOrder, Receipt, Vendor, Item, Payment } from './types';
import { round2, today } from './utils';
import { cfg } from './config';
import { routeFor } from './shared/approval';
import { normBrand, sameBrand, stockKey } from './shared/keys';
import { q6 } from './shared/pack';
import { showDate } from './shared/dates';
import { itemTaxRate } from './shared/tax';
import { levelOf, perState, stockIndex, suggestOrder } from './levels';

export const poValue = (po: PurchaseOrder) => round2(po.lines.reduce((s, l) => s + l.qty * l.price, 0));
/** Approvers needed for this PO value, from the Roles tab ("Approves POs above Rs"). */
export const approvalRoute = (po: { lines: { qty: number; price: number }[] }) =>
  routeFor(cfg.approvers, round2(po.lines.reduce((s, l) => s + l.qty * l.price, 0)));

export const vendorOf = (s: AppState, id: string): Vendor | undefined => s.vendors.find(v => v.id === id);
const itemIndex = perState(s => new Map(s.items.map(i => [i.id, i])));
export const itemOf = (s: AppState, id: string): Item | undefined => itemIndex(s).get(id);
export const itemName = (s: AppState, id: string) => itemOf(s, id)?.name ?? id;
export const poOf = (s: AppState, id: string) => s.pos.find(p => p.id === id);

// ---------------------------------------------------------------- receipts, payments
export const invoicesOf = (s: AppState, poId: string) => s.receipts.filter(r => r.poId === poId);
export const receiptsOf = invoicesOf;
/** A PO line is an item in one brand. */
export const sameLine = (a: { itemId: string; brand?: string }, b: { itemId: string; brand?: string }) => a.itemId === b.itemId && sameBrand(a.brand, b.brand);
export const receivedQty = (s: AppState, poId: string, itemId: string, brand?: string) =>
  q6(invoicesOf(s, poId).reduce((q, r) => q + r.lines.filter(l => sameLine(l, { itemId, brand })).reduce((a, l) => a + l.qty, 0), 0));
export const pendingQty = (s: AppState, po: PurchaseOrder, line: { itemId: string; brand?: string }) => {
  const l = po.lines.find(x => sameLine(x, line));
  return Math.max(0, q6((l?.qty ?? 0) - receivedQty(s, po.id, line.itemId, line.brand)));
};
export const totalPending = (s: AppState, po: PurchaseOrder) => q6(po.lines.reduce((a, l) => a + pendingQty(s, po, l), 0));
/** "Foam sheet 40D (Kurlon)" */
export const lineName = (s: AppState, l: { itemId: string; brand?: string }) => itemName(s, l.itemId) + (normBrand(l.brand) ? ` (${normBrand(l.brand)})` : '');

export const receivedValue = (s: AppState, poId: string) => round2(invoicesOf(s, poId).reduce((a, r) => a + r.grandTotal, 0));
const sum = (ps: Payment[]) => round2(ps.reduce((a, p) => a + p.amount, 0));
export const advancePaid = (s: AppState, poId: string) => sum(s.payments.filter(p => p.poId === poId && p.kind === 'advance'));
export const paidTotal = (s: AppState, poId: string) => sum(s.payments.filter(p => p.poId === poId));
export const advanceAdjusted = (s: AppState, poId: string) => round2(invoicesOf(s, poId).reduce((a, r) => a + r.advanceAdjusted, 0));
/** Received value (per invoices) less everything already paid. */
export const outstanding = (s: AppState, poId: string) => Math.max(0, round2(receivedValue(s, poId) - paidTotal(s, poId)));
/** Advance still available to deduct from the next invoice of this PO. */
export const advanceAvailable = (s: AppState, poId: string) => Math.max(0, round2(advancePaid(s, poId) - advanceAdjusted(s, poId)));

export const isOpenPO = (s: AppState, po: PurchaseOrder) => po.status === 'Sent to Vendor' && totalPending(s, po) > 0;
/** A PO the storekeeper can receive goods against: approved (not yet marked sent) or sent, with something still pending. */
export const isReceivable = (s: AppState, po: PurchaseOrder) => (po.status === 'Sent to Vendor' || po.status === 'Approved') && totalPending(s, po) > 0;
export const isDelayed = (s: AppState, po: PurchaseOrder) => isOpenPO(s, po) && po.expectedDate < today();

export const receiptPaid = (s: AppState, r: Receipt) => sum(s.payments.filter(p => p.receiptId === r.id));
export const receiptBalance = (s: AppState, r: Receipt) => Math.max(0, round2(r.payable - receiptPaid(s, r)));
/** Due date for a new invoice: invoice date + vendor payment terms (MSME vendors capped by the Settings tab). */
export function dueDateFor(v: Vendor | undefined, invoiceDate: string): string {
  const days = v ? (v.msme ? Math.min(v.paymentTermsDays, cfg.msmeMaxDays) : v.paymentTermsDays) : 0;
  const d = new Date(invoiceDate + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** What a PO looks like to users, combining workflow status with receipt progress. */
export function displayStatus(s: AppState, po: PurchaseOrder): string {
  if (po.status !== 'Sent to Vendor') return po.status;
  const pend = totalPending(s, po);
  const received = po.lines.some(l => receivedQty(s, po.id, l.itemId, l.brand) > 0);
  if (pend === 0) {
    const open = invoicesOf(s, po.id).some(r => !r.accepted || receiptBalance(s, r) > 0);
    return open ? 'Received – payment open' : 'Closed';
  }
  return received ? 'Partially Received' : 'Sent to Vendor';
}

export function computeReceipt(lines: { qty: number; price: number; taxRate: number }[]) {
  const subtotal = round2(lines.reduce((a, l) => a + l.qty * l.price, 0));
  const taxTotal = round2(lines.reduce((a, l) => a + (l.qty * l.price * l.taxRate) / 100, 0));
  return { subtotal, taxTotal, grandTotal: round2(subtotal + taxTotal) };
}

// ---------------------------------------------------------------- stock
/** Stock on hand of an item. With a brand: that brand only. Without: the total of all brands. */
export function stockOnHand(s: AppState, itemId: string, brand?: string): number {
  const ix = stockIndex(s);
  return (brand === undefined ? ix.total.get(itemId) : ix.pos.get(stockKey(itemId, brand))) ?? 0;
}
/** Needs ordering: at or under its minimum, or under a third of its maximum level. */
export const isLowStock = (s: AppState, item: Item) => { const b = levelOf(s, item).band; return b === 'low' || b === 'out'; };

/** Every brand an item has stock history in (blank brand = '' when unbranded stock exists), with proper capitalisation. */
export function brandsInStock(s: AppState, itemId: string): string[] {
  const ix = stockIndex(s);
  return (ix.keys.get(itemId) ?? []).map(k => ix.spelling.get(k) ?? k.slice(itemId.length + 1)).sort((x, y) => x.localeCompare(y));
}

/** Brands the vendors list for an item (for suggestions when typing a brand). */
export const knownBrands = (s: AppState, itemId?: string): string[] =>
  [...new Set(s.vendors.flatMap(v => v.items.filter(i => !itemId || i.itemId === itemId).map(i => normBrand(i.brand))).filter(Boolean))].sort();

/** All movements (receipts, issues, adjustments) newest first, for the stock log. */
export function ledger(s: AppState) {
  const rows: { key: string; date: string; itemId: string; brand: string; type: 'IN' | 'OUT' | 'ADJUST'; qty: number; ref: string; note: string; by: string }[] = [];
  s.receipts.forEach(r => r.lines.forEach(l => rows.push({
    key: `${r.id}:${l.itemId}:${normBrand(l.brand)}`, date: r.receivedDate, itemId: l.itemId, brand: l.brand, type: 'IN', qty: l.qty,
    ref: `${r.grnNo || 'GRN'} · ${poOf(s, r.poId)?.poNo ?? ''} · ${r.invoiceNo}`, note: vendorOf(s, r.vendorId)?.name ?? '', by: r.createdBy,
  })));
  s.stock.forEach(m => rows.push({ key: m.id, date: m.date, itemId: m.itemId, brand: m.brand, type: m.type, qty: m.qty, ref: m.type === 'OUT' ? m.toDept : 'Adjustment', note: m.note, by: m.by ?? '' }));
  return rows.sort((a, b) => b.date.localeCompare(a.date) || b.key.localeCompare(a.key));
}

// ---------------------------------------------------------------- prices
/** Every vendor offer for an item (each brand separately), cheapest first. */
export function offersFor(s: AppState, itemId: string) {
  return s.vendors.filter(v => v.active).flatMap(v => v.items.filter(i => i.itemId === itemId).map(i => ({ vendor: v, brand: normBrand(i.brand), price: i.price })))
    .sort((a, b) => a.price - b.price);
}
/** The cheapest offer of each brand (the fair comparison: same item, same brand). */
export function cheapestPerBrand(offers: ReturnType<typeof offersFor>) {
  const best = new Map<string, (typeof offers)[number]>();
  offers.forEach(o => { const k = o.brand.toLowerCase(); if (!best.has(k)) best.set(k, o); });
  return best;
}

// ---------------------------------------------------------------- FIFO
export interface FifoBatch { date: string; ref: string; qty: number; remaining: number; price: number; unknownCost?: boolean }
export interface FifoResult {
  /** Batches per item|brand key, oldest first (remaining may be 0 = used up). */
  batches: Record<string, FifoBatch[]>;
  /** Cost of each issue / negative adjustment (by stock-move id), taken from the oldest batches first. */
  cost: Record<string, number>;
}

/** Price-list price of an item/brand (cheapest active vendor offer) - used only when stock is added without any purchase history. */
function listPrice(s: AppState, itemId: string, brand: string): number | undefined {
  const offers = s.vendors.filter(v => v.active).flatMap(v => v.items.filter(i => i.itemId === itemId && sameBrand(i.brand, brand)).map(i => i.price)).filter(p => p > 0);
  return offers.length ? Math.min(...offers) : undefined;
}

/**
 * First-In-First-Out: every receipt (and opening/positive adjustment) is a batch; issues drain the oldest batch first.
 * Nobody types a price: purchases carry the PO price; stock added by adjustment is priced at the latest purchase price
 * (else the price list) automatically; issues take whatever the oldest batches cost.
 */
export const fifo = perState((s: AppState): FifoResult => {
  type Ev = { date: string; order: number; key: string; seq: string; kind: 'in' | 'out'; qty: number; price: number; ref: string; id?: string; auto?: boolean; itemId: string; brand: string };
  const ev: Ev[] = [];
  s.receipts.forEach(r => r.lines.forEach(l => ev.push({
    date: r.receivedDate, order: 0, key: stockKey(l.itemId, l.brand), seq: r.id, kind: 'in', qty: l.qty, price: l.price, itemId: l.itemId, brand: l.brand,
    ref: [r.grnNo, r.invoiceNo].filter(Boolean).join(' · '),
  })));
  s.stock.forEach(m => {
    const key = stockKey(m.itemId, m.brand);
    if (m.type === 'ADJUST' && m.qty > 0) ev.push({ date: m.date, order: 0, key, seq: m.id, kind: 'in', qty: m.qty, price: m.price || 0, auto: !m.price, itemId: m.itemId, brand: m.brand, ref: m.note || 'Adjustment' });
    else ev.push({ date: m.date, order: 1, key, seq: m.id, kind: 'out', qty: Math.abs(m.qty), price: 0, ref: '', id: m.id, itemId: m.itemId, brand: m.brand });
  });
  ev.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order || a.seq.localeCompare(b.seq));

  const batches: Record<string, FifoBatch[]> = {};
  // Stock from history that is not loaded (see "Load full history") is the oldest batch, cost unknown
  Object.entries(s.stockBase).forEach(([k, q]) => { if (q > 0) batches[k] = [{ date: '', ref: 'Older history (not loaded)', qty: q, remaining: q, price: 0, unknownCost: true }]; });
  const cost: Record<string, number> = {};
  const lastBought: Record<string, number> = {};
  for (const e of ev) {
    const q = (batches[e.key] ??= []);
    if (e.kind === 'in') {
      let price = e.price, unknownCost = false;
      if (e.auto) { const p = lastBought[e.key] ?? listPrice(s, e.itemId, e.brand); if (p === undefined) unknownCost = true; else price = p; }
      else if (e.price > 0) lastBought[e.key] = e.price;
      q.push({ date: e.date, ref: e.auto && !unknownCost ? `${e.ref} (cost taken automatically)` : e.ref, qty: e.qty, remaining: e.qty, price, unknownCost: unknownCost || undefined });
      continue;
    }
    let need = e.qty, c = 0;
    for (const b of q) {
      if (need <= 0) break;
      const take = Math.min(b.remaining, need);
      b.remaining = q6(b.remaining - take); need = q6(need - take); c += take * b.price;
    }
    cost[e.id!] = round2(c);
  }
  return { batches, cost };
});

/** What issuing `qty` right now would take from the oldest batches (read-only preview; nothing is changed). */
export function fifoPreview(f: FifoResult, itemId: string, brand: string, qty: number): { parts: { qty: number; price: number; ref: string }[]; cost: number; short: number } {
  const parts: { qty: number; price: number; ref: string }[] = [];
  let need = qty, cost = 0;
  for (const b of f.batches[stockKey(itemId, brand)] ?? []) {
    if (need <= 0) break;
    const take = Math.min(b.remaining, need);
    if (take <= 0) continue;
    parts.push({ qty: take, price: b.price, ref: b.ref || (b.date ? fmtShort(b.date) : '') }); cost += take * b.price; need = q6(need - take);
  }
  return { parts, cost: round2(cost), short: need };
}
const fmtShort = (d: string) => showDate(d);

const keyCache = new WeakMap<FifoResult, Map<string, string[]>>();
/** item|brand keys of one item that have batches. */
export function fifoKeys(f: FifoResult, itemId: string): string[] {
  let m = keyCache.get(f);
  if (!m) { m = new Map(); for (const k of Object.keys(f.batches)) { const id = k.slice(0, k.indexOf('|')); const l = m.get(id); if (l) l.push(k); else m.set(id, [k]); } keyCache.set(f, m); }
  return m.get(itemId) ?? [];
}

/** FIFO value of what is on the shelf for one item (all brands, or one brand). */
export function fifoValue(f: FifoResult, itemId: string, brand?: string): { qty: number; value: number; unknown: boolean } {
  let qty = 0, value = 0, unknown = false;
  for (const k of brand === undefined ? fifoKeys(f, itemId) : [stockKey(itemId, brand)]) {
    for (const b of f.batches[k] ?? []) { qty += b.remaining; value += b.remaining * b.price; if (b.unknownCost && b.remaining > 0) unknown = true; }
  }
  return { qty: q6(qty), value: round2(value), unknown };
}

// ---------------------------------------------------------------- pending from vendors / payment status
/** Value (before tax) of what the vendor still has to deliver on this PO. */
export const pendingValue = (s: AppState, po: PurchaseOrder) => round2(po.lines.reduce((a, l) => a + pendingQty(s, po, l) * l.price, 0));

/** Where the money for this PO stands, in plain words. */
export function payStatus(s: AppState, po: PurchaseOrder): { label: string; tone: 'ok' | 'bad' | 'mut' } {
  const billed = receivedValue(s, po.id), paid = paidTotal(s, po.id);
  if (billed === 0) return paid > 0 ? { label: 'Advance paid', tone: 'ok' } : { label: 'Nothing billed', tone: 'mut' };
  if (outstanding(s, po.id) === 0) return { label: 'Paid', tone: 'ok' };
  return paid > 0 ? { label: 'Part paid', tone: 'bad' } : { label: 'Unpaid', tone: 'bad' };
}

/** Everything about one vendor's money and deliveries. */
export function vendorAccount(s: AppState, vendorId: string) {
  const rs = s.receipts.filter(r => r.vendorId === vendorId);
  const rid = new Set(rs.map(r => r.id));
  const pos = s.pos.filter(p => p.vendorId === vendorId);
  const pid = new Set(pos.map(p => p.id));
  const billed = round2(rs.reduce((a, r) => a + r.grandTotal, 0));
  const paid = round2(s.payments.filter(p => (p.receiptId ? rid.has(p.receiptId) : pid.has(p.poId ?? ''))).reduce((a, p) => a + p.amount, 0));
  return {
    billed, paid, toPay: Math.max(0, round2(billed - paid)), advanceHeld: Math.max(0, round2(paid - billed)),
    pendingDelivery: round2(pos.filter(p => isOpenPO(s, p)).reduce((a, p) => a + pendingValue(s, p), 0)),
  };
}

const orderIndex = perState(s => {
  const m = new Map<string, number>();
  s.pos.filter(p => isOpenPO(s, p)).forEach(p => p.lines.forEach(l => {
    const q = pendingQty(s, p, l), k = stockKey(l.itemId, l.brand);
    m.set(k, (m.get(k) ?? 0) + q); m.set(l.itemId, (m.get(l.itemId) ?? 0) + q);
  }));
  return m;
});
/** Quantity ordered on open POs and not yet received (item, optionally one brand). */
export const onOrder = (s: AppState, itemId: string, brand?: string): number => q6(orderIndex(s).get(brand === undefined ? itemId : stockKey(itemId, brand)) ?? 0);

const plannedIndex = perState(s => {
  const m = new Map<string, number>();
  s.pos.filter(p => p.status === 'Draft' || p.status === 'Approved' || p.status.startsWith('Pending')).forEach(p => p.lines.forEach(l => m.set(l.itemId, (m.get(l.itemId) ?? 0) + pendingQty(s, p, l))));
  return m;
});
/** Quantity on POs that are written but not sent yet, so nobody orders the same thing twice. */
export const planned = (s: AppState, itemId: string): number => q6(plannedIndex(s).get(itemId) ?? 0);
/** What to order now, less everything already on a PO. */
export const orderNow = (s: AppState, item: Item) => suggestOrder(s, item, onOrder(s, item.id) + planned(s, item.id));

/** Tax % of an item (set by the Admin in the Items tab; blank = standard rate). */
export const itemTax = (s: AppState, itemId: string) => itemTaxRate(itemOf(s, itemId)?.tax, cfg.taxRates);
