/**
 * Server logic. Runs inside Google Apps Script (bundled into apps-script/Code.gs)
 * and unchanged in the tests (with an in-memory Host). The environment is injected through `Host`.
 */
import { parsePack, q6 } from './pack';
import { FifoBase, fifoEvent, runFifo } from './fifo';
import { DATA_TABLES, Dress, TABLES, TableKey, allCols, def, dressOf, fromSheet, toSheet } from './schema';
import { parseDateTime, showDate, showDateTime } from './dates';
import { itemTaxRate, parseRates } from './keys';
import { sha256 } from './sha256';
import { configSeed } from './seed';
import { approversOf, routeFor } from './approval';
import { SERVER_VERSION } from './version';
import { lineKey, normBrand, sameBrand, stockKey } from './keys';
import { DEFAULT_SCREENS, PREVIOUS_DEFAULT_SCREENS, parseScreens } from './screens';
import { SAMPLE_USER_PREFIX, sampleData, sampleUsers } from './sample';

export interface RowId { header: string; value: string }
export interface Host {
  now(): string;                                   // ISO timestamp
  uuid(): string;
  ensureSheet(name: string, headers: string[], textHeaders: string[], color: string): void;
  read(name: string): Record<string, any>[];       // header → value, plus __row (1-based sheet row index of the data row)
  append(name: string, row: Record<string, any>): number; // returns new row index
  /** `was` = what the ID cell of that row held when it was read. If somebody sorted the tab meanwhile, the row is looked up again. */
  update(name: string, rowIdx: number, row: Record<string, any>, was?: RowId): void;
  remove(name: string, rowIdx: number, was?: RowId): void;
  /** only the rows whose `header` cell equals `value`, without reading the whole tab */
  findRows(name: string, header: string, value: string): Record<string, any>[];
  renameHeader(sheet: string, from: string, to: string): void;  // rename a column header in place (keeps its data)
  withLock<T>(fn: () => T): T;
  cacheGet(key: string): string | null;
  cachePut(key: string, value: string, ttlSeconds: number): void;
  cacheRemove(key: string): void;
  saveFile(folderId: string, subfolder: string, name: string, mime: string, base64: string): { id: string; folderId: string };
  readFile(id: string): { name: string; mime: string; base64: string };
  appendMany(name: string, rows: Record<string, any>[]): number;            // several new rows in one go; returns the first row index
  dress(name: string, cols: Dress[]): void;                                // drop-downs, notes, hidden technical columns
  updateMany(name: string, rows: { idx: number; row: Record<string, any>; was?: RowId }[]): void;
  stamp(): string;                                 // changes whenever the spreadsheet changes (cheap check for "is there news?")
  bumpStamp(): void;
}

export class ApiError extends Error {
  constructor(message: string, public code = 'ERROR') { super(message); }
}

const SESSION_TTL = 6 * 3600;
const MAX_FAILS = 5;
const LOCK_SECONDS = 15 * 60;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const ADMIN_LEVEL = 5; // users at this level or above have every capability (except approving out of turn)

/** What each capability column in the Roles tab allows. */
const CAPS: Record<string, string[]> = {
  cPo: ['po.save', 'po.submit', 'po.send', 'po.close', 'query.raise'],
  cAdvance: ['advance.pay'],
  cReceive: ['receipt.create', 'receipt.correct', 'query.raise'],
  cIssue: ['stock.issue', 'stock.return'],
  cAdjust: ['stock.adjust', 'receipt.correct'],
  cPay: ['invoice.accept', 'payment.make', 'opening.add'],
  cMaster: ['master.manage'],
  cUsers: ['users.manage'],
};

/** Which tables each named action may write, and which of them may change EXISTING rows. */
const ACTIONS: Record<string, { tables: TableKey[]; edit: TableKey[] }> = {
  'po.save': { tables: ['pos', 'poLines'], edit: ['pos', 'poLines'] },
  'po.submit': { tables: ['pos'], edit: ['pos'] },
  'po.approve': { tables: ['pos'], edit: ['pos'] },
  'po.reject': { tables: ['pos'], edit: ['pos'] },
  'po.send': { tables: ['pos'], edit: ['pos'] },
  'advance.pay': { tables: ['pos', 'payments'], edit: ['pos'] },
  'po.close': { tables: ['pos'], edit: ['pos'] },
  'receipt.create': { tables: ['receipts', 'stock', 'pos'], edit: ['pos'] },
  'receipt.correct': { tables: ['receipts', 'stock'], edit: ['receipts', 'stock'] },
  'invoice.accept': { tables: ['receipts'], edit: ['receipts'] },
  'payment.make': { tables: ['payments'], edit: [] },
  'opening.add': { tables: ['receipts'], edit: [] },
  'query.raise': { tables: ['poLines'], edit: ['poLines'] },
  'stock.issue': { tables: ['stock'], edit: [] },
  'stock.return': { tables: ['stock'], edit: [] },
  'stock.adjust': { tables: ['stock'], edit: [] },
  'master.manage': { tables: ['vendors', 'items', 'prices', 'poLines'], edit: ['vendors', 'items', 'prices', 'poLines'] },
};
const DELETABLE: Partial<Record<string, TableKey[]>> = { 'po.save': ['poLines'], 'master.manage': ['prices'] };
const APPLY_ORDER: TableKey[] = ['vendors', 'items', 'prices', 'pos', 'poLines', 'receipts', 'payments', 'stock'];

// ---------------------------------------------------------------- data access
class Db {
  private cache: Partial<Record<TableKey, any[]>> = {};
  /** How to take back what this request has written so far (a save is all or nothing). */
  private undo: (() => void)[] | null = null;
  constructor(private host: Host) {}
  rows(k: TableKey): any[] {
    if (!this.cache[k]) {
      const d = def(k);
      this.cache[k] = this.host.read(d.sheet).map(raw => ({ ...fromSheet(d, raw), __row: raw.__row, __key: String(raw[this.idHeader(k)] ?? '').trim() }));
    }
    return this.cache[k]!;
  }
  private idHeader(k: TableKey) { const d = def(k); return allCols(d).filter(c => c.key === d.id)[0].header; }
  private was(k: TableKey, r: any): RowId { return { header: this.idHeader(k), value: r.__key || '' }; }
  /** Runs the writes; if one of them fails, everything written before it is put back. */
  atomic(fn: () => void) {
    this.undo = [];
    try { fn(); } catch (e) {
      const list = this.undo.reverse(); this.undo = null;
      list.forEach(f => { try { f(); } catch { /* the original error is what matters */ } });
      throw e;
    }
    this.undo = null;
  }
  find(k: TableKey, id: string) { return id ? this.rows(k).find(r => r[def(k).id] === id) : undefined; }
  put(k: TableKey, e: any) {
    const d = def(k);
    const rows = this.rows(k);
    const i = rows.findIndex(r => r[d.id] === e[d.id]);
    if (i >= 0) {
      const old = rows[i], back = toSheet(d, old);
      if (this.undo) this.undo.push(() => this.host.update(d.sheet, old.__row, back, { header: this.idHeader(k), value: String(e[d.id]) }));
      this.host.update(d.sheet, old.__row, toSheet(d, e), this.was(k, old));
      rows[i] = { ...e, __row: old.__row, __key: e[d.id] };
    } else {
      const at = this.host.append(d.sheet, toSheet(d, e));
      if (this.undo) this.undo.push(() => this.host.remove(d.sheet, at, { header: this.idHeader(k), value: String(e[d.id]) }));
      rows.push({ ...e, __row: at, __key: e[d.id] });
    }
  }
  /** Many rows of one table: new ones are written with one call, changed ones after a single read (a stock count or import would otherwise take minutes). */
  putAll(k: TableKey, list: any[]) {
    const d = def(k);
    const rows = this.rows(k);
    const at = new Map<string, number>(rows.map((r, i) => [r[d.id], i] as [string, number]));
    const fresh: any[] = [], changed: { idx: number; row: Record<string, any>; was: RowId }[] = [], back: { idx: number; row: Record<string, any> }[] = [];
    for (const e of list) {
      const i = at.get(e[d.id]);
      if (i === undefined) fresh.push(e);
      else {
        back.push({ idx: rows[i].__row, row: toSheet(d, rows[i]) });
        changed.push({ idx: rows[i].__row, row: toSheet(d, e), was: this.was(k, rows[i]) });
        rows[i] = { ...e, __row: rows[i].__row, __key: e[d.id] };
      }
    }
    if (changed.length) {
      if (this.undo) this.undo.push(() => this.host.updateMany(d.sheet, back));
      this.host.updateMany(d.sheet, changed);
    }
    if (fresh.length) {
      const first = this.host.appendMany(d.sheet, fresh.map(e => toSheet(d, e)));
      if (this.undo) this.undo.push(() => { for (let n = fresh.length - 1; n >= 0; n--) this.host.remove(d.sheet, first + n); });
      fresh.forEach((e, n) => rows.push({ ...e, __row: first + n, __key: e[d.id] }));
    }
  }
  /** Add a brand-new row WITHOUT reading the table first (the Log is append-only and by far the biggest tab). */
  append(k: TableKey, e: any) { this.host.append(def(k).sheet, toSheet(def(k), e)); }
  /** Rewrite one row that is already loaded. */
  touch(k: TableKey, row: any) { this.host.update(def(k).sheet, row.__row, toSheet(def(k), row), this.was(k, row)); }
  /** Rewrite rows that are already loaded (used to complete rows typed by hand; 500 pasted rows must not take 500 trips). */
  touchAll(k: TableKey, rows: any[]) { this.host.updateMany(def(k).sheet, rows.map(r => ({ idx: r.__row, row: toSheet(def(k), r), was: this.was(k, r) }))); rows.forEach(r => { r.__key = r[def(k).id]; }); }
  del(k: TableKey, id: string) {
    const d = def(k), rows = this.rows(k), i = rows.findIndex(r => r[d.id] === id);
    if (i < 0) return;
    const old = rows[i], back = toSheet(d, old);
    this.host.remove(d.sheet, old.__row, this.was(k, old));
    if (this.undo) this.undo.push(() => { this.host.append(d.sheet, back); });
    rows.splice(i, 1);
    rows.forEach(r => { if (r.__row > old.__row) r.__row -= 1; });
  }
}

const clean = (e: any) => { const { __row, __bad, __key, ...rest } = e; return rest; };
const lc = (s: any) => String(s ?? '').trim().toLowerCase();
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function settingsOf(db: Db): Record<string, string> {
  const o: Record<string, string> = {};
  db.rows('settings').forEach(r => { o[r.key] = r.value; });
  return o;
}

export { approversOf, routeFor } from './approval';
export type { Approver } from './approval';

// ---------------------------------------------------------------- auth
const hashPw = (loginId: string, pw: string) => 'sha256:' + sha256(lc(loginId) + ':' + pw);

interface User { loginId: string; name: string; role: string; department: string; level: number; permissions: string[]; screens: string[] }

function permissionsFor(db: Db, role: string, level: number): string[] {
  const r = db.rows('roles').find(x => lc(x.role) === lc(role));
  const out: string[] = [];
  const add = (a: string[]) => a.forEach(x => { if (out.indexOf(x) < 0) out.push(x); });
  for (const cap of Object.keys(CAPS)) if (level >= ADMIN_LEVEL || (r && r[cap])) add(CAPS[cap]);
  if (r && approversOf([r]).length) add(['po.approve', 'po.reject']);
  return out;
}

function buildUser(db: Db, u: any): User {
  const roleRow = db.rows('roles').find(r => lc(r.role) === lc(u.role));
  const isAdmin = lc(u.role) === 'admin';
  if (!roleRow && !isAdmin) throw new ApiError(u.role ? `The role "${u.role}" does not exist in the Roles tab. Ask the Admin to pick a valid role for this login.` : 'No role is set for this login. Ask the Admin to choose one in the Users tab.', 'AUTH');
  // Access follows the ROLE only. The Level typed next to a person never adds rights (it once turned everybody with "5" into an Admin).
  const level = isAdmin ? Math.max(ADMIN_LEVEL, roleRow?.level || 0) : roleRow!.level || 0;
  return {
    loginId: u.loginId, name: u.name || u.loginId, role: roleRow?.role || u.role, department: u.department || '', level, permissions: permissionsFor(db, u.role, level),
    screens: parseScreens(roleRow?.screens, roleRow?.role || u.role, level, ADMIN_LEVEL),
  };
}

function login(host: Host, db: Db, req: any) {
  const id = lc(req.loginId);
  const pw = String(req.password ?? '');
  if (!id || !pw) throw new ApiError('Enter Login ID and password', 'AUTH');
  const failKey = 'fail:' + id;
  if (Number(host.cacheGet(failKey) || 0) >= MAX_FAILS) throw new ApiError('Too many wrong attempts. Try again in 15 minutes.', 'AUTH');
  const u = db.rows('users').find(r => lc(r.loginId) === id);
  if (u && u.active && !String(u.password).trim()) throw new ApiError('No password has been set for this login yet. Ask the Admin to type one in the Users tab.', 'AUTH');
  let ok = false;
  if (u && u.password) {
    // phones like to add a space after a word: accept the password with or without it
    const tries = pw.trim() && pw.trim() !== pw ? [pw, pw.trim()] : [pw];
    if (u.password.startsWith('sha256:')) ok = tries.some(p => u.password === hashPw(u.loginId, p));
    else if (tries.indexOf(u.password) >= 0) {
      ok = true; // plain text typed into the Sheet: upgrade to a hash now
      db.put('users', { ...u, password: hashPw(u.loginId, u.password) });
    }
  }
  if (!ok) {
    const fails = Number(host.cacheGet(failKey) || 0) + 1;
    host.cachePut(failKey, String(fails), LOCK_SECONDS);
    const left = MAX_FAILS - fails;
    throw new ApiError('Wrong Login ID or password.' + (left <= 0 ? ' This login is now locked for 15 minutes; the Admin can unlock it by setting a new password.' : left <= 2 ? ` ${left} more ${left === 1 ? 'try' : 'tries'} before it is locked for 15 minutes.` : ''), 'AUTH');
  }
  host.cacheRemove(failKey);
  if (!u.active) throw new ApiError('This login is switched off. Ask the Admin to set Active to Yes.', 'AUTH');
  const user = buildUser(db, u);
  const token = host.uuid().replace(/-/g, '') + host.uuid().replace(/-/g, '');
  host.cachePut('sess:' + token, sessionOf(db.rows('users').find(r => r.loginId === u.loginId)!), SESSION_TTL);
  // The first screen's data comes with the login, so signing in takes one trip instead of two
  return { token, user, ...(req.boot ? { boot: bootstrap(host, db, user, false) } : {}) };
}

/** A session belongs to one password: setting a new one signs every other device out (lost phone). */
const sessionOf = (u: any) => u.loginId + '|' + String(u.password).slice(-12);

function authenticate(host: Host, db: Db, token: any): User {
  const sess = token ? host.cacheGet('sess:' + token) : null;
  const u = sess && db.rows('users').find(r => r.loginId && sessionOf(r) === sess);
  if (!u || !u.active) throw new ApiError('Session expired. Please log in again.', 'AUTH');
  host.cachePut('sess:' + token, sess, SESSION_TTL); // stays signed in while the app is in use
  return buildUser(db, u);
}

const need = (user: User, perm: string) => {
  if (user.permissions.indexOf(perm) < 0) throw new ApiError(`Your role (${user.role}) is not allowed to do this (${perm})`, 'FORBIDDEN');
};

// ---------------------------------------------------------------- stock helpers
const signed = (r: any) => (r.type === 'IN' ? r.qty : r.type === 'OUT' ? -r.qty : r.qty);

function balances(db: Db): Record<string, number> {
  const b: Record<string, number> = {};
  db.rows('stock').forEach(r => { if (r.itemId) { const k = stockKey(r.itemId, r.brand); b[k] = q6((b[k] || 0) + signed(r)); } });
  return b;
}

/** Quantity of an item already received against a PO. */
function receivedQty(db: Db, poId: string, itemId: string, brand?: string): number {
  const ids = new Set(db.rows('receipts').filter(r => r.poId === poId).map(r => r.id));
  return db.rows('stock').filter(s => s.type === 'IN' && s.itemId === itemId && sameBrand(s.brand, brand) && ids.has(s.receiptId)).reduce((a, s) => a + s.qty, 0);
}

/** The years that are not sent to the app, summed up: what is left of each batch and what it cost. */
function olderBatches(db: Db, rows: any[]): Record<string, FifoBase> {
  if (!rows.length) return {};
  const live = new Set(db.rows('vendors').filter(v => v.active).map(v => v.id)), list: Record<string, number> = {};
  db.rows('prices').forEach(p => { const k = stockKey(p.itemId, p.brand); if (p.price > 0 && live.has(p.vendorId) && !(list[k] <= p.price)) list[k] = p.price; });
  const run = runFifo(rows.map(fifoEvent), k => list[k]), out: Record<string, FifoBase> = {};
  Object.keys(run.batches).forEach(k => {
    out[k] = { b: run.batches[k].filter(b => b.remaining > 0).map(b => (b.unknownCost ? [b.date, b.remaining, 0, 1] : [b.date, b.remaining, b.price]) as FifoBase['b'][number]) };
    if (run.last[k]) out[k].last = run.last[k];
    if (run.owed[k]) out[k].owed = run.owed[k];
  });
  rows.forEach(x => { const o = out[stockKey(x.itemId, x.brand)]; if (o && (x.type !== 'ADJUST' || !o.moved) && (!o.moved || x.date > o.moved)) o.moved = x.date; });
  return out;
}

// ---------------------------------------------------------------- reads
function monthsAgo(today: string, n: number): string {
  const d = new Date(today + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() - n);
  return d.toISOString().slice(0, 10);
}

/**
 * The Sheet is the master: whatever a person types there is taken over. Rows typed, copied or changed by hand are completed here,
 * and anything that cannot be understood is returned as a plain sentence (shown to the Admin) instead of being ignored silently.
 */
function repairHandTypedRows(host: Host, db: Db, write: boolean): { issues: string[]; todo: boolean } {
  const now = host.now(), issues: string[] = [];
  const born = new Set<any>(); // rows that get their ID right now
  const changed: Partial<Record<TableKey, any[]>> = {};
  const mark = (k: TableKey, r: any) => { r._v = (r._v || 0) + 1; r._at = now; r._by = 'sheet'; const l = changed[k] || (changed[k] = []); if (l.indexOf(r) < 0) l.push(r); };
  const at = (k: TableKey, r: any) => `${def(k).sheet} row ${r.__row}`;

  for (const k of ['vendors', 'items'] as TableKey[]) {
    const d = def(k), rows = db.rows(k), nameCol = k === 'items' ? 'itemName' : 'vendorName';
    const byId = new Map<string, any>(), names = new Map<string, any>();
    // The next free number also counts IDs that only the history still knows: a deleted item's ID must never come back with its old stock
    const ref = k === 'items' ? 'itemId' : 'vendorId', num = new RegExp('^' + d.autoId + '(\\d{1,9})$');
    const users: TableKey[] = k === 'items' ? ['prices', 'poLines', 'stock'] : ['prices', 'pos', 'receipts'];
    const top = (list: any[], key: string) => list.reduce((m, r) => { const x = num.exec(String(r[key])); return x ? Math.max(m, Number(x[1])) : m; }, 0);
    let n = Math.max(top(rows, d.id), ...users.map(t => top(db.rows(t), ref)));
    for (const r of rows) {
      const twin = r[d.id] && byId.get(r[d.id]);
      if (twin) { // a row was copied together with its hidden ID: the copy becomes a new entry, the original keeps its history
        const known = [...db.rows('prices'), ...(k === 'items' ? db.rows('stock') : db.rows('receipts'))].filter(x => x[k === 'items' ? 'itemId' : 'vendorId'] === r[d.id]).map(x => lc(x[nameCol]));
        const copy = known.indexOf(lc(r.name)) >= 0 && known.indexOf(lc(twin.name)) < 0 ? twin : r;
        if (copy === twin) byId.set(r[d.id], r);
        copy[d.id] = '';
      } else if (r[d.id]) byId.set(r[d.id], r);
    }
    for (const r of rows) {
      if (!r.name) { issues.push(`${at(k, r)}: the name is empty.`); continue; }
      if (!r[d.id]) { r[d.id] = d.autoId! + ++n; born.add(r); mark(k, r); }
      const same = names.get(lc(r.name));
      if (same) issues.push(`${at(k, r)}: “${r.name}” is also in row ${same.__row}. Keep one, or give them different names.`); else names.set(lc(r.name), r);
    }
  }
  const vendors = db.rows('vendors'), items = db.rows('items');
  const index = (rows: any[]) => { const id = new Map<string, any>(), name = new Map<string, any>(); rows.forEach(r => { if (r.id) id.set(r.id, r); if (r.name && !name.has(lc(r.name))) name.set(lc(r.name), r); }); return { id, name }; };
  const V = index(vendors), I = index(items);
  // The name a person sees wins over the hidden ID; a name that no longer exists (renamed vendor / item) is brought up to date from the ID.
  const resolve = (x: ReturnType<typeof index>, id: string, name: string) => { const cur = x.id.get(id); if (cur && lc(cur.name) === lc(name)) return cur;
    const other = x.name.get(lc(name));
    return other && !(cur && born.has(other)) ? other : cur; }; // a brand-new row that re-uses an old name does not take over the old history
  const keys = new Map<string, any>();
  for (const p of db.rows('prices')) {
    if (!p.vendorName && !p.itemName && !p.vendorId && !p.itemId) continue;
    const v = resolve(V, p.vendorId, p.vendorName), i = resolve(I, p.itemId, p.itemName);
    if (!v) { issues.push(`${at('prices', p)}: vendor “${p.vendorName}” is not in the Vendors tab.`); p.id = ''; continue; }
    if (!i) { issues.push(`${at('prices', p)}: item “${p.itemName}” is not in the Items tab.`); p.id = ''; continue; }
    const id = lineKey(v.id, i.id, p.brand);
    const first = keys.get(id);
    if (first) { issues.push(`${at('prices', p)}: same vendor, item and brand as row ${first.__row}. Row ${first.__row} is used; delete one.`); p.id = ''; continue; }
    keys.set(id, p);
    if (p.vendorId !== v.id || p.itemId !== i.id || p.vendorName !== v.name || p.itemName !== i.name || p.id !== id) { p.vendorId = v.id; p.itemId = i.id; p.vendorName = v.name; p.itemName = i.name; p.id = id; mark('prices', p); }
  }
  // Stock corrections typed by hand (a copied row has the same Key: it is a new entry too)
  const seen = new Set<string>(), gone = new Set<string>();
  for (const r of db.rows('stock')) {
    if (r.id && !seen.has(r.id)) {
      seen.add(r.id);
      const cur = I.id.get(r.itemId);
      if (!cur) { gone.add(r.itemName || r.itemId); continue; }
      if (lc(cur.name) === lc(r.itemName)) continue;
      const other = r.itemName && resolve(I, r.itemId, r.itemName);
      if (other && other !== cur) { // another item was picked in this row
        if (r.type === 'IN') { issues.push(`${at('stock', r)}: goods received cannot be moved to “${r.itemName}” here. Correct the receipt in the app instead (Receive goods → Correct).`); continue; }
        r.itemId = other.id;
      }
      r.itemName = I.id.get(r.itemId).name; mark('stock', r);
      continue;
    }
    if (!r.itemName && !r.qty) continue;
    const i = I.name.get(lc(r.itemName));
    r.id = ''; r.itemId = '';
    if (!i) { issues.push(`${at('stock', r)}: item “${r.itemName}” is not in the Items tab.`); continue; }
    if (!r.qty) { issues.push(`${at('stock', r)}: the quantity is empty.`); continue; }
    r.type = /^out$/i.test(r.type) ? 'OUT' : 'ADJUST'; // goods receipts write IN; typed by hand it is a correction that adds
    if (r.type === 'OUT') r.qty = Math.abs(r.qty);
    r.id = host.uuid(); r.itemId = i.id; r.itemName = i.name; r.receiptId = ''; r.grnNo = ''; r.brand = normBrand(r.brand); r.date = r.date || now.slice(0, 10); r.by = r.by || 'sheet';
    seen.add(r.id); mark('stock', r);
  }
  for (const i of items) if (i.name && i.pack && !parsePack(i.pack, i.unit)) issues.push(`${at('items', i)}: Pack Size “${i.pack}” is not understood. Write it like “1 roll = 25 mtr”, “1 drum = 25 kg” or “1 sheet = 48 x 72 inch”; one side must be the item's unit (${i.unit}).`);
  gone.forEach(n => issues.push(`Items: “${n}” has stock entries but its row was deleted. Type the item again only if it is new; to hide an item set Active to No.`));
  for (const u of db.rows('users')) if (u.loginId && lc(u.role) !== 'admin' && !db.rows('roles').some(r => lc(r.role) === lc(u.role))) issues.push(`${at('users', u)}: role “${u.role}” is not in the Roles tab.`);
  for (const k of ['vendors', 'items', 'prices', 'stock', 'roles', 'pos', 'poLines', 'receipts', 'payments'] as TableKey[]) for (const r of db.rows(k)) if (r.__bad) issues.push(`${at(k, r)}: ${r.__bad.join(' and ')} must be a number.`);
  // Text in a number column stays as typed until a person corrects it, so nothing they wrote is lost
  let todo = false;
  (Object.keys(changed) as TableKey[]).forEach(k => { const ok = changed[k]!.filter(r => !r.__bad); if (ok.length) { todo = true; if (write) db.touchAll(k, ok); } });
  return { issues, todo };
}
export function tidy(host: Host) { for (const k of Object.keys(TABLES) as TableKey[]) host.dress(def(k).sheet, dressOf(k)); }
/** Used by the menu inside the Sheet. */
export function checkSheet(host: Host): string[] { const l = repairHandTypedRows(host, new Db(host), true).issues; host.bumpStamp(); return l; }

/** `write` = completes rows typed by hand (needs the lock). Without it nothing is written; `todo` then says that a second pass with the lock is needed. */
function bootstrap(host: Host, db: Db, user: User, all: boolean, write = true): any {
  const stamp = host.stamp(); // before reading: a save that lands meanwhile is then noticed by the next check
  const { issues, todo } = repairHandTypedRows(host, db, write);
  const s = settingsOf(db);
  const recent = Math.max(1, Number(s.RecentMonths) || 6);
  const cutoff = monthsAgo(host.now().slice(0, 10), recent);

  const pos = db.rows('pos').filter(r => r.id);
  const lines = db.rows('poLines').filter(r => r.id);
  const receipts = db.rows('receipts').filter(r => r.id);
  const payments = db.rows('payments').filter(r => r.id);
  const stock = db.rows('stock').filter(r => r.id);

  // A PO is "settled" when everything is received, accepted and paid. Old settled POs are not loaded by default.
  const group = <T,>(rows: T[], key: (r: T) => string) => { const m = new Map<string, T[]>(); rows.forEach(r => { const k = key(r); if (k) (m.get(k) || m.set(k, []).get(k)!).push(r); }); return m; };
  const linesByPO = group(lines, l => l.poId);
  const receiptsByPO = group(receipts, r => r.poId);
  const rcptPO = new Map(receipts.map(r => [r.id, r.poId]));
  const inQty = new Map<string, number>();
  stock.forEach(x => {
    const po = x.type === 'IN' ? rcptPO.get(x.receiptId) : '';
    if (po) inQty.set(lineKey(po, x.itemId, x.brand), (inQty.get(lineKey(po, x.itemId, x.brand)) || 0) + x.qty);
  });
  const paid = new Map<string, number>();
  payments.forEach(p => { if (p.receiptId) paid.set(p.receiptId, (paid.get(p.receiptId) || 0) + p.amount); });
  const settledReceipt = (r: any) => r.accepted && (paid.get(r.id) || 0) >= r.payable - 0.01;
  const settledPO = (po: any) => {
    const ls = linesByPO.get(po.id) || [];
    return (po.status === 'Closed' || (po.status === 'Sent to Vendor' && ls.length > 0 && ls.every(l => (inQty.get(lineKey(po.id, l.itemId, l.brand)) || 0) >= l.qty - 1e-6)))
      && (receiptsByPO.get(po.id) || []).every(settledReceipt);
  };
  const poIn = new Set(pos.filter(p => all || p.date >= cutoff || !settledPO(p)).map(p => p.id));
  const rcIn = new Set(receipts.filter(r => (r.poId ? poIn.has(r.poId) : all || r.invoiceDate >= cutoff || !settledReceipt(r))).map(r => r.id));
  const stockOut = stock.filter(x => (x.type === 'IN' ? rcIn.has(x.receiptId) : all || x.date >= cutoff));
  const full = balances(db);
  const shown: Record<string, number> = {};
  stockOut.forEach(x => { const k = stockKey(x.itemId, x.brand); shown[k] = q6((shown[k] || 0) + signed(x)); });
  const stockBase: Record<string, number> = {};
  Object.keys(full).forEach(k => { stockBase[k] = q6(full[k] - (shown[k] || 0)); });
  const sent = new Set(stockOut.map(x => x.id));
  const fifoBase = olderBatches(db, stock.filter(x => !sent.has(x.id)));

  const data: Record<string, any[]> = {
    items: db.rows('items').filter(r => r.id).map(clean),
    // bank details go only to people who pay vendors or maintain the vendor list
    vendors: db.rows('vendors').filter(r => r.id).map(r => (user.permissions.indexOf('payment.make') >= 0 || user.permissions.indexOf('master.manage') >= 0
      ? clean(r) : { ...clean(r), bankName: '', accountNo: '', ifsc: '' })),
    prices: db.rows('prices').filter(r => r.id).map(clean),
    pos: pos.filter(p => poIn.has(p.id)).map(clean),
    poLines: lines.filter(l => poIn.has(l.poId)).map(clean),
    receipts: receipts.filter(r => rcIn.has(r.id)).map(clean),
    payments: payments.filter(p => (p.receiptId ? rcIn.has(p.receiptId) : poIn.has(p.poId))).map(clean),
    stock: stockOut.map(clean),
  };
  delete s.DriveFolderId;
  const roles = db.rows('roles').map(clean);
  return {
    user,
    config: { settings: s, roles, approvers: approversOf(roles) },
    data,
    stockBase, fifoBase,
    partial: !all && (poIn.size < pos.length || rcIn.size < receipts.length || stockOut.length < stock.length),
    cutoff,
    stamp,
    server: SERVER_VERSION,
    ...(todo && !write ? { todo: true } : {}),
    ...(user.permissions.indexOf('master.manage') >= 0 && issues.length ? { issues: issues.slice(0, 50) } : {}),
  };
}

// ---------------------------------------------------------------- writes
interface Op { t: 'upsert' | 'delete'; table: TableKey; row?: any; id?: string }

/** Keep only known columns, correct types, neutralise spreadsheet formulas. */
function sanitize(k: TableKey, row: any): any {
  const d = def(k);
  const out: any = {};
  for (const col of d.cols) {
    const v = row[col.key];
    if (col.type === 'num') out[col.key] = Number.isFinite(Number(v)) ? Number(v) : 0;
    else if (col.type === 'bool') out[col.key] = v === true || v === 'Yes';
    else {
      let s = v == null ? '' : String(v).slice(0, 2000);
      if (col.key === 'brand') s = normBrand(s).slice(0, 60);
      if (/^[=+@]/.test(s)) s = ' ' + s;
      out[col.key] = s;
    }
  }
  if (d.kind === 'data') out._v = row._v === undefined || row._v === null ? undefined : Number(row._v);
  return out;
}

/** The data as it will be once this request is applied (existing rows overlaid with the changes). */
class View {
  constructor(private db: Db, private ops: Op[]) {}
  get(k: TableKey, id: string) {
    for (let i = this.ops.length - 1; i >= 0; i--) {
      const o = this.ops[i];
      if (o.table !== k) continue;
      if (o.t === 'delete' && o.id === id) return undefined;
      if (o.t === 'upsert' && o.row[def(k).id] === id) return o.row;
    }
    return this.db.find(k, id);
  }
  ups(k: TableKey): any[] { return this.ops.filter(o => o.t === 'upsert' && o.table === k).map(o => o.row); }
  fresh(k: TableKey): any[] { return this.ups(k).filter(r => !this.db.find(k, r[def(k).id])); }
  lines(poId: string): any[] {
    const m = new Map<string, any>();
    this.db.rows('poLines').filter(l => l.poId === poId).forEach(l => m.set(l.id, l));
    this.ops.forEach(o => { if (o.table === 'poLines') { if (o.t === 'delete') m.delete(o.id as string); else if (o.row.poId === poId) m.set(o.row.id, o.row); } });
    return Array.from(m.values());
  }
}

/** Already paid on one bill. An amount that is not a number stops everything: counting it as 0 would allow paying twice. */
function paidOn(db: Db, receiptId: string): number {
  return db.rows('payments').filter(x => x.receiptId === receiptId).reduce((a, x) => {
    if (x.__bad) throw new ApiError(`Payments row ${x.__row} in the Google Sheet: ${x.__bad.join(' and ')} must be a number. Correct it first.`);
    return a + x.amount;
  }, 0);
}
const same = (a: any, b: any, keys: string[]) => keys.every(k => a[k] === b[k]);
const PENDING = (role: string) => 'Pending ' + role;
const PO_FROZEN = ['vendorId', 'terms', 'expectedDate', 'advanceRequired', 'advanceAmount', 'route', 'date'];

function guards(action: string, user: User, ops: Op[], db: Db) {
  const v = new View(db, ops);
  const bad = (m: string, code = 'FORBIDDEN'): never => { throw new ApiError(m, code); };
  const approvers = approversOf(db.rows('roles'));

  // ---- purchase orders
  for (const p of v.ups('pos')) {
    const cur = db.find('pos', p.id);
    if (action === 'po.save' || action === 'po.submit') {
      if (cur && cur.status !== 'Draft' && cur.status !== 'Rejected') bad('This PO can no longer be edited');
      if (action === 'po.submit' && !cur) bad('Save the PO first');
      if (!db.find('vendors', p.vendorId)) bad('Unknown vendor');
      if (p.status === 'Draft' || (cur && cur.status === 'Rejected' && p.status === 'Rejected')) continue;
      // submitting: the server decides the route, never the browser
      const value = r2(v.lines(p.id).reduce((a, l) => a + l.qty * l.price, 0));
      const route = routeFor(approvers, value);
      const want = route.length ? PENDING(route[0]) : 'Approved';
      if (p.status !== want || p.route !== route.join(',') || p.step !== 0) bad('Approval route does not match the Roles tab (Approves POs above)');
      if (p.advanceRequired && p.advanceAmount > value * (1 + Math.max(0, ...parseRates(settingsOf(db).TaxRates)) / 100) + 1) bad('The advance is more than the PO is worth', 'ERROR');
      if (!route.length && p.advanceStatus !== (p.advanceRequired ? 'Requested' : 'Not Required')) bad('Advance status is wrong');
    } else if (action === 'po.approve' || action === 'po.reject') {
      if (!cur || lc(cur.status) !== lc(PENDING(user.role))) bad(`This PO is not waiting for the ${user.role}`);
      PO_FROZEN.forEach(f => { if (cur[f] !== p[f]) bad('Only the approval status can change here'); });
      if (action === 'po.reject') { if (p.status !== 'Rejected') bad('Invalid status'); continue; }
      const route = String(cur.route).split(',').filter(Boolean);
      const step = (cur.step || 0) + 1;
      const want = step < route.length ? PENDING(route[step]) : 'Approved';
      if (p.status !== want || p.step !== step) bad('Invalid approval step');
      if (want === 'Approved' && p.advanceStatus !== (cur.advanceRequired ? 'Requested' : 'Not Required')) bad('Advance status is wrong');
    } else if (action === 'po.send') {
      if (!cur || cur.status !== 'Approved' || cur.advanceStatus === 'Requested' || p.status !== 'Sent to Vendor') bad('PO cannot be sent now');
      PO_FROZEN.forEach(f => { if (cur[f] !== p[f]) bad('Only sending details can change here'); });
    } else if (action === 'receipt.create') {
      // Goods turned up for an approved PO: it counts as sent ("received directly"). Nothing else on the PO may change.
      if (!cur || cur.status !== 'Approved' || p.status !== 'Sent to Vendor' || p.sentVia !== 'Received directly') bad('Only an approved PO can be marked as received directly');
      PO_FROZEN.forEach(f => { if (cur[f] !== p[f]) bad('Only the sending details can change here'); });
      // the goods came before the advance was paid: the bill is then paid in full, the advance is no longer due
      if (p.advanceStatus !== (cur.advanceStatus === 'Requested' ? 'Not Required' : cur.advanceStatus)) bad('Advance status cannot change here');
    } else if (action === 'po.close') {
      if (!cur || (cur.status !== 'Sent to Vendor' && cur.status !== 'Approved') || p.status !== 'Closed') bad('Only an approved or sent PO can be closed');
      if (p.advanceStatus !== (cur.advanceStatus === 'Requested' ? 'Not Required' : cur.advanceStatus)) bad('Advance status cannot change here');
      PO_FROZEN.forEach(f => { if (cur[f] !== p[f]) bad('Only closing is possible here'); });
    } else if (action === 'advance.pay') {
      if (!cur || cur.advanceStatus !== 'Requested' || ['Advance Paid', 'Fully Paid'].indexOf(p.advanceStatus) < 0 || p.status !== cur.status) bad('No advance is pending for this PO');
      PO_FROZEN.forEach(f => { if (cur[f] !== p[f]) bad('Only the advance status can change here'); });
    }
  }
  if (action === 'po.save') {
    // the lines of a PO that is already on its way through approval or with the vendor stay as they are
    for (const o of ops) {
      if (o.table !== 'poLines') continue;
      const cur = db.find('poLines', o.t === 'delete' ? o.id as string : o.row.id);
      for (const id of [cur && cur.poId, o.row && o.row.poId]) { const p = id && db.find('pos', id); if (p && p.status !== 'Draft' && p.status !== 'Rejected') bad('This PO can no longer be edited'); }
    }
    for (const l of v.ups('poLines')) {
      if (l.id !== lineKey(l.poId, l.itemId, l.brand)) bad('Invalid PO line');
      const cur = db.find('poLines', l.id);
      if (!(l.qty > 0)) bad('Quantity must be more than zero');
      if (cur && cur.price === l.price && cur.itemId === l.itemId && sameBrand(cur.brand, l.brand)) continue; // keeps the price it was written with
      const po = v.get('pos', l.poId);
      const pr = po && db.find('prices', lineKey(po.vendorId, l.itemId, l.brand));
      if (!pr || pr.price !== l.price) bad('PO price must match the vendor price list');
    }
  }

  // ---- advance payment
  if (action === 'advance.pay') {
    const pays = v.ups('payments');
    if (!pays.length || !v.ups('pos').length) bad('Nothing to pay');
    if (pays.some(x => x.kind !== 'advance' || !(x.amount > 0) || !db.find('pos', x.poId))) bad('Only advance payments here');
    for (const x of pays) {
      const po = db.find('pos', x.poId);
      if (db.rows('receipts').some(r => r.poId === po.id && r.type === 'Invoice')) bad('The goods have already arrived. Pay the invoice instead of the advance.', 'ERROR');
      if (pays.filter(y => y.poId === po.id).reduce((a, y) => a + y.amount, 0) > po.advanceAmount + 0.01) bad(`The approved advance is Rs ${po.advanceAmount}`, 'ERROR');
    }
  }

  // ---- goods receipt (stock in)
  if (action === 'receipt.create') {
    const rs = v.fresh('receipts');
    if (rs.length !== 1) bad('One receipt at a time');
    const r = rs[0];
    const po = db.find('pos', r.poId);
    const poUp = v.ups('pos');
    const receivable = !!po && (po.status === 'Sent to Vendor' ? poUp.length === 0 : po.status === 'Approved' && poUp.length === 1 && poUp[0].id === po.id);
    if (!po || !receivable || r.type !== 'Invoice' || r.accepted || r.vendorId !== po.vendorId) bad('PO is not open for receipt');
    if (!r.invoiceNo) bad('Enter the invoice number', 'ERROR');
    if (db.rows('receipts').some(x => lc(x.invoiceNo) === lc(r.invoiceNo) && x.vendorId === r.vendorId && x.type === 'Invoice')) bad('This invoice number is already booked for this vendor', 'ERROR');
    const ins = v.ups('stock');
    if (!ins.length) bad('Select the items received', 'ERROR');
    const extra = user.permissions.indexOf('master.manage') >= 0 ? Infinity : Math.max(0, Number(settingsOf(db).ExtraReceivePercent ?? 5) || 0);
    let sub = 0, tax = 0;
    for (const s of ins) {
      const pl = v.get('poLines', lineKey(po.id, s.itemId, s.brand));
      if (s.type !== 'IN' || s.receiptId !== r.id || s.id !== lineKey(r.id, s.itemId, s.brand) || !pl) bad('Invalid stock-in row (item or brand is not on the PO)');
      if (pl.price !== s.price) bad('Receipt price must equal the PO price');
      const it = db.find('items', s.itemId);
      if (s.taxRate !== itemTaxRate(it && it.tax, parseRates(settingsOf(db).TaxRates))) bad('Tax % comes from the Items tab and cannot be changed here', 'ERROR');
      if (!(s.qty > 0) || receivedQty(db, po.id, s.itemId, s.brand) + s.qty > pl.qty * (1 + extra / 100) + 1e-6) bad(`${it ? it.name : 'Item'}: this is more than the pending PO quantity. Up to ${extra}% extra may be accepted; for more, the Admin has to receive it.`, 'ERROR');
      sub += s.qty * s.price; tax += (s.qty * s.price * s.taxRate) / 100;
    }
    const tol = Number(settingsOf(db).InvoiceTolerance || 1);
    if (Math.abs(sub + tax - r.grandTotal) > Math.min(0.05, tol)) bad('Receipt total does not match its lines', 'ERROR');
    const avail = Math.max(0, db.rows('payments').filter(x => x.poId === po.id && x.kind === 'advance').reduce((a, x) => a + x.amount, 0)
      - db.rows('receipts').filter(x => x.poId === po.id).reduce((a, x) => a + x.advanceAdjusted, 0));
    const adj = Math.min(r.grandTotal, avail);
    if (Math.abs(r.advanceAdjusted - adj) > 0.01 || Math.abs(r.payable - (r.grandTotal - r.advanceAdjusted)) > 0.01) bad('Advance adjustment is wrong');
  }

  // ---- goods sent back, or a receipt that was typed wrong: quantities go DOWN (0 = the whole receipt is cancelled)
  if (action === 'receipt.correct') {
    const rs = v.ups('receipts'), ss = v.ups('stock');
    const r = rs[0], cur = r && db.find('receipts', r.id);
    if (rs.length !== 1 || !cur || cur.type !== 'Invoice') bad('One receipt at a time');
    if (cur.accepted && user.permissions.indexOf('master.manage') < 0) bad('Accounts has already accepted this bill. The Admin can correct it.', 'ERROR');
    if (!r.note || r.note === cur.note) bad('Give a reason', 'ERROR');
    if (!same(cur, r, ['poId', 'vendorId', 'invoiceNo', 'invoiceDate', 'receivedDate', 'dueDate', 'invoiceFile'])) bad('Only quantities can be corrected here');
    if (!ss.length) bad('Nothing was changed', 'ERROR');
    const bal = balances(db);
    for (const s of ss) {
      const c = db.find('stock', s.id);
      if (!c || c.type !== 'IN' || c.receiptId !== r.id || !same(c, s, ['type', 'receiptId', 'itemId', 'brand', 'price', 'taxRate', 'date'])) bad('Invalid stock row');
      if (!(s.qty >= 0) || s.qty >= c.qty) bad('A receipt can only be made smaller. If more arrived, receive it as a new delivery.', 'ERROR');
      const k = stockKey(s.itemId, s.brand), item = db.find('items', s.itemId);
      if (c.qty - s.qty > (bal[k] || 0) + 1e-6) bad(`Only ${bal[k] || 0} ${item ? item.unit + ' of ' + item.name : ''} still in stock. The rest was already issued.`, 'ERROR');
    }
    const rows = db.rows('stock').filter(x => x.receiptId === r.id && x.type === 'IN').map(x => v.get('stock', x.id));
    const empty = rows.every(x => !x.qty);
    const other = empty ? 0 : cur.other || 0;
    const sub = r2(rows.reduce((a, x) => a + x.qty * x.price, 0)), tax = r2(rows.reduce((a, x) => a + (x.qty * x.price * x.taxRate) / 100, 0)), grand = r2(sub + tax + other);
    const near = (a: number, b: number) => Math.abs(a - b) <= 0.02;
    const adj = Math.min(cur.advanceAdjusted, grand);
    if (r.type !== (empty ? 'Cancelled' : 'Invoice') || r.accepted !== (empty ? true : cur.accepted) || !near(r.subtotal, sub) || !near(r.taxTotal, tax) || !near(r.other || 0, other) || !near(r.grandTotal, grand) || !near(r.advanceAdjusted, adj) || !near(r.payable, grand - adj)) bad('Totals are wrong', 'ERROR');
    if (paidOn(db, r.id) > r.payable + 0.01) bad('This bill is already paid. Settle the money with the vendor and take the goods out under Stock → Issue (“Returned to vendor”).', 'ERROR');
  }
  if (action === 'invoice.accept') {
    for (const r of v.ups('receipts')) {
      const cur = db.find('receipts', r.id);
      if (!cur || cur.accepted || !r.accepted || !same(cur, r, ['poId', 'vendorId', 'invoiceNo', 'type', 'subtotal', 'taxTotal'])) bad('Invoice cannot be accepted');
      // the vendor's bill may carry freight, loading or rounding on top of the goods
      const grand = r2(cur.subtotal + cur.taxTotal + (r.other || 0));
      // advance that is still held pays the whole bill first, freight included
      const held = db.rows('payments').filter(x => x.kind === 'advance' && x.poId === cur.poId).reduce((a, x) => a + x.amount, 0) - db.rows('receipts').filter(x => x.poId === cur.poId && x.id !== cur.id).reduce((a, x) => a + x.advanceAdjusted, 0);
      const adj = r2(Math.max(0, Math.min(held, grand)));
      if (!(grand > 0) || Math.abs(r.grandTotal - grand) > 0.02 || Math.abs(r.advanceAdjusted - adj) > 0.02 || Math.abs(r.payable - (grand - adj)) > 0.02) bad('Bill total does not add up', 'ERROR');
    }
  }
  if (action === 'opening.add') {
    const rs = v.ups('receipts');
    if (!rs.length) bad('Nothing to add');
    for (const r of rs) {
      if (db.find('receipts', r.id) || r.type !== 'Opening' || r.poId || !r.accepted || !(r.payable > 0) || r.payable !== r.grandTotal
        || !r.invoiceNo || !db.find('vendors', r.vendorId)) bad('Invalid old balance', 'ERROR');
    }
  }
  if (action === 'payment.make') {
    for (const pay of v.ups('payments')) {
      const r = db.find('receipts', pay.receiptId);
      if (pay.kind !== 'invoice' || !r || !r.accepted) bad('Accept the invoice before paying');
      if (!(pay.amount > 0)) bad('Amount must be positive', 'ERROR');
      const paid = paidOn(db, r.id) + v.ups('payments').filter(x => x !== pay && x.receiptId === r.id).reduce((a, x) => a + x.amount, 0);
      if (paid + pay.amount > r.payable + 0.01) bad('Payment is more than the balance payable', 'ERROR');
    }
  }

  // ---- queries on PO lines
  if (action === 'query.raise') {
    for (const l of v.ups('poLines')) {
      const cur = db.find('poLines', l.id);
      if (!cur || !same(cur, l, ['qty', 'price', 'itemId', 'brand', 'poId']) || l.queryStatus !== 'Open' || !l.queryNote) bad('Invalid price query', 'ERROR');
    }
  }

  // ---- goods that come back to the store
  if (action === 'stock.return') {
    const bal: Record<string, number> = {};
    db.rows('stock').forEach(x => { if (x.type === 'OUT' || (x.type === 'ADJUST' && x.toDept && x.qty > 0)) { const k = stockKey(x.itemId, x.brand); bal[k] = q6((bal[k] || 0) + (x.type === 'OUT' ? x.qty : -x.qty)); } });
    for (const s of v.ups('stock')) {
      const item = db.find('items', s.itemId), k = stockKey(s.itemId, s.brand);
      if (!item || s.type !== 'ADJUST' || !(s.qty > 0) || !s.toDept || !s.note || !s.date) bad('Enter what came back and from where', 'ERROR');
      if (s.price) bad('Stock prices are picked automatically (FIFO); only the quantity can be entered', 'ERROR');
      if (s.qty > (bal[k] || 0) + 1e-6) bad(`Only ${Math.max(0, bal[k] || 0)} ${item.unit} of ${item.name} is out. More cannot come back.`, 'ERROR');
      bal[k] = q6((bal[k] || 0) - s.qty);
    }
  }

  // ---- stock out / adjust
  if (action === 'stock.issue' || action === 'stock.adjust') {
    const bal = balances(db);
    const out: Record<string, number> = {};
    for (const s of v.ups('stock')) {
      const item = db.find('items', s.itemId);
      if (!item || !item.active) bad('Unknown or inactive item', 'ERROR');
      if (!s.date) bad('Enter the date', 'ERROR');
      if (action === 'stock.issue') {
        if (s.type !== 'OUT' || !(s.qty > 0) || !s.toDept) bad('Enter quantity and who the stock is issued to', 'ERROR');
        const k = stockKey(s.itemId, s.brand);
        out[k] = (out[k] || 0) + s.qty;
        if (out[k] > (bal[k] || 0) + 1e-6) bad(`Only ${bal[k] || 0} ${item.unit} of ${item.name}${normBrand(s.brand) ? ' (' + normBrand(s.brand) + ')' : ''} in stock`, 'ERROR');
      } else if (s.type !== 'ADJUST' || !s.qty || !s.note) bad('Adjustments need a quantity (+/-) and a reason', 'ERROR');
      if (s.price && user.permissions.indexOf('master.manage') < 0) bad('Stock prices are picked automatically (FIFO); only the quantity can be entered', 'ERROR');
    }
  }

  // ---- master data
  if (action === 'master.manage') {
    for (const i of v.ups('items')) { // 40 “mtr” must not become 40 “kg”
      const cur = db.find('items', i.id);
      if (cur && lc(cur.unit) !== lc(i.unit) && db.rows('stock').some(x => x.itemId === i.id)) bad(`${cur.name} already has stock in ${cur.unit}, so its unit cannot change. Make a new item with the new unit and set this one to not active.`, 'ERROR');
    }
    for (const l of v.ups('poLines')) { // the Admin may only close a price query
      const cur = db.find('poLines', l.id);
      if (!cur || !same(cur, l, ['qty', 'price', 'itemId', 'brand', 'poId', 'queryNote', 'queryBy']) || l.queryStatus !== 'Resolved') bad('Only the price query can be closed here');
    }
    for (const p of v.ups('prices')) {
      if (!db.find('vendors', p.vendorId) && !v.get('vendors', p.vendorId)) bad('Unknown vendor in price list', 'ERROR');
      if (!db.find('items', p.itemId) && !v.get('items', p.itemId)) bad('Unknown item in price list', 'ERROR');
      if (p.id !== lineKey(p.vendorId, p.itemId, p.brand) || p.price < 0) bad('Invalid price row', 'ERROR');
    }
  }
}

/** Fill the human-readable helper columns (vendor / item names, PO number…) so the Sheet is easy to read. */
function fillNames(db: Db, k: TableKey, e: any, v: View) {
  const vendor = (id: string) => (db.find('vendors', id) || v.get('vendors', id))?.name;
  const item = (id: string) => (db.find('items', id) || v.get('items', id))?.name;
  const po = (id: string) => db.find('pos', id) || v.get('pos', id);
  if ('itemName' in e || k === 'stock' || k === 'poLines' || k === 'prices') e.itemName = item(e.itemId) ?? e.itemName ?? '';
  if (k === 'prices') e.vendorName = vendor(e.vendorId) ?? e.vendorName ?? '';
  if (k === 'pos') e.vendorName = vendor(e.vendorId) ?? '';
  if (k === 'poLines' || k === 'receipts' || k === 'payments') {
    const p = po(e.poId);
    if (p) { e.poNo = p.poNo || e.poNo || ''; if (k !== 'poLines') e.vendorName = vendor(p.vendorId) ?? ''; }
  }
  if (k === 'receipts') e.vendorName = vendor(e.vendorId) ?? e.vendorName ?? '';
  if (k === 'payments' && e.receiptId) {
    const r = db.find('receipts', e.receiptId);
    if (r) { e.vendorName = vendor(r.vendorId) ?? ''; e.poNo = e.poNo || r.invoiceNo; }
  }
  if (k === 'stock' && e.receiptId) e.grnNo = (db.find('receipts', e.receiptId) || v.get('receipts', e.receiptId))?.grnNo ?? '';
}

function nextNo(db: Db, table: TableKey, key: string, prefix: string): string {
  const used = db.rows(table).reduce((m, r) => Math.max(m, r[key] ? Number(String(r[key]).replace(/\D/g, '')) || 0 : 0), 0);
  return prefix + String(used + 1).padStart(4, '0');
}

function commit(host: Host, db: Db, user: User, name: string, rawOps: any[], note: string, rid = '') {
  // The same request sent again (the answer got lost on a weak connection): give the first answer again, book nothing twice
  const seen = rid ? host.cacheGet('rid:' + user.loginId + ':' + rid) : null;
  if (seen) { const r = JSON.parse(seen); return { applied: r.applied || [], deleted: r.deleted || [], stamp: host.stamp(), again: true, ...(r.applied ? {} : { reload: true }) }; }
  const spec = ACTIONS[name];
  if (!spec) throw new ApiError('Unknown action ' + name);
  need(user, name);
  if (!Array.isArray(rawOps) || rawOps.length > 300) throw new ApiError('Too many changes in one request');
  const ops: Op[] = rawOps.map((o: any) => {
    if (!(o.table in TABLES) || TABLES[o.table as TableKey].kind !== 'data') throw new ApiError('Unknown table ' + o.table);
    const cur = o.t === 'upsert' && o.row ? db.find(o.table, String(o.row[def(o.table).id] || '')) : undefined;
    // An existing row: the app sends only what was changed. Everything else is taken from the Sheet, so a cell edited there by hand is kept.
    return { t: o.t, table: o.table, id: o.id, row: o.row ? sanitize(o.table, cur ? { ...clean(cur), _v: undefined, ...o.row } : o.row) : undefined };
  });
  for (const o of ops) {
    if (spec.tables.indexOf(o.table) < 0) throw new ApiError(`${name} may not change ${o.table}`, 'FORBIDDEN');
    if (o.t === 'delete' && (DELETABLE[name] || []).indexOf(o.table) < 0) throw new ApiError('This cannot be deleted', 'FORBIDDEN');
    if (o.t !== 'upsert' && o.t !== 'delete') throw new ApiError('Bad operation');
    if (o.t === 'upsert' && !o.row[def(o.table).id]) throw new ApiError('Row without an ID');
  }
  for (const o of ops) { // existing rows: version check + only where the action may edit them
    if (o.t !== 'upsert') continue;
    const cur = db.find(o.table, o.row[def(o.table).id]);
    if (!cur) continue;
    if (spec.edit.indexOf(o.table) < 0) throw new ApiError('Existing records cannot be edited here', 'FORBIDDEN');
    if (o.row._v !== undefined && o.row._v !== (cur._v || 0)) {
      throw new ApiError('Someone else has just changed this record. The latest data has been loaded; please try again.', 'CONFLICT');
    }
  }
  guards(name, user, ops, db); // validate everything before writing anything

  const now = host.now();
  const v = new View(db, ops);
  const applied: { table: TableKey; row: any }[] = [];
  const deleted: { table: TableKey; id: string }[] = [];
  db.atomic(() => {
  for (const table of APPLY_ORDER) {
    const bulk = ops.length > 5 && (table === 'stock' || table === 'items'); // nothing numbers these rows one by one
    const queue: any[] = [];
    for (const o of ops) {
      if (o.table !== table || o.t !== 'upsert') continue;
      const d = def(table);
      const cur = db.find(table, o.row[d.id]);
      const e: any = { ...(cur ? clean(cur) : {}), ...o.row };
      e._v = (cur ? cur._v || 0 : 0) + 1; e._at = now; e._by = user.loginId;
      if (table === 'pos') {
        if (cur) e.poNo = cur.poNo; else { e.poNo = nextNo(db, 'pos', 'poNo', 'PO-'); e.createdBy = user.name; e.department = user.department; }
      }
      if (table === 'receipts') {
        if (cur) e.grnNo = cur.grnNo; else { e.grnNo = e.type === 'Invoice' ? nextNo(db, 'receipts', 'grnNo', 'GRN-') : ''; e.createdBy = user.name; }
      }
      if (table === 'payments') e.paidBy = user.name;
      if (table === 'stock') e.by = user.name;
      if (table === 'poLines' && o.row.queryStatus === 'Open') e.queryBy = user.name;
      fillNames(db, table, e, v);
      if (bulk) queue.push(e); else db.put(table, e);
      applied.push({ table, row: clean(e) });
    }
    if (queue.length) db.putAll(table, queue);
  }
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i];
    if (o.t !== 'delete' || ops.some((x, j) => j > i && x.t === 'upsert' && x.table === o.table && x.row[def(o.table).id] === o.id)) continue; // removed and put back in one save = changed
    db.del(o.table, o.id as string);
    deleted.push({ table: o.table, id: o.id as string });
  }
  });
  const poRef = ops.map(o => (o.row ? (o.table === 'pos' ? o.row.id : o.row.poId) : '')).filter(Boolean)[0] || '';
  const detail = ops.map(o => `${o.t} ${o.table}:${o.t === 'upsert' ? o.row[def(o.table).id] : o.id}`).join('; ').slice(0, 1500);
  // From here on the save is done. Neither the memory for repeated requests nor the Log may turn it into an error.
  try {
    if (rid) { const full = JSON.stringify({ applied, deleted }); host.cachePut('rid:' + user.loginId + ':' + rid, full.length < 90000 ? full : '{}', SESSION_TTL); }
    db.append('log', { id: host.uuid(), time: now, user: user.name, role: user.role, action: name, event: String(note || '').slice(0, 300), ref: poRef, detail });
  } catch { /* saved all the same */ }
  host.bumpStamp();
  return { applied, deleted, stamp: host.stamp() };
}

function history(host: Host, ref: string) {
  const d = def('log');
  return { entries: host.findRows(d.sheet, 'PO Key', ref).map(r => fromSheet(d, r)).filter(r => r.ref === ref && r.event).map(r => ({ id: r.id, time: r.time, by: r.user, text: r.event })) };
}

// ---------------------------------------------------------------- files
function upload(host: Host, db: Db, user: User, req: any) {
  if (!user.permissions.some(p => ['advance.pay', 'payment.make', 'receipt.create', 'po.save', 'master.manage'].indexOf(p) >= 0)) throw new ApiError('Not allowed to upload', 'FORBIDDEN');
  const b64 = String(req.data || '');
  if (!b64 || b64.length * 0.75 > MAX_FILE_BYTES) throw new ApiError('File is empty or larger than 8 MB');
  if (!/^(image\/|application\/pdf$)/.test(String(req.mime))) throw new ApiError('Only images and PDF files are allowed');
  const safe = String(req.name || 'file').replace(/[^\w.\- ]+/g, '_').slice(0, 80);
  const sub = String(req.folder || 'General').replace(/[^\w.\- ]+/g, '_').slice(0, 40);
  const s = settingsOf(db);
  const f = host.saveFile(s.DriveFolderId || '', sub, `${host.now().slice(0, 10)}_${user.loginId}_${safe}`, String(req.mime), b64);
  if (f.folderId !== s.DriveFolderId) {
    const row = db.find('settings', 'DriveFolderId');
    db.put('settings', { ...(row || { key: 'DriveFolderId', description: '' }), value: f.folderId });
  }
  return { fileId: f.id, name: safe };
}

// ---------------------------------------------------------------- users (admin)
function usersList(db: Db) {
  return { users: db.rows('users').map(u => ({ hasPassword: !!String(u.password).trim(), loginId: u.loginId, name: u.name, role: u.role, department: u.department, level: u.level, reportsTo: u.reportsTo, active: u.active })), roles: db.rows('roles').map(r => ({ role: r.role, level: r.level })) };
}

const text100 = (s: any) => { const v = String(s ?? '').slice(0, 100); return /^[=+@]/.test(v) ? ' ' + v : v; };

function usersSave(host: Host, db: Db, req: any) {
  const u = req.user || {};
  const id = String(u.loginId || '').trim();
  if (!/^[A-Za-z0-9._-]{3,30}$/.test(id)) throw new ApiError('Login ID: 3-30 letters, numbers, . _ -');
  if (!db.rows('roles').some(r => lc(r.role) === lc(u.role))) throw new ApiError('Unknown role. Add it to the Roles tab first.');
  const cur = db.rows('users').find(r => lc(r.loginId) === lc(id));
  if (!cur && !u.password) throw new ApiError('Set a password for the new user');
  if (u.password && String(u.password).length < 6) throw new ApiError('Password must be at least 6 characters');
  db.put('users', {
    loginId: cur ? cur.loginId : id, password: u.password ? hashPw(id, String(u.password)) : cur.password,
    name: text100(u.name), role: text100(u.role), department: text100(u.department), level: Number(u.level) || 0,
    reportsTo: text100(u.reportsTo), active: u.active !== false,
  });
  if (u.password) host.cacheRemove('fail:' + lc(id)); // a new password also unlocks the login
}

function changePassword(host: Host, db: Db, user: User, req: any) {
  const u = db.rows('users').find(r => r.loginId === user.loginId)!;
  if (hashPw(u.loginId, String(req.oldPassword)) !== u.password && u.password !== String(req.oldPassword)) throw new ApiError('Current password is wrong');
  if (String(req.newPassword || '').length < 6) throw new ApiError('New password must be at least 6 characters');
  const next = { ...u, password: hashPw(u.loginId, String(req.newPassword)) };
  db.put('users', next);
  host.cachePut('sess:' + req.token, sessionOf(next), SESSION_TTL); // this device stays signed in
}

// ---------------------------------------------------------------- entry points
export function handle(host: Host, req: any): any {
  try {
    if (!req || typeof req !== 'object') throw new ApiError('Bad request');
    if (req.action === 'ping') return { ok: true, pong: true, server: SERVER_VERSION };
    if (!host.read(TABLES.users.sheet).length) throw new ApiError('The Sheet is not set up yet. Run setup() in Apps Script first.', 'SETUP');
    const fresh = () => new Db(host);
    switch (req.action) {
      case 'login': return { ok: true, ...host.withLock(() => login(host, fresh(), req)) };
      case 'logout': host.cacheRemove('sess:' + req.token); return { ok: true };
      case 'stamp': { const who = host.cacheGet('sess:' + req.token); if (!who) throw new ApiError('Session expired. Please log in again.', 'AUTH'); host.cachePut('sess:' + req.token, who, SESSION_TTL); return { ok: true, stamp: host.stamp() }; }
      case 'bootstrap': {
        // Reading does not hold up the people who are saving. Only when somebody typed new rows into the Sheet is the lock needed, to complete them.
        const d = fresh(), b = bootstrap(host, d, authenticate(host, d, req.token), !!req.all, false);
        if (!b.todo) return { ok: true, ...b };
        return { ok: true, ...host.withLock(() => { const d2 = fresh(); return bootstrap(host, d2, authenticate(host, d2, req.token), !!req.all); }) };
      }
      case 'commit': return { ok: true, ...host.withLock(() => { const d = fresh(); return commit(host, d, authenticate(host, d, req.token), String(req.name), req.ops, req.note, String(req.rid || '').slice(0, 60)); }) };
      case 'history': { const d = fresh(); authenticate(host, d, req.token); return { ok: true, ...history(host, String(req.ref)) }; }
      case 'upload': return { ok: true, ...host.withLock(() => { const d = fresh(); return upload(host, d, authenticate(host, d, req.token), req); }) };
      case 'file': {
        const d = fresh(), id = String(req.fileId || '');
        authenticate(host, d, req.token);
        // only files that belong to this system, never anything else in the owner's Drive
        if (!id || !(d.rows('receipts').some(r => r.invoiceFile === id) || d.rows('payments').some(r => r.screenshot === id) || d.rows('pos').some(r => r.poFile === id))) throw new ApiError('This file is not part of the system', 'FORBIDDEN');
        return { ok: true, ...host.readFile(String(req.fileId)) }; }
      case 'changePassword': return host.withLock(() => { const d = fresh(); changePassword(host, d, authenticate(host, d, req.token), req); return { ok: true }; });
      case 'users.list': { const d = fresh(); const u = authenticate(host, d, req.token); need(u, 'users.manage'); return { ok: true, ...usersList(d) }; }
      case 'users.save': return host.withLock(() => {
        const d = fresh();
        const u = authenticate(host, d, req.token); need(u, 'users.manage'); usersSave(host, d, req);
        d.append('log', { id: host.uuid(), time: host.now(), user: u.name, role: u.role, action: 'users.save', event: '', ref: '', detail: 'user ' + String(req.user?.loginId) });
        host.bumpStamp();
        return { ok: true, ...usersList(d) };
      });
      default: throw new ApiError('Unknown request');
    }
  } catch (e: any) {
    if (e instanceof ApiError) return { ok: false, error: e.message, code: e.code };
    return { ok: false, error: 'Server error: ' + (e?.message || e), code: 'SERVER' };
  }
}

/**
 * Create the tabs/headers and (on a fresh Sheet) the starting configuration. Never overwrites existing rows.
 * `extra` lets tests pre-fill tables; the shipped app starts with no business data at all.
 */
/**
 * Settings rows that earlier releases created for a PO letterhead (the PO no longer has one). setup() deletes them when
 * they are still blank or exactly as that release pre-filled them; anything you typed yourself is left alone (it is just unused).
 */
const OLD_LETTERHEAD_ROWS: Record<string, string[]> = {
  CompanyLegalName: ['', 'Little Nap Recliners', 'Little Nap Subhav India Pvt. Ltd.'],
  CompanyAddress: ['', 'Shree Shubham Logistics Park, 27-28, AB Road Bypass|Dewas, Indore, Madhya Pradesh 455001, India'],
  CompanyGSTIN: ['', '23AAFCL2047L1ZK'], CompanyCIN: ['', 'U36999MP2022PTC063150'], CompanyPhone: ['', '+91 62320 05722'],
  CompanyEmail: ['', 'inquiry@lnsindia.co.in'], CompanyWebsite: ['', 'www.lnsindia.co.in'],
  DeliverTo: ['', 'Little Nap Subhav Manufacturing Plant, Shree Shubham Logistics Park, 27-28, AB Road Bypass, Dewas, Madhya Pradesh 455001'],
};

/** Column headers renamed in later releases: [tab, old header, new header]. Applied in place so no data is lost. */
const RENAMED_HEADERS: [string, string, string][] = [['POLines', 'Price Query to HO', 'Price Query to Admin']];

/**
 * The CA and HO roles were merged into Admin. On an existing sheet this (once, safely):
 *  - gives Admin the "Approves POs above Rs" limit that CA had, and deletes the CA and HO rows from the Roles tab
 *  - turns real users that had the CA/HO role into Admin, and removes the demo.ca / demo.ho sample logins
 *  - renames "Pending CA" POs to "Pending Admin" and the CA step of every approval route to Admin
 * It does nothing once no CA/HO role is left.
 */
function mergeCaHoIntoAdmin(host: Host) {
  const db = new Db(host);
  const old = db.rows('roles').filter(r => /^(ca|ho)$/i.test(String(r.role).trim()));
  if (!old.length) return;
  const now = host.now();
  const ca = old.find(r => /^ca$/i.test(String(r.role).trim()));
  const admin = db.rows('roles').find(r => lc(r.role) === 'admin');
  if (admin && String(admin.approvesAbove).trim() === '') {
    const limit = ca && String(ca.approvesAbove).trim() !== '' ? ca.approvesAbove : '1000000';
    db.touch('roles', { ...admin, approvesAbove: limit });
  }
  const users = db.rows('users');
  const gone = users.filter(u => /^(ca|ho)$/i.test(String(u.role).trim()) && lc(u.loginId).indexOf('demo.') === 0);
  users.filter(u => /^(ca|ho)$/i.test(String(u.role).trim()) && gone.indexOf(u) < 0).forEach(u => db.touch('users', { ...u, role: 'Admin', level: 5 }));
  for (const p of db.rows('pos')) {
    const route = String(p.route).split(',').map(x => (lc(x) === 'ca' ? 'Admin' : x)).join(',');
    const status = lc(p.status) === 'pending ca' ? 'Pending Admin' : p.status;
    if (route !== p.route || status !== p.status) db.touch('pos', { ...p, route, status, _v: (p._v || 0) + 1, _at: now, _by: 'migration' });
  }
  gone.sort((a, b) => b.__row - a.__row).forEach(u => host.remove(def('users').sheet, u.__row));
  old.sort((a, b) => b.__row - a.__row).forEach(r => host.remove(def('roles').sheet, r.__row));
}

/** Standard roles whose "Screens" cell is still empty (an older sheet) get their starting menu. Never overwrites a value. */
function fillDefaultScreens(host: Host) {
  const db = new Db(host);
  for (const r of db.rows('roles')) {
    const def_ = DEFAULT_SCREENS[String(r.role).trim()];
    const cell = String(r.screens ?? '').trim();
    const norm = (xs: string[]) => xs.map(x => x.trim().toLowerCase()).sort().join('|');
    const wasStarting = (PREVIOUS_DEFAULT_SCREENS[String(r.role).trim()] ?? []).some(old => norm(old) === norm(cell.split(/[,;|]/)));
    if (def_ && (!cell || wasStarting)) db.touch('roles', { ...r, screens: def_.join(', ') });
  }
}

/** Rewrite every date cell in the Sheet in the one standard form DD-MMM-YYYY (timestamps: DD-MMM-YYYY HH:mm:ss, Indian time). Safe to repeat. */
function standardiseDates(host: Host) {
  for (const k of Object.keys(TABLES) as TableKey[]) {
    const d = def(k);
    const dateCols = allCols(d).filter(c => c.type === 'date' || c.type === 'datetime');
    if (!dateCols.length) continue;
    for (const r of host.read(d.sheet)) {
      const patch: Record<string, string> = {};
      for (const c of dateCols) {
        const v = r[c.header];
        if (v === '' || v == null) continue;
        const want = c.type === 'date' ? showDate(v) : showDateTime(parseDateTime(v));
        if (want !== String(v)) patch[c.header] = want;
      }
      if (Object.keys(patch).length) host.update(d.sheet, r.__row, patch);
    }
  }
}

export function setup(host: Host, extra?: Partial<Record<TableKey, any[]>>): string {
  const keys = Object.keys(TABLES) as TableKey[];
  for (const [sheet, from, to] of RENAMED_HEADERS) host.renameHeader(sheet, from, to);
  for (const k of keys) {
    const d = def(k);
    const cols = allCols(d);
    host.ensureSheet(d.sheet, cols.map(c => c.header), cols.filter(c => c.type === 'text' || c.type === 'date' || c.type === 'datetime').map(c => c.header), d.color);
  }
  const db = new Db(host);
  const fill = (rows: Partial<Record<TableKey, any[]>>) => {
    for (const k of Object.keys(rows) as TableKey[]) {
      if (db.rows(k).length) continue; // never overwrite existing data
      for (const r of rows[k]!) db.put(k, def(k).kind === 'data' ? { ...r, _v: 1, _at: host.now(), _by: 'setup' } : r);
    }
  };
  if (extra) fill(extra);
  fill(configSeed());
  // An older sheet may lack newer Settings rows: add the missing ones (never touching existing values)
  for (const s of configSeed().settings!) if (!db.find('settings', s.key)) db.put('settings', s);
  const stale = db.rows('settings').filter(r => OLD_LETTERHEAD_ROWS[r.key] && OLD_LETTERHEAD_ROWS[r.key].indexOf(r.value) >= 0);
  stale.sort((a, b) => b.__row - a.__row).forEach(r => host.remove(def('settings').sheet, r.__row)); // bottom-up so row numbers stay valid
  mergeCaHoIntoAdmin(host);
  fillDefaultScreens(host);
  standardiseDates(host);
  tidy(host);
  return 'Setup complete.';
}

/**
 * Fill the empty business tabs with realistic SAMPLE data (plus six demo.* logins) so the system can be explored.
 * Refuses if the sheet already holds any business data.
 */
export function loadSample(host: Host, today: string, full = false): string {
  const db = new Db(host);
  if (DATA_TABLES.some(k => db.rows(k).length > 0)) return 'Not loaded: the spreadsheet already has data. Sample data is only added to an empty system.';
  const data = sampleData(today) as Record<string, any[]>;
  // Normally only the master data (vendors, items, price lists); `full` (tests) also adds POs, receipts, payments and stock
  const keys = (Object.keys(data) as TableKey[]).filter(k => full || k === 'vendors' || k === 'items' || k === 'prices');
  for (const k of keys) for (const r of data[k]) db.put(k, r);
  for (const u of sampleUsers()) if (!db.rows('users').some(x => lc(x.loginId) === lc(u.loginId))) db.put('users', u);
  host.bumpStamp();
  return (full ? 'Sample data loaded: 7 vendors, 12 items, 19 vendor prices, 10 POs, receipts, payments, stock movements. '
    : 'Sample data loaded: 7 vendors, 12 items and 19 vendor prices (no POs, receipts, payments or stock - you create those). ')
    + 'Log in with demo.purchase / demo.factory / demo.accounts / demo.store (password Demo@1234), and use your own admin login for the Admin parts. '
    + 'Remove everything with clearAllDataBeforeGoingLive() before real use.';
}

/** Delete ALL business data (every row of the data tabs and the Log) and the demo.* logins. Keeps Users, Roles and Settings. */
export function clearAllData(host: Host): number {
  let n = 0;
  const wipe = (sheet: string) => {
    const rows = host.read(sheet);
    rows.sort((a, b) => b.__row - a.__row).forEach(r => { host.remove(sheet, r.__row); n++; });
  };
  DATA_TABLES.forEach(k => wipe(def(k).sheet));
  wipe(def('log').sheet);
  host.read(def('users').sheet).filter(u => lc(u[def('users').cols[0].header]).indexOf(SAMPLE_USER_PREFIX) === 0)
    .sort((a, b) => b.__row - a.__row).forEach(u => { host.remove(def('users').sheet, u.__row); n++; });
  host.bumpStamp();
  return n;
}

export { DATA_TABLES };
