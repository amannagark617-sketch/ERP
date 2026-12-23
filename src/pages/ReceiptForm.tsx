import { useState } from 'react';
import { actions, uploadFile, useAuth, useStore } from '../store';
import { advanceAvailable, computeReceipt, itemName, itemOf, itemTax, lineName, maxReceive, pendingQty, receivedQty, sameLine, stockOnHand, vendorOf } from '../domain';
import { Receipt } from '../types';
import { Card, DateInput, Field, FileInput, Link, go, run, SaveButton, Table, toast } from '../ui';
import { QtyHelp, scanStep } from '../QtyHelp';
import { q6 } from '../shared/pack';
import Scanner, { ScanResult } from '../Scanner';
import { matchScan, resolveScan } from '../scan';
import { fmtDate, inr, num, round2, today } from '../utils';

interface Row { itemId: string; brand: string; selected: boolean; qty: number; tax: number }

/**
 * Receiving checklist for ONE PO. Every PO line is loaded and listed; the storekeeper ticks what arrived (one tap = received in full),
 * corrects the quantity where less came, and sees at once what stays pending with the vendor.
 * `inline` = shown under the PO on the Goods Receipt desk; otherwise it is a page of its own.
 */
export default function ReceiptForm({ poId, inline, onDone }: { poId: string; inline?: boolean; onDone?: (grn: string) => void }) {
  const s = useStore();
  const { can, sees } = useAuth();
  const [file, setFile] = useState<File>();
  const [saving, setSaving] = useState(false);
  const po = s.pos.find(p => p.id === poId);
  const [invoiceNo, setInvoiceNo] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(today());
  const [receivedDate, setReceivedDate] = useState(today());
  const [more, setMore] = useState(false);
  const [rows, setRows] = useState<Row[]>(() =>
    (po?.lines ?? []).map(l => ({ itemId: l.itemId, brand: l.brand, selected: false, qty: 0, tax: itemTax(s, l.itemId) })));
  const [choice, setChoice] = useState<number[]>([]); // a scanned barcode that fits several brands on this PO
  const [queryNote, setQueryNote] = useState('');

  if (!po) return <p>PO not found.</p>;
  if (!can('receipt.create')) return <div className="note">Your role cannot receive goods.</div>;
  if (po.status !== 'Sent to Vendor' && po.status !== 'Approved') return <div className="warn">This PO is not approved yet, so goods cannot be received against it.</div>;

  const vendor = vendorOf(s, po.vendorId)!;
  const price = (r: { itemId: string; brand: string }) => po.lines.find(l => sameLine(l, r))!.price;
  const pendingNow = (r: Row) => pendingQty(s, po, r);
  const set = (i: number, patch: Partial<Row>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const setQty = (i: number, q: number) => {
    const r = rows[i];
    const cap = maxReceive(s, po, r);
    if (q > cap) toast(`At most ${num(cap)} can be received here. For more, ask the Admin.`, true);
    const qty = Math.max(0, Math.min(cap, Number.isFinite(q) ? q : 0));
    set(i, { qty, selected: qty > 0 });
  };
  // Scanning a piece = 1 more received on that line (a roll = the whole roll), never more than what is pending
  const addScanned = (i: number): ScanResult => {
    setChoice([]);
    const r = rows[i], pend = pendingNow(r);
    if (r.qty >= pend) return { ok: false, text: pend === 0 ? `${lineName(s, r)} was already received in full` : `${lineName(s, r)}: all ${num(pend)} pending are already counted` };
    const step = scanStep(itemOf(s, r.itemId));
    if (!step) return { ok: true, text: `${lineName(s, r)}: type how much came, below` };
    const next = Math.min(pend, q6(r.qty + step));
    setQty(i, next);
    return { ok: true, text: `${lineName(s, r)} · ${num(next)} of ${num(pend)}` };
  };
  const onCode = (code: string): ScanResult => {
    const hits = resolveScan(s, code);
    if (!hits.length) return { ok: false, text: `“${code}” is not linked to any item. Tick the item below, or ask the Admin to add the barcode.` };
    const on = matchScan(hits, rows);
    if (!on.length) return { ok: false, text: `${lineName(s, { itemId: hits[0].itemId, brand: hits[0].brand ?? '' })} is not on this PO` };
    const left = on.filter(r => pendingNow(r) - r.qty > 0);
    if (left.length > 1) { setChoice(left.map(r => rows.indexOf(r))); return { ok: true, text: 'This code is used for more than one brand on the PO – choose which one below' }; }
    return addScanned(rows.indexOf(left[0] ?? on[0]));
  };
  const after = (r: Row) => Math.max(0, q6(pendingNow(r) - (r.selected ? r.qty : 0)));

  const picked = rows.filter(r => r.selected && r.qty > 0);
  const totals = computeReceipt(picked.map(r => ({ qty: r.qty, price: price(r), taxRate: r.tax })));
  const advance = Math.min(totals.grandTotal, advanceAvailable(s, po.id));
  const invTotal = totals.grandTotal; // the total is always calculated from PO price x received quantity
  const open = rows.filter(r => pendingNow(r) > 0);
  const stillQty = q6(rows.reduce((a, r) => a + after(r), 0));
  const stillValue = round2(rows.reduce((a, r) => a + after(r) * price(r), 0));
  const short = picked.filter(r => after(r) > 0);

  const submit = async () => {
    if (!invoiceNo.trim()) { toast('Enter the invoice / challan number from the vendor’s paper', true); return; }
    setSaving(true);
    let grn = '';
    const ok = await run(async () => {
      const invoiceFile = await uploadFile(file, po.poNo);
      await actions.createReceipt({
        poId: po.id, invoiceNo, invoiceDate, receivedDate, invoiceTotal: invTotal, invoiceFile,
        lines: picked.map(r => ({ itemId: r.itemId, brand: r.brand, qty: r.qty, taxRate: r.tax })),
      });
      grn = '';
    });
    setSaving(false);
    if (!ok) return;
    if (onDone) onDone(grn); else go(`/pos/${po.id}`);
  };
  const refer = async (r: Row) => {
    if (!queryNote.trim()) { toast('Describe the price difference first', true); return; }
    if (await run(() => actions.raiseQuery(po.id, { itemId: r.itemId, brand: r.brand }, queryNote.trim()), 'Sent to the Admin')) setQueryNote('');
  };

  const body = (
    <>
      <Scanner onCode={onCode} hint="Scan each piece as you unload it, or tick the items below." />
      {choice.length > 0 && <div className="row" style={{ marginBottom: 8 }}>{choice.map(i => <button key={i} className="btn" onClick={() => addScanned(i)}>{lineName(s, rows[i])}</button>)}</div>}
      <div className="recv-bar">
        <div>
          <b>{picked.length}</b> of <b>{open.length}</b> ticked
          <div className="recv-progress"><i style={{ width: open.length ? `${(picked.length / open.length) * 100}%` : '100%' }} /></div>
        </div>
        <span className="row" style={{ gap: 8 }}>
          <button className="btn sm primary" onClick={() => setRows(rows.map(r => ({ ...r, selected: pendingNow(r) > 0, qty: pendingNow(r) })))}>Everything arrived</button>
          <button className="btn sm" onClick={() => setRows(rows.map(r => ({ ...r, selected: false, qty: 0 })))}>Clear</button>
        </span>
      </div>

      <Table><table className="recv">
        <thead><tr>
          <th></th><th>Item</th><th className="r">Ordered</th><th className="r">Already in</th><th className="r">Pending</th><th>Received now</th>
          <th className="r">Short</th><th className="r">In stock → after</th><th>Tax</th><th className="r">Amount</th>
        </tr></thead>
        <tbody>{rows.map((r, i) => {
          const pend = pendingNow(r);
          const done = pend === 0;
          const have = stockOnHand(s, r.itemId, r.brand);
          return (
            <tr key={r.itemId + '|' + r.brand} className={done ? 'sub' : r.selected ? 'picked' : ''}>
              <td><input type="checkbox" className="big" checked={r.selected} disabled={done}
                onChange={e => (e.target.checked ? setQty(i, pend) : setQty(i, 0))} aria-label={`Received ${lineName(s, r)}`} /></td>
              <td><b>{itemName(s, r.itemId)}</b>{r.brand && <span className="brandtag">{r.brand}</span>}<div className="mut" style={{ fontSize: 12 }}>@ {inr(price(r))}</div></td>
              <td className="r nw"><span>{num(po.lines.find(l => sameLine(l, r))!.qty)} <span className="mut small">{itemOf(s, r.itemId)?.unit}</span></span></td>
              <td className="r">{num(receivedQty(s, po.id, r.itemId, r.brand))}</td>
              <td className="r"><b>{num(pend)}</b></td>
              <td>{done ? <span className="ok">complete</span> : (
                <span className="stepper">
                  <button type="button" onClick={() => setQty(i, r.qty - 1)} aria-label="less">−</button>
                  <input type="number" step="any" inputMode="decimal" min={0} value={r.qty || ''} placeholder="0" onChange={e => setQty(i, +e.target.value)} />
                  <button type="button" onClick={() => setQty(i, r.qty + 1)} aria-label="more">+</button>
                  <button type="button" className="full" onClick={() => setQty(i, pend)} title="Received the full pending quantity">All</button>
                  <QtyHelp item={s.items.find(x => x.id === r.itemId)} onQty={q => setQty(i, q)} />
                </span>
              )}</td>
              <td className="r">{done ? '—' : after(r) > 0 ? <span className="bad"><b>{num(after(r))}</b><div style={{ fontSize: 12 }}>{inr(after(r) * price(r))}</div></span> : r.qty > pend ? <span className="warnc">{num(q6(r.qty - pend))} extra</span> : <span className="ok">0</span>}</td>
              <td className="r mut">{num(have)} → <b style={{ color: 'var(--ink)' }}>{num(have + (r.selected ? r.qty : 0))}</b></td>
              <td className="mut">{r.tax}%</td>
              <td className="r">{r.selected ? inr(r.qty * price(r)) : '—'}</td>
            </tr>
          );
        })}</tbody>
      </table></Table>

      {more && picked.length > 0 && (
        <div className="note" style={{ marginTop: 12 }}>
          Price on the bill is different? Tell the Admin:
          <div className="row" style={{ marginTop: 6 }}>
            <input placeholder="e.g. Invoice shows 2,500 vs PO 2,400" value={queryNote} onChange={e => setQueryNote(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
            {picked.map(r => <button key={r.itemId + '|' + r.brand} className="btn sm" onClick={() => refer(r)}>Refer {lineName(s, r)}</button>)}
          </div>
        </div>
      )}

      <div className={'recv-sum ' + (stillQty > 0 && picked.length ? 'short' : '')}>
        {picked.length === 0 ? <span className="mut">Tick the items that arrived.</span> : stillQty > 0 ? (
          <span><b>{short.length || ''}</b> {short.length ? `short · ` : ''}<b>{num(stillQty)}</b> still pending from {vendor.name} · {inr(stillValue)}</span>
        ) : <span className="ok"><b>Complete.</b> Nothing stays pending.</span>}
        <span className="recv-total">Received: <b>{inr(totals.grandTotal)}</b> <span className="mut">(tax {inr(totals.taxTotal)}{advance > 0 && sees('Accounts') ? `, advance adjusted ${inr(advance)} → payable ${inr(totals.grandTotal - advance)}` : ''})</span></span>
      </div>

      <div className="recv-invoice">
        <Field label="Invoice / challan no. *"><input value={invoiceNo} onChange={e => setInvoiceNo(e.target.value)} placeholder="from the vendor’s paper" /></Field>
        <Field label="Received on"><DateInput value={receivedDate} onChange={setReceivedDate} /></Field>
        <button className="btn sm" onClick={() => setMore(!more)}>{more ? 'Less' : 'Invoice date, copy, wrong price'}</button>
        <button className="btn primary big" disabled={!picked.length || saving} onClick={submit}>{saving ? 'Saving…' : `Add to inventory${picked.length ? ` (${picked.length} item${picked.length > 1 ? 's' : ''})` : ''}`}</button>
      </div>
      {more && (
        <div className="form2" style={{ marginTop: 10 }}>
          <Field label="Invoice date"><DateInput value={invoiceDate} onChange={setInvoiceDate} /></Field>
          <FileInput onChange={setFile} label="Invoice copy / photo (optional, saved to Google Drive)" />
        </div>
      )}
    </>
  );

  if (inline) return <div className="recv-inline">{body}</div>;
  return (
    <>
      <div className="page-h"><h2>Receive goods – {po.poNo}</h2><Link to="/receipts" className="btn sm">Back</Link></div>
      <p className="mut">{vendor.name} · Expected {fmtDate(po.expectedDate)}</p>
      <Card>{body}</Card>
    </>
  );
}

/** Goods sent back, or a quantity typed wrong: type what really stayed. Stock and the amount to pay change together. */
export function CorrectReceipt({ r, onClose }: { r: Receipt; onClose: () => void }) {
  const s = useStore();
  const [qty, setQty] = useState<Record<string, string>>({}), [why, setWhy] = useState('');
  const k = (l: { itemId: string; brand: string }) => l.itemId + '|' + l.brand;
  const lines = r.lines.filter(l => l.qty > 0), keep = lines.map(l => ({ ...l, qty: qty[k(l)] === undefined || qty[k(l)] === '' ? l.qty : +qty[k(l)] }));
  return (
    <div className="payform" style={{ maxWidth: 560 }}>
      <b>What really stayed in the store?</b>
      {lines.map(l => <Field key={k(l)} label={`${lineName(s, l)} (received ${num(l.qty)} ${itemOf(s, l.itemId)?.unit ?? ''})`}><input type="number" min={0} max={l.qty} step="any" inputMode="decimal" placeholder={String(l.qty)} value={qty[k(l)] ?? ''} onChange={e => setQty({ ...qty, [k(l)]: e.target.value })} /></Field>)}
      <Field label="Reason"><input list="fix-why" value={why} onChange={e => setWhy(e.target.value)} /><datalist id="fix-why">{['Sent back to vendor', 'Damaged on arrival', 'Typed wrong'].map(x => <option key={x} value={x} />)}</datalist></Field>
      <div className="row">
        <SaveButton disabled={!why.trim() || keep.every((l, i) => l.qty === lines[i].qty)} onClick={async () => { if (await run(() => actions.correctReceipt(r.id, keep, why), 'Receipt corrected')) onClose(); }}>Save</SaveButton>
        <button className="btn" onClick={() => setQty(Object.fromEntries(lines.map(l => [k(l), '0'])))}>Cancel whole receipt</button>
        <button className="btn" onClick={onClose}>Back</button>
      </div>
    </div>
  );
}
