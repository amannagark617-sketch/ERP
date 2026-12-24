import { Fragment, useMemo, useState } from 'react';
import { Plus, Upload } from 'lucide-react';
import { actions, useAuth, useStore } from '../store';
import { fifo, hasStockEntries, knownBrands, offersFor, otherNames, lineName, poOf, vendorOf } from '../domain';
import { normBrand, sameBrand } from '../shared/keys';
import { Badge, Card, DateInput, Empty, Field, Link, PageHead, SearchBox, SaveButton, Stat, Table, run, sure, tap, toast } from '../ui';
import { openingValue, planImport } from '../importItems';
import { ItemHistory, categoriesOf, groupsOf, matches } from './Stock';
import { inr, today } from '../utils';
import { Item } from '../types';
import Scanner from '../Scanner';
import { parseBarcodes } from '../scan';

/** Item-centric view of the Prices tab: who sells each item, at what price, cheapest first. */
export default function ItemsPrices() {
  const s = useStore();
  const { can } = useAuth();
  const ho = can('master.manage');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string>(), [info, setInfo] = useState('');
  const flip = (id: string) => { setInfo(info === id ? '' : id); setOpen(undefined); };
  const [group, setGroup] = useState(''), [cat, setCat] = useState(''), [limit, setLimit] = useState(50), [importing, setImporting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const list = s.items.filter(i => (showInactive || i.active) && (!q || matches(i, q, otherNames(s))) && (!group || i.group === group) && (!cat || i.category === cat));
  const queries = s.pos.flatMap(p => p.lines.filter(l => l.queryStatus === 'Open').map(l => ({ po: p, line: l })));

  return (
    <>
      <PageHead title="Items & prices">{ho && <><button className="btn" onClick={() => setImporting(!importing)}><Upload size={17} />Import from Excel</button><button className="btn primary" onClick={() => setAdding(true)}><Plus size={18} />New item</button></>}</PageHead>
      {importing && <ImportItems onClose={() => setImporting(false)} />}
      {ho && queries.length > 0 && (
        <Card title={`Price queries from Inventory / Purchase (${queries.length})`}>
          <Table><table><tbody>{queries.map(({ po, line }) => (
            <tr key={po.id + line.itemId + line.brand}><td><Link to={`/pos/${po.id}`}>{po.poNo}</Link></td><td>{lineName(s, line)}</td><td>PO price {inr(line.price)}</td><td>{line.queryNote}</td>
              <td className="mut">{line.queryBy}</td><td className="r"><button className="btn sm" onClick={() => run(() => actions.resolveQuery(po.id, line))}>Mark resolved</button></td></tr>
          ))}</tbody></table></Table>
          <p className="mut">Update the vendor's price below if the new price is agreed; open POs keep the price they were raised with.</p>
        </Card>
      )}

      {adding && <ItemEditor item={{ name: '', unit: 'pcs', category: '', minStock: 0, active: true }} onClose={() => setAdding(false)} />}

      <Card>
        <div className="toolbar">
          <SearchBox value={q} onChange={v => { setQ(v); setLimit(50); }} placeholder="Search name or code" />
          {groupsOf(s).length > 1 && <select aria-label="Group" value={group} onChange={e => { setGroup(e.target.value); setCat(''); }}><option value="">All groups</option>{groupsOf(s).filter(Boolean).map(g => <option key={g}>{g}</option>)}</select>}
          <select aria-label="Category" value={cat} onChange={e => setCat(e.target.value)}><option value="">All categories</option>{categoriesOf(s, group).map(c => <option key={c}>{c}</option>)}</select>
          <label className="check"><input type="checkbox" checked={showInactive} onChange={e => setShowInactive(e.target.checked)} /> Archived too</label>
        </div>
        {list.length === 0 ? <Empty>{s.items.length === 0 ? 'No items yet. Add one, or import your Excel list.' : 'No items found.'}</Empty> : (
          <Table><table>
            <thead><tr><th>Item</th><th>Unit</th><th>Best price</th>{ho && <th></th>}</tr></thead>
            <tbody>{list.slice(0, limit).map(i => {
              const offers = offersFor(s, i.id);
              return (
                <Fragment key={i.id}><tr {...tap(() => flip(i.id))}>
                  <td><button className="linkish" aria-expanded={info === i.id} onClick={() => flip(i.id)}>{i.name}</button> {!i.active && <Badge>Archived</Badge>}<div className="mut small">{[i.code, i.group, i.category].filter(Boolean).join(' · ')}</div></td>
                  <td>{i.unit}</td>
                  <td>{!offers.length ? <span className="mut">No vendor yet</span> : <><b>{inr(offers[0].price)}</b> {offers[0].vendor.name}{offers.length > 1 && <span className="mut small"> +{offers.length - 1} more</span>}</>}</td>
                  {ho && <td className="r"><button className="btn sm" aria-expanded={open === i.id} onClick={() => { setOpen(open === i.id ? undefined : i.id); setInfo(''); }}>{open === i.id ? 'Close' : 'Edit'}</button></td>}
                </tr>
                {info === i.id && <tr className="detail"><td colSpan={4} className="wide"><ItemHistory item={i} f={fifo(s)} /></td></tr>}
                {open === i.id && ho && <tr className="detail"><td colSpan={4} className="wide"><PriceEditor item={i} /></td></tr>}</Fragment>
              );
            })}</tbody>
          </table></Table>
        )}
        {list.length > limit && <button className="btn" onClick={() => setLimit(limit + 100)}>Show more ({list.length - limit} left)</button>}
      </Card>
    </>
  );
}

/** Paste or upload an item list: shows what would happen first, then saves items, levels and opening stock in one go. */
function ImportItems({ onClose }: { onClose: () => void }) {
  const s = useStore();
  const { can } = useAuth();
  const [text, setText] = useState(''), [busy, setBusy] = useState(''), [date, setDate] = useState(today()), [all, setAll] = useState(false);
  const plan = useMemo(() => (text.trim() ? planImport(s, text) : null), [s, text]);
  const work = plan ? plan.add.length + plan.change.length + plan.opening.length : 0;
  const save = async () => {
    setBusy('Saving…');
    if (await run(() => actions.importItems(plan!, date, setBusy), 'Items imported')) onClose();
    setBusy('');
  };
  return (
    <Card title="Import from Excel" actions={<button className="btn sm" disabled={!!busy} onClick={onClose}>Close</button>}>
      <p className="mut" style={{ marginTop: 0 }}>Choose a CSV file, or copy the rows in Excel with their headings and paste them. Items you already have are updated, never doubled.</p>
      <div className="form2">
        <Field label="CSV file"><input type="file" accept=".csv,.txt,.tsv,text/csv" onChange={async e => { const f = e.target.files?.[0]; if (!f) return; if (/\.xlsx?$/i.test(f.name)) { toast('Save the sheet as CSV first: File → Download → Comma separated values', true); return; } setText(await f.text()); }} /></Field>
        <Field label="Stock counted on"><DateInput value={date} onChange={setDate} /></Field>
      </div>
      <Field label="Or paste here" hint="Columns: Item Name, Item Code, Group, Category, Unit, Pack Size, Daily Use, Lead Time, Safety Factor, Min Stock, Opening Qty, Price"><textarea value={text.length > 20000 ? `${text.slice(0, 2000)}\n… (${text.split('\n').length} lines loaded)` : text} readOnly={text.length > 20000} onChange={e => setText(e.target.value)} /></Field>
      {plan && <>
        <div className="grid">
          <Stat label="New items" value={plan.add.length} tone="green" /><Stat label="Updated" value={plan.change.length} /><Stat label="Opening stock lines" value={can('stock.adjust') ? plan.opening.length : 0} sub={inr(openingValue(plan))} /><Stat label="To check" value={plan.problems.length} tone={plan.problems.length ? 'amber' : ''} />
        </div>
        {plan.problems.length > 0 && <div style={{ marginBottom: 14 }}><ul className="plain">{plan.problems.slice(0, all ? 1000 : 5).map((p, k) => <li key={k}>Line {p.line}: {p.text}</li>)}</ul>{plan.problems.length > 5 && <button className="btn sm" onClick={() => setAll(!all)}>{all ? 'Show less' : `Show all ${plan.problems.length}`}</button>}</div>}
        <button className="btn primary big" disabled={!work || !!busy} onClick={save}>{busy || 'Import'}</button>
      </>}
    </Card>
  );
}

export function ItemEditor({ item, onClose }: { item: Partial<Item> & { name: string }; onClose: () => void }) {
  const s = useStore();
  const [d, setD] = useState(item);
  const num = (k: 'minStock' | 'dailyUse' | 'leadDays' | 'safety', label: string, hint: string) => <Field label={label} hint={hint}><input type="number" min={0} step="any" inputMode="decimal" value={d[k] || ''} onChange={e => setD({ ...d, [k]: +e.target.value })} /></Field>;
  const [scan, setScan] = useState(false);
  const locked = !!item.id && hasStockEntries(s, item.id);
  return (
    <Card title={d.id ? 'Edit item' : 'New item'}>
      <div className="form2">
        <Field label="Item name"><input value={d.name} onChange={e => setD({ ...d, name: e.target.value })} /></Field>
        <Field label="Unit" hint={locked ? 'Fixed: this item already has stock' : undefined}><input disabled={locked} value={d.unit ?? ''} onChange={e => setD({ ...d, unit: e.target.value })} /></Field>
        <Field label="Pack size (optional)" hint="1 roll = 25 mtr · 1 drum = 25 kg · 1 sheet = 48 x 72 inch"><input value={d.pack ?? ''} onChange={e => setD({ ...d, pack: e.target.value })} /></Field>
        <Field label="Item code (optional)"><input value={d.code ?? ''} onChange={e => setD({ ...d, code: e.target.value })} /></Field>
        <Field label="Group"><input list="item-groups" value={d.group ?? ''} onChange={e => setD({ ...d, group: e.target.value })} /><datalist id="item-groups">{groupsOf(s).filter(Boolean).map(g => <option key={g} value={g} />)}</datalist></Field>
        <Field label="Category"><input list="item-cats" value={d.category ?? ''} onChange={e => setD({ ...d, category: e.target.value })} /><datalist id="item-cats">{categoriesOf(s).map(c => <option key={c} value={c} />)}</datalist></Field>
        <Field label="Tax % (blank = standard rate)"><input value={d.tax ?? ''} onChange={e => setD({ ...d, tax: e.target.value })} placeholder="e.g. 18" /></Field>
        {num('minStock', 'Minimum stock', 'Alert at this quantity')}
        {num('dailyUse', 'Used per day', 'Blank: worked out from issues')}
        {num('leadDays', 'Lead time (days)', 'From order to delivery')}
        {num('safety', 'Safety factor', 'Blank: 1. Maximum = use × lead time × safety')}
        <Field label="Barcodes on the product (optional)" hint="Comma between several. If a barcode belongs to one brand only: 8901234567890=Brand">
          <input value={d.barcode ?? ''} onChange={e => setD({ ...d, barcode: e.target.value })} placeholder="e.g. 8901234567890" />
        </Field>
      </div>
      <p style={{ margin: '0 0 10px' }}><button className="btn sm" onClick={() => setScan(!scan)}>{scan ? 'Stop scanning' : 'Scan a barcode'}</button></p>
      {scan && <Scanner hint="Scan the barcode printed on the product to link it to this item." onCode={code => {
        if (parseBarcodes(d.barcode).some(b => b.code === parseBarcodes(code)[0]?.code)) return { ok: false, text: `${code} is already linked` };
        setD({ ...d, barcode: [d.barcode, code].filter(Boolean).join(', ') });
        return { ok: true, text: `${code} added – press Save item` };
      }} />}
      <div className="row">
        <SaveButton onClick={async () => { if (await run(() => actions.saveItem(d), 'Item saved')) onClose(); }}>Save item</SaveButton>
        <button className="btn" onClick={onClose}>Cancel</button>
      </div>
    </Card>
  );
}

function PriceEditor({ item }: { item: Item }) {
  const s = useStore();
  const [vendorId, setVendorId] = useState('');
  const [brand, setBrand] = useState('');
  const [price, setPrice] = useState(0), [theirs, setTheirs] = useState('');
  const [edit, setEdit] = useState(false);
  const rows = s.vendors.flatMap(v => v.items.filter(x => x.itemId === item.id).map(x => ({ v, x })));
  const inUse = s.pos.some(p => p.lines.some(l => l.itemId === item.id));
  const exists = rows.some(r => r.v.id === vendorId && sameBrand(r.x.brand, brand));
  return (
    <div className="payform" style={{ maxWidth: 'none' }}>
      <b>Prices for {item.name}</b>
      <Table><table style={{ margin: '6px 0' }}>
        <thead><tr><th>Vendor</th><th>Vendor’s name for it</th><th>Brand</th><th>Price</th><th></th></tr></thead>
        <tbody>
        {rows.map(({ v, x }) => <PriceRow key={v.id + '|' + x.brand} vendorName={v.name} vendorId={v.id} itemId={item.id} brand={x.brand} price={x.price} theirs={x.theirName ?? ''} />)}
        <tr>
          <td><select value={vendorId} onChange={e => setVendorId(e.target.value)}><option value="">Add a vendor…</option>{s.vendors.filter(v => v.active).map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select></td>
          <td><input placeholder="If different" aria-label="Vendor’s name for it" value={theirs} onChange={e => setTheirs(e.target.value)} /></td>
          <td><input list={'brands-' + item.id} placeholder="Brand (optional)" style={{ width: 150 }} value={brand} onChange={e => setBrand(e.target.value)} />
            <datalist id={'brands-' + item.id}>{knownBrands(s, item.id).map(b => <option key={b} value={b} />)}</datalist></td>
          <td><input type="number" min={0} placeholder="Price" style={{ width: 110 }} value={price || ''} onChange={e => setPrice(+e.target.value)} /></td>
          <td><button className="btn sm primary" disabled={!vendorId || !(price >= 0) || exists} title={exists ? 'This vendor already has a price for this brand' : ''}
            onClick={async () => { if (await run(() => actions.setPrice(vendorId, item.id, normBrand(brand), price, theirs))) { setVendorId(''); setTheirs(''); setBrand(''); setPrice(0); } }}>Add</button></td>
        </tr>
        </tbody>
      </table></Table>
      <div className="row">
        <button className="btn sm" onClick={() => setEdit(!edit)}>Edit item details</button>
        <button className="btn sm" onClick={() => run(() => actions.saveItem({ id: item.id, name: item.name, active: !item.active }))}>{item.active ? 'Archive item' : 'Restore item'}</button>
      </div>
      {item.active && inUse && <p className="mut" style={{ margin: '6px 0 0' }}>Archiving hides the item from new POs and stock screens; old POs keep it.</p>}
      {edit && <ItemEditor item={item} onClose={() => setEdit(false)} />}
    </div>
  );
}

function PriceRow({ vendorName, vendorId, itemId, brand, price, theirs }: { vendorName: string; vendorId: string; itemId: string; brand: string; price: number; theirs: string }) {
  const [p, setP] = useState(price), [t, setT] = useState(theirs);
  const s = useStore();
  const used = s.pos.filter(x => x.vendorId === vendorId && x.lines.some(l => l.itemId === itemId && sameBrand(l.brand, brand))).map(x => poOf(s, x.id)?.poNo);
  return (
    <tr>
      <td>{vendorName}{vendorOf(s, vendorId)?.msme && ' (MSME)'}</td>
      <td><input placeholder="If different" aria-label={`${vendorName}’s name for it`} value={t} onChange={e => setT(e.target.value)} /></td>
      <td>{brand || <span className="mut">—</span>}</td>
      <td><input type="number" min={0} style={{ width: 110 }} value={p} onChange={e => setP(+e.target.value)} /></td>
      <td className="row">
        <button className="btn sm primary" disabled={p === price && t.trim() === theirs} onClick={() => run(() => actions.setPrice(vendorId, itemId, brand, p, t), 'Saved')}>Save</button>
        <button className="btn sm danger" title={used.length ? `Used on ${used.length} PO(s); those keep their price` : ''} onClick={async () => { if (await sure('Remove this price?', `${vendorName} will no longer be offered for this item.`, 'Remove', true)) run(() => actions.setPrice(vendorId, itemId, brand, undefined)); }}>Remove</button>
      </td>
    </tr>
  );
}
