import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useAuth, useStore } from '../store';
import { displayStatus, isDelayed, isOpenPO, outstanding, payStatus, pendingValue, poValue, totalPending, vendorOf } from '../domain';
import { Badge, Card, Empty, Link, Older, PageHead, QuickApprove, SearchBox, Table, Tabs } from '../ui';
import { fmtDate, inr } from '../utils';

const TABS = ['All', 'Awaiting approval', 'Open', 'Delayed', 'Closed'] as const;

export default function PoList() {
  const s = useStore();
  const { can, sees, role } = useAuth();
  const [tab, setTab] = useState<(typeof TABS)[number]>(() => (can('po.approve') && s.pos.some(p => p.status === 'Pending ' + role) ? 'Awaiting approval' : 'All'));
  const mine = (p: { status: string }) => can('po.approve') && p.status === 'Pending ' + role;
  const [q, setQ] = useState(''), [limit, setLimit] = useState(50);
  const rows = [...s.pos].reverse().filter(p => {
    if (q && !`${p.poNo} ${vendorOf(s, p.vendorId)?.name ?? ''}`.toLowerCase().includes(q.toLowerCase())) return false;
    const st = displayStatus(s, p);
    if (tab === 'Awaiting approval') return p.status.startsWith('Pending');
    if (tab === 'Open') return isOpenPO(s, p);
    if (tab === 'Delayed') return isDelayed(s, p);
    if (tab === 'Closed') return st === 'Closed';
    return true;
  });
  return (
    <>
      <PageHead title="Purchase orders">{can('po.save') && <Link to="/pos/new" className="btn primary"><Plus size={18} />New PO</Link>}</PageHead>
      <div className="toolbar"><Tabs value={tab} onChange={t => { setTab(t); setLimit(50); }} tabs={TABS.map(t => ({ id: t, label: t, count: t === 'Awaiting approval' ? s.pos.filter(mine).length : 0 }))} />
        <SearchBox value={q} onChange={setQ} placeholder="Search PO or vendor" /></div>
      <Card>
        {rows.length === 0 ? <Empty>No purchase orders here.</Empty> : (
          <Table><table>
            <thead><tr><th>PO</th><th>Date</th><th>Vendor</th><th>Dept</th><th className="r">Value</th><th>Expected</th><th className="r">Pending qty</th><th className="r">Pending value</th><th>Status</th>{sees('Accounts') && <><th>Payment</th><th className="r">Outstanding</th></>}{rows.some(mine) && <th>Your approval</th>}</tr></thead>
            <tbody>{rows.slice(0, limit).map(p => (
              <tr key={p.id} className={isDelayed(s, p) ? 'hl' : ''}>
                <td><Link to={`/pos/${p.id}`}>{p.poNo}</Link></td><td className="nw">{fmtDate(p.date)}</td><td>{vendorOf(s, p.vendorId)?.name}</td><td>{p.department}</td>
                <td className="r">{inr(poValue(p))}</td><td className="nw">{fmtDate(p.expectedDate)}</td>
                <td className="r">{p.status === 'Sent to Vendor' ? totalPending(s, p) : ''}</td><td className="r">{p.status === 'Sent to Vendor' && totalPending(s, p) > 0 ? inr(pendingValue(s, p)) : ''}</td>
                <td><Badge>{displayStatus(s, p)}</Badge> {isDelayed(s, p) && <Badge>Delay</Badge>}</td>
                {sees('Accounts') && <><td>{(p.status === 'Sent to Vendor' || p.advanceStatus === 'Advance Paid' || p.advanceStatus === 'Fully Paid') ? <span className={payStatus(s, p).tone}>{payStatus(s, p).label}</span> : <span className="mut">—</span>}</td><td className="r">{inr(outstanding(s, p.id))}</td></>}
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
