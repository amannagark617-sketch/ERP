import { Fragment, useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { useAuth, useSnap, useStore } from '../store';
import { brandsInStock, fifo, fifoKeys, fifoValue, FifoResult, itemOf, ledger, offersFor, onOrder, orderNow, planned, stockOnHand, toOrder as toOrderList } from '../domain';
import { resolveScan } from '../scan';
import { BANDS, Band, idleDays, levelOf } from '../levels';
import { otherUnit, parsePack } from '../shared/pack';
import { brandLabel, normBrand } from '../shared/keys';
import { Badge, Card, Empty, Link, PageHead, SearchBox, Stat, Table, Tabs } from '../ui';
import { fmtDate, inr, inr0, num } from '../utils';
import { downloadCsv } from '../csv';
import { AppState, Item } from '../types';
import { PrintLabels, ScanIssue } from './ScanStock';
import { StockCount } from './StockCount';
import { StockReports } from './StockReports';
import { ItemEditor } from './ItemsPrices';

type Tab = 'hand' | 'issue' | 'count' | 'order' | 'reports' | 'labels';

export default function Stock({ tab }: { tab?: string }) {
  const s = useStore();
  const { can } = useAuth();
  const toOrder = toOrderList(s).length;
  const tabs = ([
    { id: 'hand', label: 'On hand' },
    can('stock.issue') && { id: 'issue', label: 'Issue' },
    can('stock.adjust') && { id: 'count', label: 'Count' },
    { id: 'order', label: 'To order', count: toOrder },
    { id: 'reports', label: 'Reports' },
    (can('receipt.create') || can('stock.issue') || can('master.manage')) && { id: 'labels', label: 'Labels' },
  ].filter(Boolean)) as { id: Tab; label: string; count?: number }[];
  const cur = tabs.find(t => t.id === tab)?.id ?? 'hand';
  return (
    <>
      <PageHead title="Stock" />
      <div className="toolbar"><Tabs value={cur} tabs={tabs} onChange={t => { location.hash = t === 'hand' ? '/stock' : '/stock/' + t; }} /></div>
      {cur === 'hand' && <OnHand />}
      {cur === 'issue' && <ScanIssue />}
      {cur === 'count' && <StockCount />}
      {cur === 'order' && <ToOrder />}
      {cur === 'reports' && <StockReports />}
      {cur === 'labels' && <PrintLabels />}
    </>
  );
}

const Money = ({ v }: { v: { value: number; unknown: boolean } }) => <>{inr(v.value)}{v.unknown && <span title="Part of this stock has no known cost" className="bad"> *</span>}</>;
export const groupsOf = (s: AppState) => [...new Set(s.items.filter(i => i.active).map(i => i.group || ''))].sort();
export const categoriesOf = (s: AppState, group = '') => [...new Set(s.items.filter(i => i.active && i.category && (!group || (i.group || '') === group)).map(i => i.category))].sort();
export const matches = (i: Item, q: string) => { const t = `${i.name} ${i.code ?? ''} ${i.category} ${i.group ?? ''}`.toLowerCase(); return q.toLowerCase().split(/\s+/).every(w => t.includes(w)); };

function OnHand() {
  const s = useStore();
  const f = fifo(s);
  const [q, setQ] = useState(''), [group, setGroup] = useState(''), [cat, setCat] = useState(''), [show, setShow] = useState<'' | 'low' | 'stock' | Band>('');
  const [limit, setLimit] = useState(50), [open, setOpen] = useState('');
  const rows = useMemo(() => s.items.filter(i => i.active).map(i => ({ i, have: stockOnHand(s, i.id), l: levelOf(s, i), v: fifoValue(f, i.id) })), [s, f]);
  const groups = groupsOf(s).filter(Boolean);
  const inGroup = rows.filter(r => !group || r.i.group === group);
  const value = inGroup.reduce((a, r) => a + r.v.value, 0);
  const count = (b: (r: (typeof rows)[number]) => boolean) => inGroup.filter(b).length;
  const due = useMemo(() => new Set(toOrderList(s)), [s]);
  const isLow = (r: (typeof rows)[number]) => due.has(r.i);
  // a scanned label opens that item
  const enter = () => { const h = resolveScan(s, q)[0]; if (h) { setQ(s.items.find(i => i.id === h.itemId)!.name); setGroup(''); setCat(''); setShow(''); setOpen(h.itemId); } };
  const list = inGroup.filter(r => (!cat || r.i.category === cat) && (!q || matches(r.i, q))
    && (!show || (show === 'low' ? isLow(r) : show === 'stock' ? r.have > 0 : r.l.band === show)));
  const pick = (v: typeof show) => { setShow(show === v ? '' : v); setLimit(50); };
  if (!rows.length) return <Card><Empty>No items yet. The Admin adds them under Items &amp; Prices.</Empty></Card>;
  return (
    <>
      <div className="grid">
        <Stat label="Stock value" value={inr0(value)} sub={`${num(count(r => r.have > 0))} of ${num(inGroup.length)} items in stock`} on={show === 'stock'} onClick={() => pick('stock')} />
        <Stat label="Order now" value={count(isLow)} tone={count(isLow) ? 'red' : 'green'} on={show === 'low'} onClick={() => pick('low')} />
        <Stat label="Running down" value={count(r => r.l.band === 'mid')} tone="amber" on={show === 'mid'} onClick={() => pick('mid')} />
        <Stat label="Too much" value={count(r => r.l.band === 'excess')} tone="purple" on={show === 'excess'} onClick={() => pick('excess')} />
      </div>
      {groups.length > 1 && <div className="groups">{groups.map(g => {
        const m = rows.filter(r => r.i.group === g);
        return <Stat key={g} label={g} value={inr0(m.reduce((a, r) => a + r.v.value, 0))} sub={`${m.length} items`} on={group === g} onClick={() => { setGroup(group === g ? '' : g); setCat(''); setLimit(50); }} />;
      })}</div>}
      <Card>
        <div className="toolbar">
          <SearchBox value={q} onChange={v => { setQ(v); setLimit(50); }} onEnter={enter} placeholder="Search or scan" />
          <select aria-label="Category" value={cat} onChange={e => { setCat(e.target.value); setLimit(50); }}><option value="">All categories</option>{categoriesOf(s, group).map(c => <option key={c}>{c}</option>)}</select>
          <button className="btn end" onClick={() => downloadCsv('Stock on hand', [['Item Code', 'Item Name', 'Group', 'Category', 'Unit', 'On hand', 'FIFO value', 'On order', 'Level', 'Max level', 'Days left'],
            ...list.map(r => [r.i.code, r.i.name, r.i.group, r.i.category, r.i.unit, r.have, r.v.value, onOrder(s, r.i.id), BANDS[r.l.band].label, r.l.max || '', r.l.days])])}><Download size={17} />Excel</button>
        </div>
        {!list.length ? <Empty>Nothing matches.</Empty> : (
          <Table><table>
            <thead><tr><th>Item</th><th className="r">On hand</th><th>Level</th><th className="r">On order</th><th className="r">Value</th></tr></thead>
            <tbody>{list.slice(0, limit).map(({ i, have, l, v }) => (
              <Fragment key={i.id}>
                <tr className="click" onClick={() => setOpen(open === i.id ? '' : i.id)}>
                  <td><button className="linkish" aria-expanded={open === i.id}>{i.name}</button><div className="mut small">{[i.code, i.category].filter(Boolean).join(' · ')}</div></td>
                  <td className="r nw"><span><b>{num(have)}</b> {i.unit}{i.pack && <span className="mut small blk">{otherUnit(parsePack(i.pack, i.unit), have)}</span>}</span></td>
                  <td><LevelBar l={l} have={have} covered={!due.has(i)} /></td>
                  <td className="r">{onOrder(s, i.id) ? num(onOrder(s, i.id)) : ''}</td>
                  <td className="r nw"><Money v={v} /></td>
                </tr>
                {open === i.id && <tr className="detail"><td colSpan={5} className="wide"><ItemHistory item={i} f={f} /></td></tr>}
              </Fragment>
            ))}</tbody>
          </table></Table>
        )}
        {list.length > limit && <button className="btn" onClick={() => setLimit(limit + 100)}>Show more ({list.length - limit} left)</button>}
      </Card>
    </>
  );
}

function LevelBar({ l, have, covered }: { l: ReturnType<typeof levelOf>; have: number; covered: boolean }) {
  if (l.band === 'none') return <span className="mut small">{have > 0 ? 'No level set' : 'Not in stock'}</span>;
  const b = BANDS[l.band];
  return <div className="lvl"><div className={'bar ' + b.tone}>{have > 0 && <i style={{ width: `${Math.max(3, Math.min(100, l.pct ?? (l.band === 'ok' ? 100 : 20)))}%` }} />}</div><span className="small">{covered && l.band === 'low' ? 'Low, on order' : covered && l.band === 'out' ? 'Out, on order' : b.label}{l.days !== null && have > 0 ? ` · ${num(l.days)} days left` : ''}</span></div>;
}

/** Everything about one item in one place: levels, FIFO batches still on the shelf, and its movements. */
export function ItemHistory({ item, f }: { item: Item; f: FifoResult }) {
  const s = useStore();
  const { can } = useAuth();
  const [edit, setEdit] = useState(false), [n, setN] = useState(8);
  const l = levelOf(s, item), idle = idleDays(s, item.id);
  const batches = fifoKeys(f, item.id).flatMap(k => f.batches[k].filter(b => b.remaining > 0).map(b => ({ ...b, brand: k.slice(item.id.length + 1) })));
  const moves = useMemo(() => ledger(s).filter(m => m.itemId === item.id), [s, item.id]);
  const brands = brandsInStock(s, item.id).filter(b => stockOnHand(s, item.id, b) !== 0);
  const latest = batches.filter(b => !b.unknownCost).slice(-1)[0];
  if (edit) return <ItemEditor item={item} onClose={() => setEdit(false)} />;
  return (
    <>
      <div className="kv">
        <div><small>Daily use</small><b>{l.use ? `${num(l.use)} ${item.unit}` : '—'}</b>{l.useFrom === 'issues' && <span className="mut small"> from issues</span>}</div>
        {item.pack && <div><small>Pack size</small><b>{item.pack}</b></div>}
        <div><small>Lead time</small><b>{item.leadDays ? `${item.leadDays} days` : '—'}</b></div>
        <div><small>Minimum</small><b>{item.minStock ? num(item.minStock) : '—'}</b></div>
        <div><small>Maximum</small><b>{l.max ? num(l.max) : '—'}</b></div>
        <div><small>Latest price</small><b>{latest ? inr(latest.price) : '—'}</b></div>
        <div><small>Last moved</small><b>{idle === null ? '—' : idle === 0 ? 'today' : `${idle} days ago`}</b></div>
        {brands.length > 1 && brands.map(b => <div key={b}><small>{brandLabel(b)}</small><b>{num(stockOnHand(s, item.id, b))}</b></div>)}
        {can('master.manage') && <button className="btn sm" onClick={() => setEdit(true)}>Edit item</button>}
      </div>
      <div className="grid2">
        <div><h3>Batches on the shelf</h3>
          {!batches.length ? <Empty>None in stock.</Empty> : <Table><table>
            <thead><tr><th>Received</th><th className="r">Left</th><th className="r">Price</th><th className="r">Value</th></tr></thead>
            <tbody>{batches.map((b, k) => <tr key={k}><td>{b.date ? fmtDate(b.date) : 'Opening'}<div className="mut small">{b.ref}{b.brand ? ` · ${b.brand}` : ''}{k === 0 ? ' · goes out first' : ''}</div></td><td className="r">{num(b.remaining)}</td><td className="r">{b.unknownCost ? <span className="bad">no cost</span> : inr(b.price)}</td><td className="r">{inr(b.remaining * b.price)}</td></tr>)}</tbody>
          </table></Table>}
        </div>
        <div><h3>In and out</h3>
          {!moves.length ? <Empty>No movements.</Empty> : <Table><table>
            <thead><tr><th>Date</th><th>For / from</th><th className="r">Qty</th></tr></thead>
            <tbody>{moves.slice(0, n).map(m => <tr key={m.key}><td className="nw">{fmtDate(m.date)}</td><td>{m.ref || m.note}<div className="mut small">{[m.type === 'OUT' && m.note, m.by].filter(Boolean).join(' · ')}</div></td><td className="r"><Qty m={m} /></td></tr>)}</tbody>
          </table></Table>}
          {moves.length > n && <button className="btn sm" onClick={() => setN(n + 50)}>Older</button>}
        </div>
      </div>
    </>
  );
}
export function Qty({ m }: { m: { type: string; qty: number } }) {
  const out = m.type === 'OUT' || m.qty < 0;
  return <b className={'nw ' + (out ? 'bad' : 'ok')}>{out ? '−' : '+'}{num(Math.abs(m.qty))}</b>;
}

/** Items at a low level, under the vendor who sells them cheapest, ready to become a PO. */
function ToOrder() {
  const s = useStore();
  const { can } = useAuth();
  const snap = useSnap();
  const groups = useMemo(() => {
    const m = new Map<string, { name: string; rows: { i: Item; have: number; qty: number; price?: number; brand?: string }[] }>();
    s.items.filter(i => i.active).forEach(i => {
      const qty = orderNow(s, i);
      if (!qty) return;
      const best = offersFor(s, i.id).filter(o => o.vendor.active)[0];
      const id = best?.vendor.id ?? '';
      if (!m.has(id)) m.set(id, { name: best?.vendor.name ?? 'No vendor price yet', rows: [] });
      m.get(id)!.rows.push({ i, have: stockOnHand(s, i.id), qty, price: best?.price, brand: best?.brand });
    });
    return [...m.entries()].sort((a, b) => Number(!a[0]) - Number(!b[0]) || b[1].rows.length - a[1].rows.length);
  }, [s]);
  const none = s.items.filter(i => i.active && levelOf(s, i).band === 'none').length;
  const all = groups.flatMap(([, g]) => g.rows.map(r => [g.name, r.i.code, r.i.name, normBrand(r.brand), r.i.unit, r.have, onOrder(s, r.i.id) + planned(s, r.i.id), r.qty, r.price]));
  return (
    <>
      {none > 0 && <div className="note">{num(none)} items have no level yet, so they never show here. {can('master.manage') ? <>Set a minimum, or daily use and lead time, in <Link to="/items">Items</Link>.</> : 'The Admin can set one under Items & Prices.'}</div>}
      {!groups.length ? <Card><Empty>Nothing needs ordering.</Empty></Card> : <div className="toolbar"><button className="btn" onClick={() => downloadCsv('To order', [['Vendor', 'Item Code', 'Item Name', 'Brand', 'Unit', 'On hand', 'Already ordered', 'Order', 'Price'], ...all])}><Download size={17} />Excel</button></div>}
      {groups.map(([id, g]) => (
        <Card key={id || 'none'} title={g.name} actions={id && can('po.save') && snap.user?.screens.includes('Purchase Orders') ? <Link to={`/pos/new/${id}`} className="btn primary sm">Make PO</Link> : undefined}>
          <OrderRows rows={g.rows} />
        </Card>
      ))}
    </>
  );
}
function OrderRows({ rows }: { rows: { i: Item; have: number; qty: number; price?: number; brand?: string }[] }) {
  const s = useStore();
  const [n, setN] = useState(30);
  return (
    <>
      <Table><table>
        <thead><tr><th>Item</th><th className="r">On hand</th><th className="r">Already ordered</th><th className="r">Order</th><th className="r">Amount</th></tr></thead>
        <tbody>{rows.slice(0, n).map(r => <tr key={r.i.id}><td><b>{r.i.name}</b>{r.brand && <span className="brandtag">{r.brand}</span>}</td><td className="r nw">{num(r.have)} {itemOf(s, r.i.id)?.unit}</td>
          <td className="r">{num(onOrder(s, r.i.id) + planned(s, r.i.id))}</td><td className="r"><b>{num(r.qty)}</b></td><td className="r">{r.price === undefined ? <Badge>No price</Badge> : inr(r.price * r.qty)}</td></tr>)}</tbody>
      </table></Table>
      {rows.length > n && <button className="btn sm" onClick={() => setN(n + 100)}>Show more ({rows.length - n} left)</button>}
    </>
  );
}
