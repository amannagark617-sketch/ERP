import { useState } from 'react';
import { Boxes, ClipboardList, PackageCheck, Wallet } from 'lucide-react';
import { useAuth, useSnap, useStore } from '../store';
import { approvalRoute, displayStatus, isDelayed, isLowStock, isOpenPO, isReceivable, outstanding, poValue, receiptBalance, vendorOf } from '../domain';
import { Badge, Card, Empty, Link, PageHead, QuickApprove, Stat, Table } from '../ui';
import { fmtDate, inr, inr0, today } from '../utils';
import type { PurchaseOrder } from '../types';
import { ManagerInsights, PayablesAgeing, PoPipeline, QuickActions, StockWatch } from './Insights';

export default function Dashboard() {
  const s = useStore();
  const { user, can, role, sees } = useAuth();
  const [more, setMore] = useState(false);
  const delayed = s.pos.filter(p => isDelayed(s, p));
  const inbox: { to: string; text: string; sub: string; po?: PurchaseOrder }[] = [];
  const name = (id: string) => vendorOf(s, id)?.name ?? '';

  if (can('po.save')) {
    s.pos.filter(p => p.status === 'Rejected').forEach(p => inbox.push({ to: `/pos/${p.id}`, text: `${p.poNo} was not approved`, sub: 'Edit quantity and resubmit' }));
    s.pos.filter(p => p.status === 'Draft').forEach(p => inbox.push({ to: `/pos/${p.id}`, text: `${p.poNo} is a draft`, sub: 'Submit for approval' }));
  }
  if (can('po.send')) {
    s.pos.filter(p => p.status === 'Approved' && p.advanceStatus !== 'Requested').forEach(p => inbox.push({ to: `/pos/${p.id}`, text: `${p.poNo} is ready to send to the vendor`, sub: name(p.vendorId) }));
    delayed.forEach(p => inbox.push({ to: `/pos/${p.id}`, text: `${p.poNo} is delayed – follow up`, sub: `Expected ${fmtDate(p.expectedDate)}` }));
  }
  if (can('po.approve')) s.pos.filter(p => p.status === 'Pending ' + role).forEach(p => inbox.push({ to: `/pos/${p.id}`, text: `Approve ${p.poNo} · ${name(p.vendorId)}`, sub: `${inr(poValue(p))} · route ${approvalRoute(p).join(' → ')}`, po: p }));
  if (can('advance.pay')) s.pos.filter(p => p.advanceStatus === 'Requested').forEach(p => inbox.push({ to: '/accounts', text: `Pay advance for ${p.poNo}`, sub: inr(p.advanceAmount) }));
  if (can('invoice.accept')) s.receipts.filter(r => !r.accepted).forEach(r => inbox.push({ to: '/accounts', text: `Accept invoice ${r.invoiceNo}`, sub: inr(r.grandTotal) }));
  if (can('receipt.create')) s.pos.filter(p => isReceivable(s, p)).forEach(p => inbox.push({ to: `/receipts/${p.id}/new`, text: `Receive goods for ${p.poNo}`, sub: name(p.vendorId) }));
  if (can('master.manage')) s.pos.forEach(p => p.lines.filter(l => l.queryStatus === 'Open').forEach(l =>
    inbox.push({ to: '/items', text: `Price query on ${p.poNo}`, sub: l.queryNote ?? '' })));
  const low = s.items.filter(i => i.active && isLowStock(s, i));
  if (sees('Stock') && low.length && (can('master.manage') || can('receipt.create') || can('po.save'))) inbox.push({ to: '/stock/order', text: `${low.length} item${low.length === 1 ? '' : 's'} to order`, sub: low.slice(0, 3).map(i => i.name).join(', ') + (low.length > 3 ? '…' : '') });

  const payables = s.receipts.filter(r => r.accepted).reduce((a, r) => a + receiptBalance(s, r), 0);
  const toApprove = s.pos.filter(p => p.status.startsWith('Pending')).length;
  const advDue = s.pos.filter(p => p.advanceStatus === 'Requested').length;
  const toAccept = s.receipts.filter(r => !r.accepted).length;
  const snap = useSnap();

  return (
    <>
      <PageHead title={`Hello, ${user?.name.split(' ')[0] ?? ''}`} sub={inbox.length ? `${inbox.length} thing${inbox.length === 1 ? '' : 's'} waiting for you` : 'Nothing is waiting for you'} />
      {snap.issues.length > 0 && <Card title={`Check the Google Sheet (${snap.issues.length})`}><ul className="plain">{snap.issues.slice(0, 8).map(x => <li key={x}>{x}</li>)}</ul></Card>}
      <QuickActions />
      {/* Each role gets only the numbers it works with */}
      <div className="grid">
        {(can('po.save') || can('receipt.create') || can('po.approve')) && <Stat to="/pos" label="Open POs" value={s.pos.filter(p => isOpenPO(s, p)).length} />}
        {(can('po.save') || can('receipt.create')) && <Stat to="/pos" label="Delayed POs" value={delayed.length} tone={delayed.length ? 'red' : 'green'} />}
        {(can('po.save') || can('po.approve')) && <Stat to="/pos" label="Awaiting approval" value={toApprove} tone={toApprove ? 'amber' : ''} />}
        {can('advance.pay') && <Stat to="/accounts" label="Advances to pay" value={advDue} tone={advDue ? 'amber' : 'green'} />}
        {can('invoice.accept') && <Stat to="/accounts" label="Invoices to accept" value={toAccept} tone={toAccept ? 'amber' : 'green'} />}
        {sees('Accounts') && <Stat to="/accounts" label="Payables outstanding" value={inr0(payables)} />}
        {sees('Stock') && <Stat to="/stock/order" label="Items to order" value={low.length} tone={low.length ? 'amber' : 'green'} />}
      </div>
      {inbox.length > 0 && <Card title="To do">
        <ul className="todo">{inbox.slice(0, more ? 200 : 6).map((i, k) => (
          <li key={k}><span className={'ic' + (/delayed|not approved/.test(i.text) ? ' red' : /to order|Approve/.test(i.text) ? ' amber' : '')}>{i.to.startsWith('/stock') ? <Boxes size={19} /> : i.to === '/accounts' ? <Wallet size={19} /> : i.to.startsWith('/receipts') ? <PackageCheck size={19} /> : <ClipboardList size={19} />}</span>
            <div className="tx"><Link to={i.to}>{i.text}</Link><small>{i.sub}</small></div>{i.po && <div className="row"><QuickApprove po={i.po} /></div>}</li>
        ))}</ul>
        {inbox.length > 6 && <button className="btn sm" onClick={() => setMore(!more)}>{more ? 'Show less' : `Show all ${inbox.length}`}</button>}
      </Card>}
      {can('po.approve') && <ManagerInsights />}
      <div className="grid2">
        {(can('po.save') || can('po.approve')) && sees('Purchase Orders') && <PoPipeline />}
        {sees('Accounts') && (can('payment.make') || can('invoice.accept') || can('po.approve')) && <PayablesAgeing />}
      </div>
      {sees('Stock') && <StockWatch />}
      <Card title="Recent purchase orders" actions={sees('Purchase Orders') && <Link to="/pos">View all</Link>}>
        {s.pos.length === 0 ? <Empty>No purchase orders yet.</Empty> : (
          <Table><table>
            <thead><tr><th>PO</th><th>Vendor</th><th className="r">Value</th><th>Expected</th><th>Status</th>{sees('Accounts') && <th className="r">Outstanding</th>}</tr></thead>
            <tbody>{[...s.pos].sort((a, b) => b.date.localeCompare(a.date) || b.poNo.localeCompare(a.poNo)).slice(0, 6).map(p => (
              <tr key={p.id}>
                <td><Link to={`/pos/${p.id}`}>{p.poNo || 'New'}</Link></td><td>{name(p.vendorId)}</td>
                <td className="r">{inr(poValue(p))}</td><td className={p.expectedDate < today() && isOpenPO(s, p) ? 'bad' : ''}>{fmtDate(p.expectedDate)}</td>
                <td><Badge>{displayStatus(s, p)}</Badge> {isDelayed(s, p) && <Badge>Delay</Badge>}</td>
                {sees('Accounts') && <td className="r">{inr(outstanding(s, p.id))}</td>}
              </tr>
            ))}</tbody>
          </table></Table>
        )}
      </Card>
    </>
  );
}
