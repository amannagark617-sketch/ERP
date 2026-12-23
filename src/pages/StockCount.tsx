import { useState } from 'react';
import { actions, useStore } from '../store';
import { brandsInStock, knownBrands, stockOnHand } from '../domain';
import { QtyHelp } from '../QtyHelp';
import { q6 } from '../shared/pack';
import { stockKey } from '../shared/keys';
import { Card, DateInput, Empty, Field, ItemPicker, SearchBox, Table, run, sure, toast } from '../ui';
import { num, today } from '../utils';
import { itemOf } from '../domain';
import { categoriesOf, groupsOf, matches } from './Stock';

interface Row { itemId: string; brand: string; book: number; counted: number }

/** Walk along the shelf and type what is really there; the app books the differences by itself. */
export function StockCount() {
  const s = useStore();
  const [group, setGroup] = useState(''), [cat, setCat] = useState(''), [q, setQ] = useState(''), [all, setAll] = useState(false);
  const [typed, setTyped] = useState<Record<string, Row>>({}), [limit, setLimit] = useState(60), [date, setDate] = useState(today()), [busy, setBusy] = useState(false);
  const list = s.items.filter(i => i.active && (!group || i.group === group) && (!cat || i.category === cat) && (!q || matches(i, q)) && (all || q || stockOnHand(s, i.id) !== 0))
    .flatMap(i => { const bs = brandsInStock(s, i.id); return (bs.length ? bs : ['']).map(brand => ({ i, brand, k: stockKey(i.id, brand) })); });
  const counted = Object.values(typed), diffs = counted.filter(r => q6(r.counted - r.book) !== 0);
  const type = (k: string, itemId: string, brand: string, v: string) => {
    const next = { ...typed };
    if (v === '') delete next[k]; else next[k] = { itemId, brand, book: stockOnHand(s, itemId, brand), counted: Math.max(0, +v || 0) };
    setTyped(next);
  };
  const save = async () => {
    if (!diffs.length) { setTyped({}); toast('Everything matches. Nothing to correct.'); return; }
    if (!(await sure(`Correct ${diffs.length} item${diffs.length === 1 ? '' : 's'}?`, 'The stock is changed to what you counted. Each correction stays visible in Reports.', 'Correct stock'))) return;
    setBusy(true);
    if (await run(() => actions.countStock(diffs, date, part => setTyped(t => { const n = { ...t }; part.forEach(p => delete n[stockKey(p.itemId, p.brand)]); return n; })), 'Stock corrected')) setTyped({});
    setBusy(false);
  };
  return (
    <>
      <Card title="Stock count">
        <div className="toolbar">
          <SearchBox value={q} onChange={setQ} placeholder="Search name or code" />
          {groupsOf(s).length > 1 && <select aria-label="Group" value={group} onChange={e => { setGroup(e.target.value); setCat(''); }}><option value="">All groups</option>{groupsOf(s).filter(Boolean).map(g => <option key={g}>{g}</option>)}</select>}
          <select aria-label="Category" value={cat} onChange={e => setCat(e.target.value)}><option value="">All categories</option>{categoriesOf(s, group).map(c => <option key={c}>{c}</option>)}</select>
          <label className="check"><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} /> Also items with no stock</label>
        </div>
        {!list.length ? <Empty>Nothing to count here.</Empty> : <Table><table>
          <thead><tr><th>Item</th><th className="r">System</th><th className="r">Counted</th><th className="r">Difference</th></tr></thead>
          <tbody>{list.slice(0, limit).map(({ i, brand, k }) => {
            const have = stockOnHand(s, i.id, brand), t = typed[k], d = t ? q6(t.counted - t.book) : 0;
            return <tr key={k} className={t ? 'picked' : ''}><td><b>{i.name}</b>{brand && <span className="brandtag">{brand}</span>}{i.code && <div className="mut small">{i.code}</div>}</td><td className="r nw">{num(have)} {i.unit}</td>
              <td className="r"><input className="n" type="number" min={0} step="any" inputMode="decimal" aria-label={`Counted ${i.name}`} value={t ? t.counted : ''} onChange={e => type(k, i.id, brand, e.target.value)} /> <QtyHelp item={i} cut onQty={q => type(k, i.id, brand, String(q))} /></td>
              <td className="r">{t && (t.book !== have ? <span className="warnc">stock moved, type again</span> : d === 0 ? <span className="ok">matches</span> : <b className="bad">{d > 0 ? '+' : '−'}{num(Math.abs(d))}</b>)}</td></tr>;
          })}</tbody>
        </table></Table>}
        {list.length > limit && <button className="btn" onClick={() => setLimit(limit + 100)}>Show more ({list.length - limit} left)</button>}
      </Card>
      {counted.length > 0 && <div className="savebar"><span><b>{counted.length}</b> counted, <b>{diffs.length}</b> different</span><DateInput value={date} onChange={setDate} />
        <button className="btn primary end" disabled={busy || counted.some(r => r.book !== stockOnHand(s, r.itemId, r.brand))} onClick={save}>{busy ? 'Saving…' : 'Finish count'}</button></div>}
      <AddRemove />
    </>
  );
}

const REASONS = ['Returned from production', 'Damaged / scrap', 'Found in store', 'Opening stock', 'Free sample received'];
/** One item in or out without a PO: a return, damage, opening stock. */
function AddRemove() {
  const s = useStore();
  const [itemId, setItemId] = useState(''), [brand, setBrand] = useState(''), [dir, setDir] = useState(1), [qty, setQty] = useState(''), [note, setNote] = useState(''), [date, setDate] = useState(today());
  const item = itemOf(s, itemId);
  return (
    <Card title="Add or remove one item">
      <Field label="Item">{item ? <div className="row"><b>{item.name}</b><span className="mut">{num(stockOnHand(s, itemId))} {item.unit} in stock</span><button className="btn sm" onClick={() => setItemId('')}>Change</button></div> : <ItemPicker onPick={id => { setItemId(id); const b = brandsInStock(s, id).filter(x => stockOnHand(s, id, x) > 0); setBrand(b.length === 1 ? b[0] : ''); }} />}</Field>
      {item && <>
        <div className="form2">
          <Field label="What happened"><select value={dir} onChange={e => setDir(+e.target.value)}><option value={1}>Add to stock</option><option value={-1}>Remove from stock</option></select></Field>
          <Field label={`Quantity (${item.unit})`}><input type="number" min={0} step="any" inputMode="decimal" value={qty} onChange={e => setQty(e.target.value)} /><QtyHelp item={item} cut onQty={q => setQty(String(q))} /></Field>
          <Field label="Brand (if any)"><input list="adj-brands" value={brand} onChange={e => setBrand(e.target.value)} /><datalist id="adj-brands">{[...new Set([...brandsInStock(s, itemId), ...knownBrands(s, itemId)])].filter(Boolean).map(b => <option key={b} value={b} />)}</datalist></Field>
          <Field label="Reason"><input list="adj-why" value={note} onChange={e => setNote(e.target.value)} /><datalist id="adj-why">{REASONS.map(r => <option key={r} value={r} />)}</datalist></Field>
          <Field label="Date"><DateInput value={date} onChange={setDate} /></Field>
        </div>
        <button className="btn primary" disabled={!(+qty > 0) || !note.trim()} onClick={async () => { if (await run(() => actions.adjustStock(itemId, brand, dir * +qty, note, date), 'Stock updated')) { setItemId(''); setQty(''); setNote(''); setBrand(''); } }}>Save</button>
      </>}
    </Card>
  );
}
