import { ReactNode, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CircleAlert, CircleCheck, Search, X } from 'lucide-react';
import { fmtDate, inr, num, today } from './utils';
import { actions, fetchFile, loadFullHistory, uploadFile, useAuth, useSnap, useStore } from './store';
import { poValue, otherNames, stockOnHand } from './domain';
import type { AppState, PurchaseOrder } from './types';

// ------------------------------------------------------------------ messages & questions
// Drawn by the app itself: the browser's own alert / prompt boxes are blocked inside embedded previews, so errors and questions got lost there.
interface AskField { key: string; label: string; type?: 'text' | 'password'; hint?: string; required?: boolean; value?: string }
interface Question { title: string; text?: string; yes?: string; no?: string; danger?: boolean; fields?: AskField[]; resolve: (v: Record<string, string> | null) => void }
let overlay: { toasts: { id: number; text: string; bad: boolean }[]; ask: Question | null } = { toasts: [], ask: null };
const subs = new Set<() => void>();
const setOverlay = (p: Partial<typeof overlay>) => { overlay = { ...overlay, ...p }; subs.forEach(f => f()); };
let toastNo = 0;
const closeToast = (id: number) => setOverlay({ toasts: overlay.toasts.filter(t => t.id !== id) });
export function toast(text: string, bad = false) {
  const id = ++toastNo;
  setOverlay({ toasts: [...overlay.toasts.filter(t => t.text !== text).slice(-2), { id, text, bad }] });
  setTimeout(() => closeToast(id), bad ? 9000 : 4000);
}
/** Ask something in a box. Resolves to the typed values, or null when cancelled. */
export const ask = (q: Omit<Question, 'resolve'>) => new Promise<Record<string, string> | null>(resolve => setOverlay({ ask: { ...q, resolve } }));
export const sure = async (title: string, text?: string, yes = 'Yes', danger = false) => (await ask({ title, text, yes, danger })) !== null;

export function Overlays() {
  const o = useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f); }; }, () => overlay);
  return (
    <>
      {o.ask && <Dialog key={o.ask.title} q={o.ask} />}
      <div className="toasts" role="status" aria-live="polite">{o.toasts.map(t => (
        <div key={t.id} className={'toast' + (t.bad ? ' bad' : '')}>{t.bad ? <CircleAlert size={19} /> : <CircleCheck size={19} />}<span>{t.text}</span><button aria-label="Close message" onClick={() => closeToast(t.id)}><X size={17} /></button></div>
      ))}</div>
    </>
  );
}
function Dialog({ q }: { q: Question }) {
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries((q.fields ?? []).map(f => [f.key, f.value ?? ''])));
  const close = (r: Record<string, string> | null) => { setOverlay({ ask: null }); q.resolve(r); };
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') close(null); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); });
  const missing = (q.fields ?? []).some(f => f.required && !v[f.key].trim());
  return (
    <div className="shade" onMouseDown={e => { if (e.target === e.currentTarget) close(null); }}>
      <form className="dialog" role="dialog" aria-modal="true" aria-label={q.title} onSubmit={e => { e.preventDefault(); if (!missing) close(v); }}>
        <h3>{q.title}</h3>
        {q.text && <p>{q.text}</p>}
        {(q.fields ?? []).map((f, i) => <Field key={f.key} label={f.label} hint={f.hint}><input type={f.type ?? 'text'} autoFocus={i === 0} value={v[f.key]} onChange={e => setV({ ...v, [f.key]: e.target.value })} /></Field>)}
        <div className="row">
          <button type="button" className="btn" onClick={() => close(null)}>{q.no ?? 'Cancel'}</button>
          <button className={'btn primary' + (q.danger ? ' danger' : '')} autoFocus={!q.fields?.length} disabled={missing}>{q.yes ?? 'OK'}</button>
        </div>
      </form>
    </div>
  );
}

/** Run an action (sync or async) and show any error to the user. Resolves true on success. */
export async function run(fn: () => unknown, done?: string): Promise<boolean> {
  try { await fn(); if (done) toast(done); return true; } catch (e) { toast((e as Error).message, true); return false; }
}

/** A button that saves: it waits for the answer, so a double tap never saves twice. */
export function SaveButton({ onClick, children, disabled, className = 'btn primary' }: { onClick: () => unknown; children: ReactNode; disabled?: boolean; className?: string }) {
  const [busy, setBusy] = useState(false);
  return <button className={className} disabled={disabled || busy} onClick={async () => { setBusy(true); try { await onClick(); } finally { setBusy(false); } }}>{busy ? 'Saving…' : children}</button>;
}

/** Older, finished records are loaded only when somebody asks for them. */
export function Older() {
  const snap = useSnap();
  const [busy, setBusy] = useState(false);
  if (!snap.partial) return null;
  return <p className="mut small older">Finished work before {fmtDate(snap.cutoff)} is not shown. <button className="btn sm" disabled={busy} onClick={async () => { setBusy(true); await run(loadFullHistory); setBusy(false); }}>{busy ? 'Loading…' : 'Show older'}</button></p>;
}

export const go = (path: string) => { location.hash = '#' + path; };

export function Link({ to, children, className }: { to: string; children: ReactNode; className?: string }) {
  return <a href={'#' + to} className={className}>{children}</a>;
}

const TONE: Record<string, string> = {
  Draft: 'gray', 'Pending Factory Head': 'amber', 'Pending Admin': 'amber', Rejected: 'red', Approved: 'blue',
  'Sent to Vendor': 'blue', 'Partially Received': 'purple', 'Received – payment open': 'purple', Closed: 'green',
  Requested: 'amber', 'Advance Paid': 'green', 'Fully Paid': 'green', Delay: 'red', MSME: 'orange',
  Open: 'amber', Resolved: 'green', Active: 'green', Off: 'red', Archived: 'gray',
};
export const Badge = ({ children }: { children: string }) => <span className={'badge ' + (TONE[children] ?? 'gray')}>{children}</span>;

export const Card = ({ title, actions, children }: { title?: ReactNode; actions?: ReactNode; children: ReactNode }) => (
  <section className="card">
    {(title || actions) && <header className="card-h"><h3>{title}</h3><div>{actions}</div></header>}
    {children}
  </section>
);

export function Stat({ label, value, tone, sub, to, onClick, on }: { label: string; value: ReactNode; tone?: string; sub?: string; to?: string; onClick?: () => void; on?: boolean }) {
  const cls = 'stat ' + (tone ?? '') + (on ? ' on' : '');
  const body = <><div className="stat-l">{label}</div><div className="stat-v">{value}</div>{sub && <div className="stat-s">{sub}</div>}</>;
  return to ? <a className={cls} href={'#' + to}>{body}</a> : onClick ? <button type="button" className={cls} aria-pressed={!!on} onClick={onClick}>{body}</button> : <div className={cls}>{body}</div>;
}

/** Tap anywhere on a row; its own links and buttons keep working. */
export const tap = (fn: () => void) => ({ className: 'click', onClick: (e: { target: EventTarget }) => { if (!(e.target as Element).closest('a,button,input,select,label')) fn(); } });

/** Things needed only sometimes: one line until it is tapped. */
export const More = ({ title, open, children }: { title: ReactNode; open?: boolean; children: ReactNode }) => (
  <details className="more" open={open}><summary>{title}</summary><div>{children}</div></details>
);

/** Page title with a line of explanation and the page's main buttons. */
export const PageHead = ({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) => (
  <div className="page-h"><div><h2>{title}</h2>{sub && <p>{sub}</p>}</div>{children && <div className="row">{children}</div>}</div>
);

/** A table that turns into cards on a phone: every cell then shows its own column name. */
export function Table({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    box.current?.querySelectorAll('table').forEach(t => {
      const heads = [...(t.tHead?.rows[0]?.cells ?? [])].map(h => h.textContent ?? '');
      [...t.tBodies].forEach(b => [...b.rows].forEach(r => {
        let c = 0, first = true;
        [...r.cells].forEach(td => {
          const span = td.colSpan;
          td.dataset.label = span > 1 ? '' : heads[c] ?? '';
          td.classList.toggle('first', first && td.textContent !== '' && !td.querySelector('input'));
          if (td.textContent !== '' && !td.querySelector('input')) first = false;
          c += span;
        });
      }));
    });
  });
  return <div className="tablewrap" ref={box}>{children}</div>;
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (t: T) => void; tabs: { id: T; label: string; count?: number }[] }) {
  return <div className="seg" role="tablist">{tabs.map(t => <button key={t.id} role="tab" aria-selected={value === t.id} className={value === t.id ? 'on' : ''} onClick={() => onChange(t.id)}>{t.label}{t.count ? <span className="pill">{t.count}</span> : null}</button>)}</div>;
}
export const SearchBox = ({ value, onChange, placeholder, onEnter }: { value: string; onChange: (v: string) => void; placeholder: string; onEnter?: () => void }) => (
  <div className="search"><Search size={18} /><input type="search" aria-label={placeholder} placeholder={placeholder} value={value} onChange={e => onChange(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') onEnter?.(); }} /></div>
);

/** Items whose name, code or category contains every typed word. */
export const findItems = (s: AppState, q: string, inStock?: boolean) => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean), names = otherNames(s);
  return s.items.filter(i => i.active && words.every(w => `${i.name} ${i.code ?? ''} ${i.category} ${names.get(i.id) ?? ''}`.toLowerCase().includes(w)) && (!inStock || stockOnHand(s, i.id) > 0)).slice(0, 40);
};
/** Find an item by typing part of its name or code (a drop-down with a thousand items is unusable). */
export function ItemPicker({ onPick, inStock, placeholder = 'Type an item name or code…', clear = true, value = '' }: { onPick: (id: string) => void; inStock?: boolean; placeholder?: string; clear?: boolean; value?: string }) {
  const s = useStore();
  const [q, setQ] = useState(value), [open, setOpen] = useState(false), [hi, setHi] = useState(0);
  const id = useId();
  const list = open ? findItems(s, q, inStock) : [];
  const pick = (k: number) => { const i = list[k]; if (!i) return; onPick(i.id); setQ(clear ? '' : i.name); setOpen(false); };
  return (
    <div className="pick">
      <input role="combobox" aria-expanded={open} aria-controls={id} aria-label={placeholder} autoComplete="off" placeholder={placeholder} value={q}
        onFocus={() => { setOpen(true); setHi(0); }} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={e => { setQ(e.target.value); setOpen(true); setHi(0); }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setHi(Math.min(hi + 1, list.length - 1)); } else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(Math.max(hi - 1, 0)); }
          else if (e.key === 'Enter') { e.preventDefault(); pick(hi); } else if (e.key === 'Escape') setOpen(false);
        }} />
      {open && <ul id={id} role="listbox">{list.length === 0 ? <li className="mut">{inStock ? 'Nothing in stock matches' : 'No item matches'}</li> : list.map((i, k) => (
        <li key={i.id} role="option" aria-selected={k === hi} className={k === hi ? 'hi' : ''} onMouseEnter={() => setHi(k)} onMouseDown={e => { e.preventDefault(); pick(k); }}>
          <span>{i.name}<small>{[i.code, i.category].filter(Boolean).join(' · ')}</small></span><span className="nw">{num(stockOnHand(s, i.id))} {i.unit}</span></li>
      ))}</ul>}
    </div>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;

export const Field = ({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) => (
  <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>
);

/** File chooser. The file is uploaded to Google Drive only when the form is submitted. */
export function FileInput({ onChange, label }: { onChange: (f?: File) => void; label: string }) {
  return (
    <Field label={label}>
      <input type="file" accept="image/*,application/pdf" onChange={e => onChange(e.target.files?.[0])} />
    </Field>
  );
}

/** Opens a file stored in Google Drive (fetched through the app, so no Google sign-in is needed). */
export function FileLink({ id, label = 'View' }: { id?: string; label?: string }) {
  if (!id) return <span className="mut">—</span>;
  return (
    <a href="#" onClick={async e => {
      e.preventDefault();
      const w = window.open('', '_blank');
      try {
        const f = await fetchFile(id);
        const bytes = Uint8Array.from(atob(f.base64), c => c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: f.mime }));
        if (w) w.location.href = url; else window.open(url, '_blank');
      } catch (err) { w?.close(); toast((err as Error).message, true); }
    }}>{label}</a>
  );
}

/** Inline payment form: amount, date, optional/required screenshot (uploaded to Drive on submit). */
export function PayForm({ max, defaultAmount, requireShot, extra, folder, onSubmit, onCancel, submitLabel = 'Mark as paid' }: {
  max?: number; defaultAmount: number; requireShot?: boolean; extra?: ReactNode; folder: string;
  onSubmit: (amount: number, date: string, fileId?: string) => unknown; onCancel: () => void; submitLabel?: string;
}) {
  const [amount, setAmount] = useState(defaultAmount);
  const [date, setDate] = useState(today());
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  return (
    <div className="payform">
      <Field label="Amount paid" hint={max !== undefined ? `Up to ${inr(max)}` : undefined}>
        <input type="number" min={0} step="0.01" value={amount} onChange={e => setAmount(+e.target.value)} />
      </Field>
      <Field label="Payment date"><DateInput value={date} onChange={setDate} /></Field>
      <FileInput onChange={setFile} label={requireShot ? 'Payment screenshot (attach)' : 'Payment screenshot (optional)'} />
      {extra}
      <div className="row">
        <button className="btn primary" disabled={busy} onClick={async () => {
          if (requireShot && !file) { toast('Attach the payment screenshot', true); return; }
          if (!(amount > 0) || (max !== undefined && amount > max + 0.005)) { toast(max !== undefined ? `Enter an amount up to ${inr(max)}` : 'Enter the amount', true); return; }
          setBusy(true);
          try {
            const fileId = await uploadFile(file, folder);
            await onSubmit(amount, date, fileId);
          } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); }
        }}>{busy ? 'Saving…' : submitLabel}</button>
        <button className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** Date field that always shows DD-MMM-YYYY (the browser's own date box follows the phone/PC language instead). Click to pick from the calendar. */
export function DateInput({ value, onChange }: { value: string; onChange: (iso: string) => void }) {
  return (
    <span className="dateinput">
      <input readOnly value={value ? fmtDate(value) : ''} placeholder="DD-MMM-YYYY" />
      <input type="date" className="dp" value={value} aria-label="Pick date"
        onClick={e => { try { (e.currentTarget as any).showPicker?.(); } catch { /* older browsers open on their own */ } }}
        onChange={e => onChange(e.target.value)} />
    </span>
  );
}

const approvePo = async (po: PurchaseOrder) => { if (await sure(`Approve ${po.poNo}?`, `Value ${inr(poValue(po))} before tax.`, 'Approve')) run(() => actions.approve(po.id, ''), `${po.poNo} approved`); };
const rejectPo = async (po: PurchaseOrder) => {
  const r = await ask({ title: `Reject ${po.poNo}?`, text: 'It goes back to Purchase to be corrected.', yes: 'Reject', danger: true, fields: [{ key: 'why', label: 'Reason (optional)' }] });
  if (r) run(() => actions.reject(po.id, r.why.trim()), `${po.poNo} sent back to Purchase`);
};

/** Approve / Not approved straight from a list - no need to open the PO. Shown only to the role whose turn it is. */
export function QuickApprove({ po }: { po: PurchaseOrder }) {
  const { can, role } = useAuth();
  if (!can('po.approve') || po.status !== 'Pending ' + role) return null;
  return (
    <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
      <button className="btn sm primary" onClick={() => { approvePo(po); }}>Approve</button>
      <button className="btn sm danger" onClick={() => rejectPo(po)}>Reject</button>
    </span>
  );
}
