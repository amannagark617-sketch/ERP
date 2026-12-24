import { useState } from 'react';
import type { SheetId } from '../pdf/labels';
import { actions, useAuth, useStore } from '../store';
import { brandsInStock, fifo, fifoPreview, itemOf, lineName, stockOnHand } from '../domain';
import { QtyHelp, scanStep } from '../QtyHelp';
import { categoriesOf, groupsOf } from './Stock';
import { q6, snapTo } from '../shared/pack';
import { sameBrand } from '../shared/keys';
import { allBrands, labelCode, matchScan, resolveScan } from '../scan';
import Scanner, { ScanResult } from '../Scanner';
import { Card, DateInput, Empty, Field, ItemPicker, SaveButton, SearchBox, Table, run } from '../ui';
import { num, today } from '../utils';
import { downloadPdf, loadPdfFonts } from '../pdf/makePo';

/** Who / what stock is issued for. Anything else can be typed. */
const DEPTS = ['Production', 'Cutting', 'Stitching', 'Assembly', 'Packing', 'Maintenance', 'Sample', 'Office use', 'Cutting waste', 'Damage / scrap', 'Returned to vendor'];

interface Pos { itemId: string; brand: string }
interface Line extends Pos { qty: number; how?: string }

/** Scan everything that leaves the store into one list, then issue it in one go. Each scan = 1 piece (or 1 whole roll); the quantity can be corrected. */
export function ScanIssue() {
  return <><IssueList /><TakeBack /></>;
}
function IssueList() {
  const { sees } = useAuth();
  const money = sees('Accounts');
  const s = useStore();
  const [lines, setLines] = useState<Line[]>([]);
  const [choice, setChoice] = useState<Pos[]>([]);
  const [to, setTo] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const f = fifo(s);
  const unit = (p: Pos) => itemOf(s, p.itemId)?.unit ?? '';
  const setQty = (p: Pos, q: number, how?: string) => setLines(ls => ls.map(l => (l.itemId === p.itemId && sameBrand(l.brand, p.brand) ? { ...l, how, qty: snapTo(Math.max(0, Number.isFinite(q) ? q : 0), stockOnHand(s, l.itemId, l.brand)) } : l)));

  const add = (p: Pos): ScanResult => {
    setChoice([]); setDone('');
    const have = stockOnHand(s, p.itemId, p.brand);
    const cur = lines.find(l => l.itemId === p.itemId && sameBrand(l.brand, p.brand));
    const step = scanStep(itemOf(s, p.itemId)), next = q6(Math.min(have, (cur?.qty ?? 0) + step)); // 0.4 kg left can still be issued
    if (have <= 0 || (step > 0 && cur && cur.qty >= have)) return { ok: false, text: `Only ${num(have)} ${unit(p)} of ${lineName(s, p)} in stock` };
    if (cur) setQty(p, next); else setLines(ls => [{ ...p, qty: next }, ...ls]);
    return { ok: true, text: step ? `${lineName(s, p)} · ${num(next)} ${unit(p)}` : `${lineName(s, p)}: type how much goes out` };
  };
  const onCode = (code: string): ScanResult => {
    const hits = resolveScan(s, code);
    if (!hits.length) return { ok: false, text: `“${code}” is not linked to any item. The Admin can add it under Items & Prices → Edit → Barcodes.` };
    const inStock = matchScan(hits, [...new Set(hits.map(h => h.itemId))].flatMap(id => brandsInStock(s, id).map(brand => ({ itemId: id, brand }))).filter(p => stockOnHand(s, p.itemId, p.brand) > 0));
    if (!inStock.length) return { ok: false, text: `${lineName(s, { itemId: hits[0].itemId, brand: hits[0].brand ?? '' })} is not in stock` };
    if (inStock.length > 1) { setChoice(inStock); return { ok: true, text: 'This code is used for more than one brand – choose which one below' }; }
    return add(inStock[0]);
  };
  const pick = (itemId: string) => {
    const bs = brandsInStock(s, itemId).filter(b => stockOnHand(s, itemId, b) > 0).map(brand => ({ itemId, brand }));
    if (bs.length > 1) setChoice(bs); else if (bs.length && !lines.some(l => l.itemId === itemId)) add(bs[0]);
  };
  const picked = lines.filter(l => l.qty > 0);
  const cost = picked.reduce((a, l) => a + fifoPreview(f, l.itemId, l.brand, l.qty).cost, 0);
  const over = picked.some(l => l.qty > stockOnHand(s, l.itemId, l.brand));

  return (
    <Card title="Issue stock">
      <Scanner onCode={onCode} onPick={pick} inStock />
      {choice.length > 0 && <div className="row" style={{ marginBottom: 12 }}><b>Which brand?</b>{choice.map(p => <button key={p.itemId + '|' + p.brand} className="btn" onClick={() => add(p)}>{lineName(s, p)}</button>)}</div>}
      {done && <div className="note">✓ {done}</div>}
      {lines.length > 0 && (
        <>
          <Table><table className="recv">
            <thead><tr><th>Item</th><th>Quantity</th><th className="r">Stock left</th>{money && <th className="r">Cost</th>}<th></th></tr></thead>
            <tbody>{lines.map(l => {
              const have = stockOnHand(s, l.itemId, l.brand);
              return (
                <tr key={l.itemId + '|' + l.brand}>
                  <td><b>{lineName(s, l)}</b> <span className="mut">{unit(l)}</span></td>
                  <td><span className="stepper">
                    <button type="button" aria-label="less" onClick={() => setQty(l, l.qty - 1)}>−</button>
                    <input type="number" min={0} step="any" inputMode="decimal" aria-label={`Quantity ${lineName(s, l)}`} value={l.qty ? +l.qty.toFixed(4) : ''} onChange={e => setQty(l, +e.target.value)} />
                    <button type="button" aria-label="more" onClick={() => setQty(l, l.qty + 1)}>+</button>
                    <QtyHelp item={itemOf(s, l.itemId)} cut onQty={(q, how) => setQty(l, q, how)} />
                  </span>{l.how && <div className="mut small">{l.how} = {num(l.qty)} {unit(l)}</div>}</td>
                  <td className="r">{l.qty > have ? <b className="bad">only {num(have)}</b> : num(q6(have - l.qty))}</td>
                  {money && <td className="r mut">₹{num(fifoPreview(f, l.itemId, l.brand, l.qty).cost)}</td>}
                  <td className="r"><button className="btn sm" onClick={() => setLines(lines.filter(x => x !== l))}>Remove</button></td>
                </tr>
              );
            })}</tbody>
          </table></Table>
          <div className="recv-invoice" style={{ marginTop: 12 }}>
            <Field label="Issued to"><input list="depts-scan" value={to} onChange={e => setTo(e.target.value)} /><datalist id="depts-scan">{DEPTS.map(d => <option key={d} value={d} />)}</datalist></Field>
            <Field label="Note (optional)"><input value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. job or slip number" /></Field>
            <Field label="Date"><DateInput value={date} onChange={setDate} /></Field>
            {money && <span className="mut">Cost <b>₹{num(cost)}</b></span>}
            <button className="btn primary big" disabled={!picked.length || over || busy || !to.trim()} onClick={async () => {
              setBusy(true);
              if (await run(() => actions.issueMany(picked, to, date, note))) { setDone(`Issued ${picked.length} item${picked.length === 1 ? '' : 's'} to ${to.trim()}.`); setLines([]); setNote(''); }
              setBusy(false);
            }}>{busy ? 'Saving…' : `Issue ${picked.length} item${picked.length === 1 ? '' : 's'}`}</button>
          </div>
        </>
      )}
    </Card>
  );
}

/** Material that comes back from production, or was issued by mistake. */
function TakeBack() {
  const s = useStore();
  const [open, setOpen] = useState(false), [itemId, setItemId] = useState(''), [brand, setBrand] = useState(''), [qty, setQty] = useState(''), [from, setFrom] = useState('Production'), [note, setNote] = useState(''), [date, setDate] = useState(today());
  const item = itemOf(s, itemId), brands = item ? brandsInStock(s, itemId) : [];
  if (!open) return <p><button className="btn" onClick={() => setOpen(true)}>Material came back</button></p>;
  return (
    <Card title="Material came back" actions={<button className="btn sm" onClick={() => setOpen(false)}>Close</button>}>
      <Field label="Item">{item ? <div className="row"><b>{item.name}</b><button className="btn sm" onClick={() => setItemId('')}>Change</button></div> : <ItemPicker onPick={id => { setItemId(id); setBrand(brandsInStock(s, id)[0] ?? ''); }} />}</Field>
      {item && <>
        <div className="form2">
          {brands.length > 1 && <Field label="Brand"><select value={brand} onChange={e => setBrand(e.target.value)}>{brands.map(b => <option key={b} value={b}>{b || 'No brand'}</option>)}</select></Field>}
          <Field label={`Quantity (${item.unit})`}><input type="number" min={0} step="any" inputMode="decimal" value={qty} onChange={e => setQty(e.target.value)} /><QtyHelp item={item} cut onQty={q => setQty(String(q))} /></Field>
          <Field label="From"><input list="depts-back" value={from} onChange={e => setFrom(e.target.value)} /><datalist id="depts-back">{DEPTS.slice(0, 8).map(d => <option key={d} value={d} />)}</datalist></Field>
          <Field label="Note (optional)"><input value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. issued by mistake" /></Field>
          <Field label="Date"><DateInput value={date} onChange={setDate} /></Field>
        </div>
        <SaveButton disabled={!(+qty > 0) || !from.trim()} onClick={async () => { if (await run(() => actions.returnStock({ itemId, brand, qty: +qty }, from, note, date), 'Back in stock')) { setItemId(''); setQty(''); setNote(''); setOpen(false); } }}>Put back in stock</SaveButton>
      </>}
    </Card>
  );
}

/** Sticker sheets for items that carry no usable barcode of their own. */
export function PrintLabels() {
  const s = useStore();
  const { can } = useAuth();
  const [q, setQ] = useState('');
  const [n, setN] = useState<Record<string, number>>({});
  const [group, setGroup] = useState(''), [cat, setCat] = useState(''), [stocked, setStocked] = useState(false);
  const [busy, setBusy] = useState(false), [sheet, setSheet] = useState<SheetId>('64x34');
  if (!can('master.manage')) return null; // only the Admin makes QR labels
  const all = s.items.filter(i => i.active).flatMap(i => { const bs = allBrands(s, i.id); return (bs.length ? bs : ['']).map(brand => ({ itemId: i.id, brand, code: labelCode(i.id, brand) })); });
  const list = all.filter(p => {
    const i = itemOf(s, p.itemId)!;
    return (!q || `${lineName(s, p)} ${i.code ?? ''}`.toLowerCase().includes(q.toLowerCase())) && (!group || i.group === group) && (!cat || i.category === cat) && (!stocked || stockOnHand(s, p.itemId, p.brand) > 0);
  });
  const chosen = all.filter(p => n[p.code] > 0);
  const total = chosen.reduce((a, p) => a + n[p.code], 0);
  return (
    <Card title="Print scan labels">
      {all.length === 0 ? <Empty>No items yet.</Empty> : (
        <>
          <div className="toolbar"><SearchBox value={q} onChange={setQ} placeholder="Search items" />
            {groupsOf(s).length > 1 && <select aria-label="Group" value={group} onChange={e => { setGroup(e.target.value); setCat(''); }}><option value="">All groups</option>{groupsOf(s).filter(Boolean).map(g => <option key={g}>{g}</option>)}</select>}
            <select aria-label="Category" value={cat} onChange={e => setCat(e.target.value)}><option value="">All categories</option>{categoriesOf(s, group).map(c => <option key={c}>{c}</option>)}</select>
            <label className="check"><input type="checkbox" checked={stocked} onChange={e => setStocked(e.target.checked)} /> Only items in stock</label>
          </div>
          <div className="row" style={{ marginBottom: 12 }}>
            <button className="btn" disabled={!list.length} onClick={() => setN({ ...n, ...Object.fromEntries(list.filter(p => !n[p.code]).map(p => [p.code, 1])) })}>1 label for each ({list.length})</button>
            {total > 0 && <button className="btn" onClick={() => setN({})}>Clear</button>}
          </div>
          <Table><table>
            <thead><tr><th>Item</th><th className="r">In stock</th><th>How many labels</th></tr></thead>
            <tbody>{list.slice(0, 50).map(p => (
              <tr key={p.code}><td>{lineName(s, p)}</td><td className="r">{num(stockOnHand(s, p.itemId, p.brand))}</td>
                <td><input type="number" min={0} max={500} style={{ width: 90 }} aria-label={`Labels for ${lineName(s, p)}`} value={n[p.code] || ''} placeholder="0"
                  onChange={e => setN({ ...n, [p.code]: Math.max(0, Math.min(500, Math.floor(+e.target.value) || 0)) })} /></td></tr>
            ))}</tbody>
          </table></Table>
          {list.length > 50 && <p className="mut small">First 50 of {list.length}. Search to find others.</p>}
          <Field label="Sticker sheet (A4, 24 labels)"><select value={sheet} onChange={e => setSheet(e.target.value as SheetId)}><option value="64x34">64 × 34 mm (Oddy ST-24, Desmat A4ST24)</option><option value="70x37">70 × 37 mm</option></select></Field>
          <button className="btn primary" style={{ marginTop: 10 }} disabled={!total || busy} onClick={async () => {
            setBusy(true);
            await run(async () => {
              const [{ buildLabels }, fonts] = await Promise.all([import('../pdf/labels'), loadPdfFonts()]);
              downloadPdf(buildLabels(chosen.map(p => ({ code: p.code, name: itemOf(s, p.itemId)!.name, brand: p.brand, unit: itemOf(s, p.itemId)!.unit, count: n[p.code] })), fonts, sheet), 'Scan labels.pdf');
            });
            setBusy(false);
          }}>{busy ? 'Making PDF…' : `Download ${total} label${total === 1 ? '' : 's'} (PDF)`}</button>
          <p className="mut" style={{ margin: '8px 0 0' }}>Print at 100% / “Actual size”. Try one page on plain paper first.</p>
        </>
      )}
    </Card>
  );
}
