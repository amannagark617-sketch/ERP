import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useAuth, useStore } from '../store';
import { displayStatus, isDelayed, outstanding, payStatus, pendingValue, poValue, totalPending, vendorOf } from '../domain';
import { Badge, Card, Empty, Link, Older, PageHead, QuickApprove, SearchBox, Table, Tabs, go, tap } from '../ui';
import { fmtDate, inr, num } from '../utils';

const TABS = ['Running', 'To approve', 'Finished'] as const;

export default function PoList() {
  const s = useStore();
  const { can, sees, role } = useAuth();
  const [tab, setTab] = useState<(typeof TABS)[number]>(() => (can('po.approve') && s.pos.some(p => p.status === 'Pending ' + role) ? 'To approve' : 'Running'));
  const mine = (p: { status: string }) => can('po.approve') && p.status === 'Pending ' + role;
  const [q, setQ] = useState(''), [limit, setLimit] = useState(50);
  const rows = [...s.pos].reverse().filter(p => {
    if (q && !`${p.poNo} ${vendorOf(s, p.vendorId)?.name ?? ''}`.toLowerCase().includes(q.toLowerCase())) return false;
    const st = displayStatus(s, p);
    if (q) return true; // a search looks everywhere
    if (tab === 'To approve') return p.status.startsWith('Pending');
    return (st === 'Closed') === (tab === 'Finished');
  }).sort((a, b) => Number(isDelayed(s, b)) - Number(isDelayed(s, a))); // late ones on top
  return (
    <>
      <PageHead title="Purchase orders">{can('po.save') && <Link to="/pos/new" className="btn primary"><Plus size={18} />New PO</Link>}</PageHead>
      <div className="toolbar"><Tabs value={tab} onChange={t => { setTab(t); setLimit(50); }} tabs={TABS.map(t => ({ id: t, label: t, count: t === 'To approve' ? s.pos.filter(mine).length : 0 }))} />
        <SearchBox value={q} onChange={setQ} placeholder="Search PO or vendor" /></div>
      <Card>
        {rows.length === 0 ? <Empty>No purchase orders here.</Empty> : (
          <Table><table>
            <thead><tr><th>PO</th><th>Vendor</th><th className="r">Value</th><th>Expected</th><th>Status</th>{sees('Accounts') && <th className="r">To pay</th>}{rows.some(mine) && <th>Your approval</th>}</tr></thead>
            <tbody>{rows.slice(0, limit).map(p => (
              <tr key={p.id} {...tap(() => go(`/pos/${p.id}`))} className={'click' + (isDelayed(s, p) ? ' hl' : '')}>
                <td className="nw"><Link to={`/pos/${p.id}`}>{p.poNo}</Link><div className="mut small">{fmtDate(p.date)}</div></td><td>{vendorOf(s, p.vendorId)?.name}</td>
                <td className="r nw">{inr(poValue(p))}</td><td className="nw">{fmtDate(p.expectedDate)}</td>
                <td><Badge>{displayStatus(s, p)}</Badge> {isDelayed(s, p) && <Badge>Delay</Badge>}{p.status === 'Sent to Vendor' && totalPending(s, p) > 0 && <div className="mut small">{num(totalPending(s, p))} to come · {inr(pendingValue(s, p))}</div>}</td>
                {sees('Accounts') && <td className="r nw">{outstanding(s, p.id) ? <b>{inr(outstanding(s, p.id))}</b> : ''}{(p.status === 'Sent to Vendor' || p.advanceStatus === 'Advance Paid' || p.advanceStatus === 'Fully Paid') && <div className={'small ' + payStatus(s, p).tone}>{payStatus(s, p).label}</div>}</td>}
                {rows.some(mine) && <td><QuickApprove po={p} /></td>}
              </tr>
            ))}</tbody>
          </table></Table>
        )}
        {rows.length > limit && <button className="btn" onClick={() => setLimit(limit + 100)}>Show more ({rows.length - limit} left)</button>}
      </Card>
      <Older />
    </>
  );
}
