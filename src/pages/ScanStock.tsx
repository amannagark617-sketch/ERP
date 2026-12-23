import { useState } from 'react';
import { actions, useAuth, useStore } from '../store';
import { brandsInStock, fifo, fifoPreview, itemOf, lineName, stockOnHand } from '../domain';
import { sameBrand } from '../shared/keys';
import { allBrands, labelCode, matchScan, resolveScan } from '../scan';
import Scanner, { ScanResult } from '../Scanner';
import { Card, DateInput, Empty, Field, run } from '../ui';
import { num, today } from '../utils';
import { downloadPdf, loadPdfFonts } from '../pdf/makePo';
import { DEPTS } from './Stock';

interface Pos { itemId: string; brand: string }
interface Line extends Pos { qty: number }

/** Scan everything that leaves the store into one list, then issue it in one go. Each scan = 1 unit; the quantity can be corrected. */
export function ScanIssue() {
  const s = useStore();
  const [lines, setLines] = useState<Line[]>([]);
  const [choice, setChoice] = useState<Pos[]>([]);
  const [to, setTo] = useState('');
  const [date, setDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const f = fifo(s);
  const unit = (p: Pos) => itemOf(s, p.itemId)?.unit ?? '';
  const setQty = (p: Pos, q: number) => setLines(ls => ls.map(l => (l.itemId === p.itemId && sameBrand(l.brand, p.brand) ? { ...l, qty: Math.max(0, Number.isFinite(q) ? q : 0) } : l)));

  const add = (p: Pos): ScanResult => {
    setChoice([]); setDone('');
    const have = stockOnHand(s, p.itemId, p.brand);
    const cur = lines.find(l => l.itemId === p.itemId && sameBrand(l.brand, p.brand));
    const next = (cur?.qty ?? 0) + 1;
    if (next > have) return { ok: false, text: `Only ${num(have)} ${unit(p)} of ${lineName(s, p)} in stock` };
    if (cur) setQty(p, next); else setLines(ls => [{ ...p, qty: 1 }, ...ls]);
    return { ok: true, text: `${lineName(s, p)} · ${num(next)} ${unit(p)}` };
  };
  const onCode = (code: string): ScanResult => {
    const hits = resolveScan(s, code);
    if (!hits.length) return { ok: false, text: `“${code}” is not linked to any item. The Admin can add it under Items & Prices → Edit → Barcodes.` };
    const inStock = matchScan(hits, [...new Set(hits.map(h => h.itemId))].flatMap(id => brandsInStock(s, id).map(brand => ({ itemId: id, brand }))).filter(p => stockOnHand(s, p.itemId, p.brand) > 0));
    if (!inStock.length) return { ok: false, text: `${lineName(s, { itemId: hits[0].itemId, brand: hits[0].brand ?? '' })} is not in stock` };
    if (inStock.length > 1) { setChoice(inStock); return { ok: true, text: 'This code is used for more than one brand – choose which one below' }; }
    return add(inStock[0]);
  };
  const picked = lines.filter(l => l.qty > 0);
  const cost = picked.reduce((a, l) => a + fifoPreview(f, l.itemId, l.brand, l.qty).cost, 0);
  const over = picked.some(l => l.qty > stockOnHand(s, l.itemId, l.brand));

  return (
    <Card title="Scan to issue stock (out)">
      <Scanner onCode={onCode} hint="Scan each piece that goes out. Every scan adds 1; you can also type the quantity." />
      {choice.length > 0 && <div className="row" style={{ marginBottom: 8 }}>{choice.map(p => <button key={p.itemId + '|' + p.brand} className="btn" onClick={() => add(p)}>{lineName(s, p)}</button>)}</div>}
      {done && <div className="note">✓ {done}</div>}
      {lines.length > 0 && (
        <>
          <div className="tablewrap"><table className="recv">
            <thead><tr><th>Item</th><th>Quantity</th><th className="r">In stock → after</th><th className="r">FIFO cost</th><th></th></tr></thead>
            <tbody>{lines.map(l => {
              const have = stockOnHand(s, l.itemId, l.brand);
              return (
                <tr key={l.itemId + '|' + l.brand}>
                  <td><b>{lineName(s, l)}</b> <span className="mut">{unit(l)}</span></td>
                  <td><span className="stepper">
                    <button type="button" aria-label="less" onClick={() => setQty(l, l.qty - 1)}>−</button>
                    <input type="number" min={0} aria-label={`Quantity ${lineName(s, l)}`} value={l.qty || ''} onChange={e => setQty(l, +e.target.value)} />
                    <button type="button" aria-label="more" onClick={() => setQty(l, l.qty + 1)}>+</button>
                  </span></td>
                  <td className="r">{num(have)} → {l.qty > have ? <b className="bad">not enough</b> : <b>{num(have - l.qty)}</b>}</td>
                  <td className="r mut">₹{num(fifoPreview(f, l.itemId, l.brand, l.qty).cost)}</td>
                  <td className="r"><button className="btn sm" onClick={() => setLines(lines.filter(x => x !== l))}>Remove</button></td>
                </tr>
              );
            })}</tbody>
          </table></div>
          <div className="recv-invoice" style={{ marginTop: 12 }}>
            <Field label="Issued to (department / purpose) *"><input list="depts-scan" value={to} onChange={e => setTo(e.target.value)} /><datalist id="depts-scan">{DEPTS.map(d => <option key={d} value={d} />)}</datalist></Field>
            <Field label="Date"><DateInput value={date} onChange={setDate} /></Field>
            <span className="mut">Cost, picked automatically (FIFO): <b>₹{num(cost)}</b></span>
            <button className="btn primary big" disabled={!picked.length || over || busy} onClick={async () => {
              setBusy(true);
              if (await run(() => actions.issueMany(picked, to, date))) { setDone(`Issued ${picked.length} item(s) to ${to.trim()}.`); setLines([]); }
              setBusy(false);
            }}>{busy ? 'Saving…' : `Issue ${picked.length} item${picked.length === 1 ? '' : 's'}`}</button>
          </div>
        </>
      )}
    </Card>
  );
}

/** Sticker sheets for items that carry no usable barcode of their own. */
export function PrintLabels() {
  const s = useStore();
  const { can } = useAuth();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [n, setN] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  if (!can('receipt.create') && !can('stock.issue') && !can('master.manage')) return null;
  const all = s.items.filter(i => i.active).flatMap(i => { const bs = allBrands(s, i.id); return (bs.length ? bs : ['']).map(brand => ({ itemId: i.id, brand, code: labelCode(i.id, brand) })); });
  const list = all.filter(p => !q || lineName(s, p).toLowerCase().includes(q.toLowerCase()));
  const chosen = all.filter(p => n[p.code] > 0);
  const total = chosen.reduce((a, p) => a + n[p.code], 0);
  return (
    <Card title="Print scan labels" actions={<button className="btn sm" onClick={() => setOpen(!open)}>{open ? 'Close' : 'Choose labels'}</button>}>
      {!open ? <p className="mut" style={{ margin: 0 }}>QR stickers for your items, on normal A4 label sheets (24 per page).</p> : all.length === 0 ? <Empty>No items yet.</Empty> : (
        <>
          <input placeholder="Search items…" value={q} onChange={e => setQ(e.target.value)} style={{ marginBottom: 8 }} />
          <div className="tablewrap" style={{ maxHeight: 340, overflowY: 'auto' }}><table>
            <thead><tr><th>Item</th><th className="r">In stock</th><th>How many labels</th></tr></thead>
            <tbody>{list.map(p => (
              <tr key={p.code}><td>{lineName(s, p)}</td><td className="r">{num(stockOnHand(s, p.itemId, p.brand))}</td>
                <td><input type="number" min={0} max={500} style={{ width: 90 }} aria-label={`Labels for ${lineName(s, p)}`} value={n[p.code] || ''} placeholder="0"
                  onChange={e => setN({ ...n, [p.code]: Math.max(0, Math.min(500, Math.floor(+e.target.value) || 0)) })} /></td></tr>
            ))}</tbody>
          </table></div>
          <button className="btn primary" style={{ marginTop: 10 }} disabled={!total || busy} onClick={async () => {
            setBusy(true);
            await run(async () => {
              const [{ buildLabels }, fonts] = await Promise.all([import('../pdf/labels'), loadPdfFonts()]);
              downloadPdf(buildLabels(chosen.map(p => ({ code: p.code, name: itemOf(s, p.itemId)!.name, brand: p.brand, unit: itemOf(s, p.itemId)!.unit, count: n[p.code] })), fonts), 'Scan labels.pdf');
            });
            setBusy(false);
          }}>{busy ? 'Making PDF…' : `Download ${total} label${total === 1 ? '' : 's'} (PDF)`}</button>
          <p className="mut" style={{ margin: '8px 0 0' }}>Use A4 sticker sheets with 24 labels (70 × 37 mm) and print at 100% / “Actual size”.</p>
        </>
      )}
    </Card>
  );
}
