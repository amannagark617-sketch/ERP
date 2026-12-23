import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { useSnap, useStore } from '../store';
import { fifo, fifoValue, itemOf, ledger, stockOnHand } from '../domain';
import { idleDays } from '../levels';
import { normBrand } from '../shared/keys';
import { Card, DateInput, Empty, ItemPicker, Stat, Table, Tabs } from '../ui';
import { addDays, fmtDate, inr, inr0, num, today } from '../utils';
import { downloadCsv } from '../csv';
import { Qty } from './Stock';

const PRESETS: [string, string, () => [string, string]][] = [
  ['today', 'Today', () => [today(), today()]],
  ['yesterday', 'Yesterday', () => [addDays(today(), -1), addDays(today(), -1)]],
  ['7', 'Last 7 days', () => [addDays(today(), -6), today()]],
  ['month', 'This month', () => [today().slice(0, 8) + '01', today()]],
  ['last', 'Last month', () => { const end = addDays(today().slice(0, 8) + '01', -1); return [end.slice(0, 8) + '01', end]; }],
  ['90', 'Last 90 days', () => [addDays(today(), -89), today()]],
  ['all', 'All', () => ['', '9999']],
];
type Kind = 'moves' | 'use' | 'dead' | 'value';

/** The reports of the old inventory app in one place: movements, consumption, dead stock and value by group. */
export function StockReports() {
  const [kind, setKind] = useState<Kind>('moves');
  return (
    <>
      <div className="toolbar"><Tabs value={kind} onChange={setKind} tabs={[{ id: 'moves', label: 'In and out' }, { id: 'use', label: 'Consumption' }, { id: 'dead', label: 'Not moving' }, { id: 'value', label: 'Value by group' }]} /></div>
      {kind === 'moves' && <Moves />}{kind === 'use' && <Consumption />}{kind === 'dead' && <Dead />}{kind === 'value' && <ByGroup />}
    </>
  );
}

function usePeriod(start: string) {
  const [p, setP] = useState(start), [own, setOwn] = useState<[string, string]>([addDays(today(), -29), today()]);
  const snap = useSnap();
  const [from, to] = p === 'own' ? own : PRESETS.find(x => x[0] === p)![2]();
  const ui = <>
    <select aria-label="Period" value={p} onChange={e => setP(e.target.value)}>{PRESETS.map(x => <option key={x[0]} value={x[0]}>{x[1]}</option>)}<option value="own">Choose dates</option></select>
    {p === 'own' && <><DateInput value={own[0]} onChange={v => setOwn([v, own[1]])} /><DateInput value={own[1]} onChange={v => setOwn([own[0], v])} /></>}
  </>;
  const cut = snap.partial && from < snap.cutoff ? <p className="mut small">Shows movements since {fmtDate(snap.cutoff)}. Press “Load full history” above for older ones.</p> : null;
  return { from, to, ui, cut };
}

function Moves() {
  const s = useStore();
  const f = fifo(s);
  const { from, to, ui, cut } = usePeriod('month');
  const [type, setType] = useState(''), [item, setItem] = useState(''), [n, setN] = useState(100);
  const log = useMemo(() => ledger(s).filter(m => m.date >= from && m.date <= to && (!type || m.type === type) && (!item || m.itemId === item)), [s, from, to, type, item]);
  return (
    <Card>
      <div className="toolbar">{ui}
        <select aria-label="Type" value={type} onChange={e => setType(e.target.value)}><option value="">In and out</option><option value="IN">In</option><option value="OUT">Out</option><option value="ADJUST">Corrections</option></select>
        {item ? <button className="btn" onClick={() => setItem('')}>{itemOf(s, item)?.name} ✕</button> : <div style={{ flex: 1, minWidth: 200, maxWidth: 340 }}><ItemPicker onPick={setItem} placeholder="All items – type to pick one" /></div>}
        <button className="btn end" onClick={() => downloadCsv('Stock movements', [['Date', 'Type', 'Item Code', 'Item Name', 'Brand', 'Qty', 'Unit', 'FIFO cost', 'Reference', 'Note', 'By'],
          ...log.map(m => [fmtDate(m.date), m.type, itemOf(s, m.itemId)?.code, itemOf(s, m.itemId)?.name, normBrand(m.brand), m.type === 'OUT' ? -m.qty : m.qty, itemOf(s, m.itemId)?.unit, f.cost[m.key], m.ref, m.note, m.by])])}><Download size={17} />Excel</button>
      </div>
      {cut}
      {!log.length ? <Empty>No movements in this period.</Empty> : <Table><table>
        <thead><tr><th>Item</th><th>Date</th><th className="r">Qty</th><th>For / from</th><th className="r">FIFO cost</th><th>By</th></tr></thead>
        <tbody>{log.slice(0, n).map(m => <tr key={m.key}><td><b>{itemOf(s, m.itemId)?.name}</b>{normBrand(m.brand) && <span className="brandtag">{normBrand(m.brand)}</span>}</td><td className="nw">{fmtDate(m.date)}</td><td className="r"><Qty m={m} /></td>
          <td>{m.ref}{m.note && m.note !== m.ref && <div className="mut small">{m.note}</div>}</td><td className="r">{f.cost[m.key] !== undefined ? inr(f.cost[m.key]) : ''}</td><td className="mut">{m.by}</td></tr>)}</tbody>
      </table></Table>}
      {log.length > n && <button className="btn" onClick={() => setN(n + 200)}>Show more ({log.length - n} left)</button>}
    </Card>
  );
}

function Consumption() {
  const s = useStore();
  const f = fifo(s);
  const { from, to, ui, cut } = usePeriod('month');
  const { items, depts, cost } = useMemo(() => {
    const items = new Map<string, { qty: number; cost: number }>(), depts = new Map<string, number>();
    ledger(s).filter(m => m.type === 'OUT' && m.date >= from && m.date <= to).forEach(m => {
      const c = f.cost[m.key] ?? 0, x = items.get(m.itemId) ?? { qty: 0, cost: 0 };
      items.set(m.itemId, { qty: x.qty + m.qty, cost: x.cost + c });
      const d = m.ref || 'Not given'; depts.set(d, (depts.get(d) ?? 0) + c);
    });
    return { items: [...items.entries()].sort((a, b) => b[1].cost - a[1].cost), depts: [...depts.entries()].sort((a, b) => b[1] - a[1]), cost: [...items.values()].reduce((a, x) => a + x.cost, 0) };
  }, [s, f, from, to]);
  const max = Math.max(1, ...depts.map(d => d[1]));
  return (
    <Card>
      <div className="toolbar">{ui}<button className="btn end" onClick={() => downloadCsv('Consumption', [['Item Code', 'Item Name', 'Group', 'Category', 'Used', 'Unit', 'FIFO cost'], ...items.map(([id, x]) => { const i = itemOf(s, id); return [i?.code, i?.name, i?.group, i?.category, x.qty, i?.unit, x.cost]; })])}><Download size={17} />Excel</button></div>
      {cut}
      {!items.length ? <Empty>Nothing was issued in this period.</Empty> : <>
        <p className="bignum">{inr(cost)}</p><p className="mut">cost of material issued</p>
        <div className="bars" style={{ marginBottom: 18 }}>{depts.slice(0, 8).map(([d, v]) => <div className="bar-row" key={d}><span>{d}</span><div className="bar"><i style={{ width: `${(v / max) * 100}%` }} /></div><b>{inr(v)}</b></div>)}</div>
        <Table><table><thead><tr><th>Item</th><th className="r">Used</th><th className="r">Cost</th></tr></thead>
          <tbody>{items.slice(0, 100).map(([id, x]) => <tr key={id}><td><b>{itemOf(s, id)?.name}</b></td><td className="r nw">{num(x.qty)} {itemOf(s, id)?.unit}</td><td className="r">{inr(x.cost)}</td></tr>)}</tbody></table></Table>
        {items.length > 100 && <p className="mut small">First 100 of {items.length}. The Excel file has them all.</p>}
      </>}
    </Card>
  );
}

function Dead() {
  const s = useStore();
  const f = fifo(s);
  const [days, setDays] = useState(60);
  const rows = useMemo(() => s.items.filter(i => i.active && stockOnHand(s, i.id) > 0).map(i => ({ i, d: idleDays(s, i.id) ?? Infinity, v: fifoValue(f, i.id).value })).filter(r => r.d >= days).sort((a, b) => b.v - a.v), [s, f, days]);
  const label = (d: number) => (Number.isFinite(d) ? `${num(d)} days` : 'long ago');
  return (
    <Card>
      <div className="toolbar"><select aria-label="Days without movement" value={days} onChange={e => setDays(+e.target.value)}>{[30, 60, 90, 180].map(d => <option key={d} value={d}>Not moved for {d} days</option>)}</select>
        <button className="btn end" onClick={() => downloadCsv('Not moving', [['Item Code', 'Item Name', 'Group', 'Category', 'On hand', 'Unit', 'Not moved for', 'FIFO value'], ...rows.map(r => [r.i.code, r.i.name, r.i.group, r.i.category, stockOnHand(s, r.i.id), r.i.unit, label(r.d), r.v])])}><Download size={17} />Excel</button></div>
      {!rows.length ? <Empty>All stock has moved in this time.</Empty> : <>
        <div className="grid"><Stat label="Money sitting still" value={inr0(rows.reduce((a, r) => a + r.v, 0))} tone="amber" /><Stat label="Items" value={rows.length} /></div>
        <Table><table><thead><tr><th>Item</th><th className="r">On hand</th><th className="r">Last moved</th><th className="r">Value</th></tr></thead>
          <tbody>{rows.slice(0, 100).map(r => <tr key={r.i.id}><td><b>{r.i.name}</b></td><td className="r nw">{num(stockOnHand(s, r.i.id))} {r.i.unit}</td><td className="r">{label(r.d)}{Number.isFinite(r.d) && ' ago'}</td><td className="r">{inr(r.v)}</td></tr>)}</tbody></table></Table>
        {rows.length > 100 && <p className="mut small">First 100 of {rows.length}. The Excel file has them all.</p>}
      </>}
    </Card>
  );
}

function ByGroup() {
  const s = useStore();
  const f = fifo(s);
  const [by, setBy] = useState<'group' | 'category'>('group');
  const rows = useMemo(() => {
    const m = new Map<string, { items: number; stocked: number; value: number }>();
    s.items.filter(i => i.active).forEach(i => { const k = i[by] || 'Not set', x = m.get(k) ?? { items: 0, stocked: 0, value: 0 }; m.set(k, { items: x.items + 1, stocked: x.stocked + (stockOnHand(s, i.id) > 0 ? 1 : 0), value: x.value + fifoValue(f, i.id).value }); });
    return [...m.entries()].sort((a, b) => b[1].value - a[1].value);
  }, [s, f, by]);
  const total = rows.reduce((a, r) => a + r[1].value, 0), max = Math.max(1, ...rows.map(r => r[1].value));
  return (
    <Card>
      <div className="toolbar"><select aria-label="Split by" value={by} onChange={e => setBy(e.target.value as 'group')}><option value="group">By group</option><option value="category">By category</option></select>
        <button className="btn end" onClick={() => downloadCsv('Stock value', [[by === 'group' ? 'Group' : 'Category', 'Items', 'In stock', 'FIFO value'], ...rows.map(([k, x]) => [k, x.items, x.stocked, x.value])])}><Download size={17} />Excel</button></div>
      <p className="bignum">{inr(total)}</p><p className="mut">stock value today (FIFO)</p>
      <div className="bars">{rows.map(([k, x]) => <div className="bar-row" key={k}><span title={k}>{k}</span><div className="bar"><i style={{ width: `${(x.value / max) * 100}%` }} /></div><b>{inr(x.value)}</b></div>)}</div>
    </Card>
  );
}
