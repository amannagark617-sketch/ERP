import { barcodeClash } from './scan';
import { useSyncExternalStore } from 'react';
import { AppState, HistoryEntry, Item, PoLine, PurchaseOrder, ReceiptLine, RoleInfo, User, Vendor } from './types';
import { Flat, Op, diff, emptyFlat, flatten, landed, likeness, nest } from './model';
import type { FifoBase } from './shared/fifo';
import { Applied, ApiError, api, isConnected } from './api';
import { applyConfig, cfg } from './config';
import { advanceAvailable, approvalRoute, computeReceipt, dueDateFor, hasStockEntries, itemOf, itemTax, lineName, maxReceive, pendingQty, poValue, receiptBalance, receiptPaid, sameLine, stockOnHand, vendorOf } from './domain';
import { normBrand } from './shared/keys';
import { parsePack, q6, snapTo } from './shared/pack';
import { UploadFile, fileToUpload, inr, num, round2, today, uid } from './utils';
import { DATA_TABLES } from './shared/schema';
import { ImportPlan, ImportRow, patchOf } from './importItems';

// ------------------------------------------------------------------ session + snapshot
export type Phase = 'boot' | 'setup' | 'login' | 'ready';
export interface Snap {
  phase: Phase;
  user: User | null;
  roles: RoleInfo[];
  state: AppState;
  busy: number;      // saves in flight
  syncedAt: number;
  error: string;
  /** older settled records are not loaded; "Show older" fetches them */
  partial: boolean;
  cutoff: string;
  /** version of the pasted Code.gs (0 = older than version numbers) */
  server: number;
  issues: string[];
}

const SESSION_KEY = 'littlenap-session';
let token = '';
let lastStamp = '';
/** until when the full history stays loaded: it is heavy, so it is not fetched again and again */
let allUntil = 0;
const loadAll = () => Date.now() < allUntil;
let stockBase: Record<string, number> = {}, fifoBase: Record<string, FifoBase> | undefined;
let flat: Flat = emptyFlat();
let snap: Snap = { phase: 'boot', user: null, roles: [], state: nest(flat), busy: 0, syncedAt: 0, error: '', partial: false, cutoff: '', server: 0, issues: [] };
const listeners = new Set<() => void>();

function set(patch: Partial<Snap>) { snap = { ...snap, ...patch }; listeners.forEach(l => l()); }
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export const useSnap = () => useSyncExternalStore(subscribe, () => snap);
export const useStore = (): AppState => useSyncExternalStore(subscribe, () => snap.state);
export const useAuth = () => {
  const s = useSnap();
  return {
    user: s.user, role: s.user?.role ?? '',
    can: (perm: string) => !!s.user?.permissions.includes(perm),
    /** does this role's menu include the screen? (Roles tab: "Screens this role sees") */
    sees: (screen: string) => !!s.user?.screens.includes(screen),
  };
};
export const currentToken = () => token;
/** What the app shows right now (for the tests). */
export const peek = () => snap;

const store = {
  get: () => { try { return sessionStorage.getItem(SESSION_KEY) || localStorage.getItem(SESSION_KEY); } catch { return null; } },
  /** `keep` = stay signed in on this device (own phone / own computer); otherwise closing the tab signs out */
  put: (v: string, keep: boolean) => { try { (keep ? localStorage : sessionStorage).setItem(SESSION_KEY, v); } catch { /* ignore */ } },
  del: () => { try { sessionStorage.removeItem(SESSION_KEY); localStorage.removeItem(SESSION_KEY); } catch { /* ignore */ } },
};
const LAST_KEY = 'littlenap-last-login';
/** The Login ID typed last on this device (never the password). */
export const lastLogin = {
  get: () => { try { return localStorage.getItem(LAST_KEY) || ''; } catch { return ''; } },
  set: (v: string) => { try { localStorage.setItem(LAST_KEY, v); } catch { /* ignore */ } },
};

function applyBoot(b: Awaited<ReturnType<typeof api.bootstrap>>) {
  const f = emptyFlat();
  for (const k of DATA_TABLES) f[k] = b.data[k] ?? [];
  flat = f;
  stockBase = b.stockBase || {}; fifoBase = b.fifoBase;
  lastStamp = b.stamp;
  applyConfig(b.config.settings, b.config.approvers);
  cfg.admin = b.user.permissions.includes('master.manage');
  set({ user: b.user, roles: b.config.roles, state: nest(flat, stockBase, fifoBase), syncedAt: Date.now(), phase: 'ready', error: '', partial: b.partial, cutoff: b.cutoff, server: b.server ?? 0, issues: b.issues ?? [] });
}

export async function init() {
  if (!isConnected()) return set({ phase: 'setup' });
  const saved = store.get();
  if (saved) {
    token = saved;
    try { return applyBoot(await api.bootstrap(token, loadAll())); } catch (e) {
      if (e instanceof ApiError && e.code !== 'AUTH') { set({ phase: 'login', error: e.message }); return; }
      token = ''; store.del();
    }
  }
  set({ phase: 'login' });
}

export async function login(loginId: string, password: string, keep = false) {
  const r = await api.login(loginId.trim(), password);
  token = r.token;
  store.put(token, keep);
  lastLogin.set(loginId.trim());
  applyBoot(r.boot ?? await api.bootstrap(token, loadAll())); // an older Code.gs does not send the data along
}
/** Try again with the session we already have (after the internet was gone). */
export const hasSession = () => !!store.get();
export const retry = () => { set({ phase: 'boot', error: '' }); return init(); };

export async function logout() {
  if (token) await api.logout(token);
  token = ''; store.del(); flat = emptyFlat(); allUntil = 0; lost = null;
  set({ phase: isConnected() ? 'login' : 'setup', user: null, state: nest(flat), error: '' });
}

export const goSetup = () => set({ phase: 'setup' });
export const goLogin = () => set({ phase: 'login' });

/** Re-read everything from the Sheet. */
export async function reload() {
  if (!token) return;
  try { applyBoot(await api.bootstrap(token, loadAll())); } catch (e) {
    if (e instanceof ApiError && e.code === 'AUTH') { token = ''; store.del(); set({ phase: 'login', user: null, error: (e as Error).message }); return; }
    throw e;
  }
}

export async function loadFullHistory() { allUntil = Date.now() + 15 * 60_000; await reload(); }

// Cheap check for news every 30 s: only reloads when the spreadsheet actually changed.
setInterval(async () => {
  if (snap.phase !== 'ready' || snap.busy > 0 || (typeof document !== 'undefined' && document.hidden)) return;
  try {
    const { stamp } = await api.stamp(token);
    if (stamp !== lastStamp && snap.busy === 0) await reload();
  } catch (e) { if (e instanceof ApiError && e.code === 'AUTH') { token = ''; store.del(); set({ phase: 'login', user: null, error: 'You were signed out because the app was not used for a while. Please sign in again.' }); } /* offline: the next action will say so */ }
}, 30_000);

export const fetchHistory = async (ref: string): Promise<HistoryEntry[]> => (await api.history(token, ref)).entries;

// ------------------------------------------------------------------ saving
let chain: Promise<unknown> = Promise.resolve();
/** A save whose answer never came. If the same thing is saved again, the very same request goes out, so it cannot be booked twice. */
let lost: { like: string; ops: Op[]; note: string; rid: string; at: number } | null = null;
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Send one save; a dropped connection is tried again by itself (the server knows the request by its number). */
async function send(name: string, ops: Op[], note: string, rid: string): Promise<Applied> {
  for (let i = 0; ; i++) {
    try { return await api.commit(token, name, ops, note, rid); } catch (e) {
      const again = e instanceof ApiError && e.code === 'NETWORK' && snap.server >= 6 && i < 2 && !(typeof navigator !== 'undefined' && navigator.onLine === false);
      if (!again) throw e;
      await wait(i ? 4000 : 1500);
    }
  }
}

/** Show a change at once, send it to the Sheet, and take it back when it could not be saved. */
function mutate(name: string, note: string | (() => string), fn: (draft: AppState) => void): Promise<void> {
  const run = async () => {
    const draft = structuredClone(snap.state);
    fn(draft); // business-rule errors are thrown here, before anything is sent
    const next = flatten(draft);
    let ops = diff(flatten(snap.state), next, snap.server < 6);
    if (!ops.length) return;
    let text = typeof note === 'function' ? note() : note, rid = uid() + uid();
    const like = likeness(name, ops, flat), before = flat;
    const repeated = !!lost && lost.like === like && Date.now() - lost.at < 30 * 60_000;
    if (repeated) ({ ops, note: text, rid } = lost!); // the same change once more
    flat = next;
    set({ state: nest(flat, stockBase, fifoBase), busy: snap.busy + 1 });
    try {
      const res = await send(name, ops, text, rid);
      lost = null;
      if (res.reload) { set({ busy: snap.busy - 1 }); await reload(); return; }
      if (repeated) { // it went out with the IDs of the first try
        const sent = new Set(ops.filter(o => o.t === 'upsert').map(o => o.table + o.row.id));
        for (const o of diff(before, next)) if (o.t === 'upsert' && !before[o.table].some(r => r.id === o.row.id) && !sent.has(o.table + o.row.id)) flat[o.table] = flat[o.table].filter(r => r.id !== o.row.id);
      }
      for (const { table, row } of res.applied) {
        const rows = (flat as any)[table] as any[];
        const i = rows.findIndex(r => r.id === row.id);
        if (i >= 0) rows[i] = row; else rows.push(row);
      }
      for (const { table, id } of res.deleted) (flat as any)[table] = (flat as any)[table].filter((r: any) => r.id !== id);
      lastStamp = res.stamp;
      set({ state: nest(flat, stockBase, fifoBase), busy: snap.busy - 1, syncedAt: Date.now() });
    } catch (e) {
      const offline = e instanceof ApiError && e.code === 'NETWORK';
      if (offline) lost = { like, ops, note: text, rid, at: Date.now() };
      flat = before; // never leave something on the screen that is not in the Sheet
      set({ state: nest(flat, stockBase, fifoBase), busy: snap.busy - 1 });
      const fresh = await reload().then(() => true, () => false);
      if (offline && fresh && landed(ops, flat)) { lost = null; return; } // it was saved; only the answer got lost
      if (offline) throw new ApiError('NOT saved: no connection. Your entry is still here. Check the internet and press the button again.', 'NETWORK');
      throw e;
    }
  };
  const p = chain.then(run);
  chain = p.catch(() => undefined);
  return p;
}

// ------------------------------------------------------------------ files (Google Drive)
export async function uploadFile(file: File | undefined, folder: string): Promise<string | undefined> {
  if (!file) return undefined;
  const f: UploadFile = await fileToUpload(file);
  return (await api.upload(token, folder, f)).fileId;
}
export async function fetchFile(id: string) { return api.file(token, id); }

// ------------------------------------------------------------------ workflow actions
const me = () => snap.user!;
const findPO = (s: AppState, id: string) => {
  const po = s.pos.find(p => p.id === id);
  if (!po) throw new Error('PO not found');
  return po;
};
const PENDING = (role: string) => 'Pending ' + role;

/** Move a PO into approval using the route from the Roles tab. */
function startApproval(po: PurchaseOrder) {
  po.route = approvalRoute(po);
  po.step = 0;
  if (po.route.length) po.status = PENDING(po.route[0]);
  else { po.status = 'Approved'; po.advanceStatus = po.advanceRequired ? 'Requested' : 'Not Required'; }
}

export interface PoInput {
  id?: string;
  vendorId: string;
  lines: PoLine[];
  terms: string;
  advanceRequired: boolean;
  advanceAmount: number;
  expectedDate: string;
}

/** Rows sent per save (the server accepts at most 300). */
const CHUNK = 250;

export const actions = {
  /** Create or edit a PO. Prices always come from the vendor's price list. */
  savePO(input: PoInput, submit: boolean, newId = uid()): Promise<string> {
    const id = input.id ?? newId;
    const note = (input.id ? 'PO edited' : 'Draft created') + (submit ? ' and submitted for approval' : '');
    return mutate('po.save', note, s => {
      const vendor = vendorOf(s, input.vendorId);
      if (!vendor) throw new Error('Select a vendor');
      const lines = input.lines.filter(l => l.qty > 0).map(l => {
        const brand = normBrand(l.brand);
        const vi = vendor.items.find(i => sameLine(i, { itemId: l.itemId, brand }));
        if (!vi) throw new Error('This item / brand is not on the vendor\'s price list');
        const old = s.pos.find(p => p.id === id)?.lines.find(x => sameLine(x, { itemId: l.itemId, brand }));
        return { ...(old ?? {}), itemId: l.itemId, brand: vi.brand ? vi.brand : brand, qty: l.qty, price: vi.price }; // always the vendor's price of today; nobody types it
      });
      if (!lines.length) throw new Error('Add at least one item with a quantity');
      if (input.advanceRequired && !(input.advanceAmount > 0)) throw new Error('Enter the advance amount');
      if (input.advanceRequired && input.advanceAmount > round2(lines.reduce((a, l) => a + l.qty * l.price * (1 + itemTax(s, l.itemId) / 100), 0)) + 1) throw new Error('The advance is more than the PO is worth');
      let po = s.pos.find(p => p.id === id);
      if (po) {
        if (po.status !== 'Draft' && po.status !== 'Rejected') throw new Error('This PO can no longer be edited');
        po.lines = lines;
      } else {
        po = {
          id, poNo: '', date: today(), vendorId: input.vendorId, lines, terms: '', advanceRequired: false, advanceAmount: 0,
          expectedDate: input.expectedDate, status: 'Draft', advanceStatus: 'Not Required', route: [], step: 0,
          createdBy: me().name, department: me().department,
        };
        s.pos.push(po);
      }
      po.terms = input.terms;
      po.advanceRequired = input.advanceRequired;
      po.advanceAmount = input.advanceRequired ? input.advanceAmount : 0;
      po.expectedDate = input.expectedDate;
      if (submit) startApproval(po);
    }).then(() => id);
  },

  submitPO: (id: string) => mutate('po.submit', 'Submitted for approval', s => startApproval(findPO(s, id))),

  approve: (id: string, remark: string) => mutate('po.approve', 'Approved' + (remark ? ` – ${remark}` : ''), s => {
    const po = findPO(s, id);
    if (po.status !== PENDING(me().role)) throw new Error('This PO is not waiting for your approval');
    po.step += 1;
    po.status = po.step < po.route.length ? PENDING(po.route[po.step]) : 'Approved';
    if (po.status === 'Approved') po.advanceStatus = po.advanceRequired ? 'Requested' : 'Not Required';
  }),

  reject: (id: string, remark: string) => mutate('po.reject', 'Not approved' + (remark ? ` – ${remark}` : ''), s => {
    const po = findPO(s, id);
    if (po.status !== PENDING(me().role)) throw new Error('This PO is not waiting for your approval');
    po.status = 'Rejected';
  }),

  payAdvance: (id: string, amount: number, date: string, fully: boolean, screenshot?: string) =>
    mutate('advance.pay', `${fully ? 'Fully Paid' : 'Advance Paid'}: ${amount}`, s => {
      const po = findPO(s, id);
      if (po.advanceStatus !== 'Requested') throw new Error('No advance is pending for this PO');
      if (!(amount > 0)) throw new Error('Enter the amount paid');
      if (amount > po.advanceAmount + 0.005) throw new Error(`The approved advance is ${inr(po.advanceAmount)}`);
      s.payments.push({ id: uid(), poId: id, kind: 'advance', amount: round2(amount), date, screenshot });
      po.advanceStatus = fully ? 'Fully Paid' : 'Advance Paid';
    }),

  sendToVendor: (id: string, via: 'Email' | 'WhatsApp', poFile?: string) => mutate('po.send', `Sent to vendor via ${via}`, s => {
    const po = findPO(s, id);
    const v = vendorOf(s, po.vendorId)!;
    if (po.status !== 'Approved') throw new Error('PO is not approved');
    if (po.advanceStatus === 'Requested') throw new Error('Advance has not been paid yet');
    po.status = 'Sent to Vendor';
    po.sentVia = via;
    po.sentTo = via === 'Email' ? v.email : v.whatsapp;
    if (poFile) po.poFile = poFile;
  }),

  /** The rest will not come: nothing more is expected, and the items can be ordered elsewhere. */
  closePO: (id: string, why: string) => mutate('po.close', `Closed, the rest will not come${why ? ` – ${why}` : ''}`, s => {
    const po = findPO(s, id);
    if (po.status !== 'Sent to Vendor' && po.status !== 'Approved') throw new Error('Only an approved PO can be closed');
    po.status = 'Closed';
    if (po.advanceStatus === 'Requested') po.advanceStatus = 'Not Required';
  }),

  /** Goods receipt = stock in. */
  createReceipt: (input: {
    poId: string; invoiceNo: string; invoiceDate: string; receivedDate: string; invoiceTotal: number; invoiceFile?: string;
    lines: { itemId: string; brand: string; qty: number; taxRate: number }[];
  }) => {
    let note = `Goods received, invoice ${input.invoiceNo.trim()}`;
    return mutate('receipt.create', () => note, s => {
      const po = findPO(s, input.poId);
      if (po.status === 'Approved') { // goods arrived before Purchase marked it sent: receiving counts as sent
        po.status = 'Sent to Vendor'; po.sentVia = 'Received directly'; po.sentTo = 'Factory';
        note += ' (PO was not marked as sent – received directly)';
        if (po.advanceStatus === 'Requested') po.advanceStatus = 'Not Required'; // the bill is paid in full instead
      } else if (po.status !== 'Sent to Vendor') throw new Error('PO is not approved yet');
      const invNo = input.invoiceNo.trim();
      if (!invNo) throw new Error('Enter the invoice number');
      if (s.receipts.some(r => r.type === 'Invoice' && r.invoiceNo.toLowerCase() === invNo.toLowerCase() && r.vendorId === po.vendorId)) {
        throw new Error('This invoice number is already booked for this vendor');
      }
      const picked = input.lines.filter(l => l.qty > 0);
      if (!picked.length) throw new Error('Select the items received');
      const lines: ReceiptLine[] = [];
      for (const l of picked) {
        const pl = po.lines.find(x => sameLine(x, l));
        if (!pl) throw new Error('This item / brand is not on the PO');
        const max = maxReceive(s, po, pl);
        if (l.qty > max + 1e-6) throw new Error(`${lineName(s, pl)}: at most ${num(max)} can be received. For more, ask the Admin.`);
        if (l.qty > pendingQty(s, po, pl) + 1e-6) note += `; ${num(q6(l.qty - pendingQty(s, po, pl)))} extra ${lineName(s, pl)}`;
        lines.push({ itemId: l.itemId, brand: pl.brand, qty: l.qty, price: pl.price, taxRate: l.taxRate });
      }
      const t = computeReceipt(lines);
      if (Math.abs(t.grandTotal - input.invoiceTotal) > cfg.tolerance) throw new Error('Grand total does not match the invoice total');
      const adjusted = Math.min(t.grandTotal, advanceAvailable(s, po.id));
      s.receipts.push({
        id: uid(), grnNo: '', type: 'Invoice', poId: po.id, vendorId: po.vendorId, invoiceNo: invNo, invoiceDate: input.invoiceDate,
        receivedDate: input.receivedDate, lines, ...t, advanceAdjusted: round2(adjusted), payable: round2(t.grandTotal - adjusted),
        dueDate: dueDateFor(vendorOf(s, po.vendorId), input.invoiceDate), accepted: false, acceptedDate: '',
        invoiceFile: input.invoiceFile ?? '', createdBy: me().name,
      });
    });
  },

  /** Goods went back, or the receipt was typed wrong: the quantities that really stayed. Stock and the amount to pay go down together. */
  correctReceipt: (receiptId: string, keep: { itemId: string; brand: string; qty: number }[], why: string) => {
    let note = '';
    return mutate('receipt.correct', () => note, s => {
      const r = s.receipts.find(x => x.id === receiptId)!;
      if (!why.trim()) throw new Error('Give a reason');
      const changes: string[] = [];
      for (const l of r.lines) {
        const k = keep.find(x => sameLine(x, l));
        if (!k || k.qty === l.qty) continue;
        if (!(k.qty >= 0) || k.qty > l.qty) throw new Error('A receipt can only be made smaller. If more arrived, receive it as a new delivery.');
        const have = stockOnHand(snap.state, l.itemId, l.brand);
        if (l.qty - k.qty > have + 1e-6) throw new Error(`Only ${num(have)} of ${lineName(s, l)} still in stock. The rest was already issued.`);
        changes.push(`${lineName(s, l)} ${num(l.qty)} → ${num(k.qty)}`);
        l.qty = k.qty;
      }
      if (!changes.length) throw new Error('Change at least one quantity');
      const none = r.lines.every(l => !l.qty), t = computeReceipt(r.lines), other = none ? 0 : r.other || 0, grand = round2(t.grandTotal + other);
      const adj = Math.min(r.advanceAdjusted, grand);
      Object.assign(r, { ...t, other, grandTotal: grand, advanceAdjusted: adj, payable: round2(grand - adj), note: `${why.trim()} (${changes.join(', ')})` });
      if (none) { r.type = 'Cancelled'; r.accepted = true; }
      if (receiptPaid(s, r) > r.payable + 0.01) throw new Error('This bill is already paid. Settle the money with the vendor and take the goods out under Stock → Issue (“Returned to vendor”).');
      note = `${none ? 'Receipt cancelled' : 'Receipt corrected'} (${r.invoiceNo}): ${changes.join(', ')} – ${why.trim()}`;
    });
  },

  /** `billTotal` = the total printed on the vendor's bill; what is over the goods and tax is freight / other charges. */
  acceptInvoice: (receiptId: string, billTotal?: number) => mutate('invoice.accept', 'Invoice accepted', s => {
    const r = s.receipts.find(x => x.id === receiptId)!;
    if (billTotal !== undefined) {
      if (!(billTotal > 0)) throw new Error('Enter the total of the bill');
      r.other = round2(billTotal - r.subtotal - r.taxTotal); r.grandTotal = round2(billTotal);
    }
    r.advanceAdjusted = Math.min(round2(advanceAvailable(s, r.poId) + r.advanceAdjusted), r.grandTotal); // advance still held pays first, freight included
    r.payable = round2(r.grandTotal - r.advanceAdjusted);
    r.accepted = true;
    r.acceptedDate = today();
  }),

  payInvoice: (receiptId: string, amount: number, date: string, screenshot?: string) =>
    mutate('payment.make', `Paid ${amount} against invoice`, s => {
      const r = s.receipts.find(x => x.id === receiptId)!;
      if (!r.accepted) throw new Error('Accept the invoice before paying');
      if (!(amount > 0) || amount > receiptBalance(s, r) + 0.005) throw new Error('Amount must be between 0 and the balance');
      s.payments.push({ id: uid(), poId: r.poId, receiptId, kind: 'invoice', amount: round2(amount), date, screenshot });
    }),

  /** An old pending balance (bill from before the app) - payable like any invoice. */
  addOpening: (vendorId: string, ref: string, amount: number, dueDate: string) => mutate('opening.add', () => 'Old balance added', s => {
    if (!vendorOf(s, vendorId)) throw new Error('Select a vendor');
    if (!ref.trim()) throw new Error('Enter a reference');
    if (!(amount > 0)) throw new Error('Enter the amount');
    s.receipts.push({
      id: uid(), grnNo: '', type: 'Opening', poId: '', vendorId, invoiceNo: ref.trim(), invoiceDate: today(), receivedDate: today(), lines: [],
      subtotal: amount, taxTotal: 0, grandTotal: amount, advanceAdjusted: 0, payable: amount, dueDate, accepted: true, acceptedDate: today(), createdBy: me().name,
    });
  }),

  // ---- stock out / adjustments
  /** Several scanned items to one department, saved together (all or nothing). */
  issueMany: (lines: { itemId: string; brand: string; qty: number; how?: string }[], toDept: string, date: string, note = '') => mutate('stock.issue', `Issued ${lines.length} item(s) to ${toDept.trim()}`, s => {
    if (!lines.length) throw new Error('Add at least one item');
    if (!toDept.trim()) throw new Error('Enter who the stock is issued to (department / purpose)');
    for (const l of lines) {
      const item = itemOf(s, l.itemId);
      if (!item) throw new Error('Unknown item');
      if (!(l.qty > 0)) throw new Error('Enter the quantity');
      const have = stockOnHand(s, l.itemId, l.brand);
      const qty = snapTo(l.qty, have);
      if (qty > have) throw new Error(`Only ${num(have)} ${item.unit} of ${lineName(s, l)} in stock`);
      s.stock.push({ id: uid(), date, itemId: l.itemId, brand: normBrand(l.brand), type: 'OUT', qty, toDept: toDept.trim(), note: [note.trim(), l.how].filter(Boolean).join(' · ') });
    }
  }),
  /** Material that comes back from production. It returns at the cost it went out with. */
  returnStock: (l: { itemId: string; brand: string; qty: number }, from: string, note: string, date: string) => mutate('stock.return', `Returned from ${from.trim()}: ${num(l.qty)}`, s => {
    if (!itemOf(s, l.itemId)) throw new Error('Select an item');
    if (!(l.qty > 0)) throw new Error('Enter the quantity');
    if (!from.trim()) throw new Error('Enter where it came back from');
    s.stock.push({ id: uid(), date, itemId: l.itemId, brand: normBrand(l.brand), type: 'ADJUST', qty: q6(l.qty), toDept: from.trim(), note: note.trim() || 'Returned' });
  }),
  /** A physical count: only the differences are booked. `book` = what the system showed when the figure was typed, so an issue made meanwhile is not undone. */
  countStock: async (rows: { itemId: string; brand: string; book: number; counted: number }[], date: string, onSaved?: (part: { itemId: string; brand: string }[]) => void) => {
    const diffs = rows.filter(r => q6(r.counted - r.book) !== 0);
    if (!diffs.length) throw new Error('Every counted quantity matches the system – nothing to correct');
    if (diffs.some(r => !(r.counted >= 0))) throw new Error('A counted quantity cannot be negative');
    for (let i = 0; i < diffs.length; i += CHUNK) {
      const part = diffs.slice(i, i + CHUNK);
      await mutate('stock.adjust', `Stock count: ${part.length} difference(s) corrected`, s => part.forEach(r => s.stock.push({
        id: uid(), date, itemId: r.itemId, brand: normBrand(r.brand), type: 'ADJUST', qty: q6(r.counted - r.book), toDept: '', note: `Stock count: system ${num(r.book)}, counted ${num(r.counted)}`,
      })));
      onSaved?.(part); // these lines are booked: a retry after a lost connection must not book them again
    }
    return diffs.length;
  },
  /** Add / update many items from a pasted list, then their opening stock. */
  importItems: async (plan: ImportPlan, date: string, onProgress?: (text: string) => void) => {
    const ids = new Map<ImportRow, string>();
    const jobs: { row: ImportRow; item?: Item }[] = [...plan.add.map(row => ({ row })), ...plan.change];
    for (let i = 0; i < jobs.length; i += CHUNK) {
      onProgress?.(`Saving items ${i + 1}–${Math.min(jobs.length, i + CHUNK)} of ${jobs.length}…`);
      const part = jobs.slice(i, i + CHUNK);
      await mutate('master.manage', `Item list imported (${part.length})`, s => part.forEach(({ row, item }) => {
        if (item) { Object.assign(s.items.find(x => x.id === item.id)!, patchOf(row, item)); return; }
        const id = uid(); ids.set(row, id);
        s.items.push({ id, unit: 'pcs', category: '', minStock: 0, tax: '', barcode: '', code: '', group: '', pack: '', dailyUse: 0, leadDays: 0, safety: 0, active: true, ...patchOf(row), name: row.name });
      }));
    }
    const open = plan.opening;
    for (let i = 0; i < open.length; i += CHUNK) {
      onProgress?.(`Saving opening stock ${i + 1}–${Math.min(open.length, i + CHUNK)} of ${open.length}…`);
      const part = open.slice(i, i + CHUNK);
      await mutate('stock.adjust', `Opening stock imported (${part.length})`, s => part.forEach(({ row, item }) => s.stock.push({
        id: uid(), date, itemId: item?.id ?? ids.get(row) ?? s.items.find(x => x.name.toLowerCase() === row.name.toLowerCase())!.id, brand: normBrand(row.brand), type: 'ADJUST', qty: row.qty!, toDept: '', note: 'Opening stock', price: row.price || 0,
      })));
    }
  },
  adjustStock: (itemId: string, brand: string, qty: number, note: string, date: string) => mutate('stock.adjust', `Stock adjusted by ${qty}`, s => {
    if (!itemOf(s, itemId)) throw new Error('Select an item');
    if (!qty) throw new Error('Enter the quantity (use a minus sign to reduce stock)');
    if (!note.trim()) throw new Error('Give a reason for the adjustment');
    s.stock.push({ id: uid(), date, itemId, brand: normBrand(brand), type: 'ADJUST', qty: qty < 0 ? -snapTo(-qty, stockOnHand(s, itemId, brand)) : qty, toDept: '', note: note.trim() });
  }),

  // ---- price queries (on PO lines)
  raiseQuery: (poId: string, line0: { itemId: string; brand: string }, noteText: string) => mutate('query.raise', 'Price query raised to Admin: ' + noteText, s => {
    const line = findPO(s, poId).lines.find(l => sameLine(l, line0));
    if (!line) throw new Error('Item is not on this PO');
    line.queryNote = noteText;
    line.queryStatus = 'Open';
  }),
  resolveQuery: (poId: string, line0: { itemId: string; brand: string }) => mutate('master.manage', 'Price query resolved by Admin', s => {
    const line = findPO(s, poId).lines.find(l => sameLine(l, line0));
    if (line) line.queryStatus = 'Resolved';
  }),

  // ---- Master data (Admin)
  saveItem: (it: Partial<Item> & { name: string }) => mutate('master.manage', '', s => {
    if (!it.name.trim()) throw new Error('Enter the item name');
    if (s.items.some(x => x.id !== it.id && x.name.trim().toLowerCase() === it.name.trim().toLowerCase())) throw new Error('An item with this name already exists');
    if (it.pack?.trim() && !parsePack(it.pack, it.unit || 'pcs')) throw new Error(`Pack size “${it.pack}” is not understood. Write it like “1 roll = 25 ${it.unit || 'pcs'}”.`);
    const code = it.code?.trim().toLowerCase();
    const twin = code && s.items.find(x => x.id !== it.id && x.code?.trim().toLowerCase() === code);
    if (twin) throw new Error(`Item code ${it.code} is already used for ${twin.name}`);
    const clash = barcodeClash(s, it.id, it.barcode);
    if (clash) throw new Error(`Barcode ${clash.code} is already used for ${clash.name}`);
    const cur = it.id && s.items.find(x => x.id === it.id);
    if (cur && it.unit && it.unit.trim().toLowerCase() !== cur.unit.trim().toLowerCase() && hasStockEntries(s, cur.id)) throw new Error(`${cur.name} already has stock in ${cur.unit}, so its unit cannot change. Make a new item instead.`);
    if (cur) Object.assign(cur, it);
    else s.items.push({ id: uid(), name: it.name.trim(), unit: it.unit || 'pcs', category: it.category || '', minStock: it.minStock || 0, tax: it.tax ?? '', barcode: it.barcode ?? '',
      code: it.code?.trim() ?? '', group: it.group?.trim() ?? '', pack: it.pack?.trim() ?? '', dailyUse: it.dailyUse || 0, leadDays: it.leadDays || 0, safety: it.safety || 0, active: true });
  }),
  saveVendor: (v: Omit<Vendor, 'id'> & { id?: string }) => mutate('master.manage', '', s => {
    if (!v.name.trim()) throw new Error('Enter the vendor name');
    if (s.vendors.some(x => x.id !== v.id && x.name.trim().toLowerCase() === v.name.trim().toLowerCase())) throw new Error('A vendor with this name already exists');
    if (v.id) {
      const cur = s.vendors.find(x => x.id === v.id)!;
      const items = v.items.map(i => ({ ...(cur.items.find(c => sameLine(c, i)) ?? {}), itemId: i.itemId, brand: normBrand(i.brand), price: i.price, theirName: (i.theirName ?? '').trim() })); // keep row versions
      Object.assign(cur, v, { items });
    } else s.vendors.push({ ...v, id: uid() } as Vendor);
  }),
  /** Set (or with undefined, remove) one vendor's price for one item in one brand. */
  setPrice: (vendorId: string, itemId: string, brand: string, price: number | undefined, theirs?: string) => mutate('master.manage', '', s => {
    const v = vendorOf(s, vendorId);
    if (!v) throw new Error('Unknown vendor');
    const b = normBrand(brand);
    if (price === undefined) { v.items = v.items.filter(i => !sameLine(i, { itemId, brand: b })); return; }
    if (!(price >= 0)) throw new Error('Enter a valid price');
    const cur = v.items.find(i => sameLine(i, { itemId, brand: b }));
    const name = theirs?.trim(), twin = name && v.items.find(i => i.itemId !== itemId && (i.theirName ?? '').toLowerCase() === name.toLowerCase());
    if (twin) throw new Error(`${v.name} already uses “${name}” for ${itemOf(s, twin.itemId)?.name}`);
    if (cur) { cur.price = price; if (name !== undefined) cur.theirName = name; } else v.items.push({ itemId, brand: b, price, theirName: name ?? '' });
  }),
};

export const poTotal = poValue;
