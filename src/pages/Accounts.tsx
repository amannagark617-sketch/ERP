import { Fragment, ReactNode, useState } from 'react';
import { actions, useAuth, useStore } from '../store';
import { lineName, poOf, receiptBalance, vendorAccount, vendorOf } from '../domain';
import { Badge, Card, DateInput, Empty, Field, FileLink, Link, Older, PayForm, SaveButton, Tabs, ask, run, sure, Table, go, tap } from '../ui';
import { addDays, fmtDate, inr, round2, today } from '../utils';
import { cfg } from '../config';
import { Receipt } from '../types';
import { BillDetails } from './BillDetails';

export default function Accounts() {
  const s = useStore();
  const { can: perm, role, sees } = useAuth();
  const [paying, setPaying] = useState<string>();
  const [advPay, setAdvPay] = useState<string>();
  const [tab, setTab] = useState<'pay' | 'vendors' | 'done'>('pay');
  const [bill, setBill] = useState('');
  const [shown, setShown] = useState(40);
  const canPay = perm('payment.make'), canAccept = perm('invoice.accept'), canAdv = perm('advance.pay'), canOpen = perm('opening.add');

  const open = s.receipts.filter(r => r.accepted && receiptBalance(s, r) > 0).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const msme = open.filter(r => r.type === 'Invoice' && vendorOf(s, r.vendorId)?.msme);
  const others = open.filter(r => r.type === 'Invoice' && !vendorOf(s, r.vendorId)?.msme);
  const old = open.filter(r => r.type === 'Opening');
  const advReq = s.pos.filter(p => p.advanceStatus === 'Requested');
  const toAccept = s.receipts.filter(r => !r.accepted);
  const sum = (a: Receipt[]) => a.reduce((x, r) => x + receiptBalance(s, r), 0);

  /** The total on the paper bill is compared with the goods received; a difference must be explained, not overlooked. */
  const accept = async (r: Receipt) => {
    const v = await ask({ title: `Accept invoice ${r.invoiceNo}`, text: `Goods received with tax: ${inr(r.grandTotal)}`, yes: 'Accept', fields: [{ key: 'total', label: 'Total printed on the bill', value: String(r.grandTotal), required: true }] });
    if (!v) return;
    const total = Number(v.total.replace(/[₹,\s]/g, '')), diff = round2(total - r.grandTotal);
    if (Math.abs(diff) > cfg.tolerance && !(await sure(`The bill is ${inr(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'}`, diff > 0 ? 'Book the difference as freight / other charges? If a price is wrong, cancel and ask the vendor for a correct bill.' : 'Book the difference as a discount? If goods are missing, cancel and let the store correct the receipt.', 'Book it'))) return;
    await run(() => actions.acceptInvoice(r.id, total), 'Invoice accepted');
  };

  const table = (rows: Receipt[]): ReactNode => rows.length === 0 ? <Empty>Nothing pending.</Empty> : (
    <Table><table>
      <thead><tr><th>Vendor</th><th>Reference</th><th>Due</th><th className="r">To pay</th><th></th></tr></thead>
      <tbody>{rows.map(r => {
        const v = vendorOf(s, r.vendorId);
        const po = poOf(s, r.poId);
        const overdue = r.dueDate < today();
        return (
          <Fragment key={r.id}>
            <tr {...tap(() => setBill(bill === r.id ? '' : r.id))} className={'click' + (overdue ? ' hl' : '')}>
              <td><button className="linkish" aria-expanded={bill === r.id} onClick={() => setBill(bill === r.id ? '' : r.id)}>{v?.name}</button> {v?.msme && <Badge>MSME</Badge>}{r.type === 'Opening' && <span className="brandtag">Old balance</span>}</td>
              <td>{po ? <Link to={`/pos/${po.id}`}>Invoice {r.invoiceNo} ({po.poNo})</Link> : r.invoiceNo}</td>
              <td className={overdue ? 'bad' : ''}>{fmtDate(r.dueDate)}{overdue && ' (overdue)'}</td>
              <td className="r nw">{inr(receiptBalance(s, r))}{receiptBalance(s, r) < r.payable && <div className="mut small">of {inr(r.payable)}</div>}</td>
              <td className="r">{canPay && <button className="btn sm primary" onClick={() => setPaying(paying === r.id ? undefined : r.id)}>Pay</button>}</td>
            </tr>
            {bill === r.id && <tr className="detail"><td colSpan={5} className="wide"><BillDetails r={r} /></td></tr>}
            {paying === r.id && (
              <tr><td colSpan={5}>
                <PayForm max={receiptBalance(s, r)} defaultAmount={receiptBalance(s, r)} folder={po?.poNo ?? 'Old balances'} onCancel={() => setPaying(undefined)}
                  onSubmit={async (a, d, shot) => { if (await run(() => actions.payInvoice(r.id, a, d, shot))) setPaying(undefined); }} />
              </td></tr>
            )}
          </Fragment>
        );
      })}</tbody>
    </table></Table>
  );

  return (
    <>
      <div className="page-h"><h2>Accounts</h2></div>
      {!canPay && !canAccept && <div className="note">You are viewing as {role}. Payments and acceptances are done by Accounts.</div>}
      <div className="toolbar"><Tabs value={tab} onChange={setTab} tabs={[{ id: 'pay', label: 'To pay', count: advReq.length + toAccept.length }, { id: 'vendors', label: 'By vendor' }, { id: 'done', label: 'Paid' }]} /></div>

      {tab === 'pay' && <>
        {advReq.length > 0 && <Card title="Advance payment requests">
        {(
          <Table><table>
            <thead><tr><th>PO</th><th>Vendor</th><th className="r">Advance</th><th></th></tr></thead>
            <tbody>{advReq.map(p => (
              <Fragment key={p.id}>
                <tr><td><Link to={`/pos/${p.id}`}>{p.poNo}</Link></td><td>{vendorOf(s, p.vendorId)?.name}</td><td className="r">{inr(p.advanceAmount)}</td>
                  <td className="r">{canAdv && <button className="btn sm primary" onClick={() => setAdvPay(advPay === p.id ? undefined : p.id)}>Record payment</button>}</td></tr>
                {advPay === p.id && <tr><td colSpan={4}><AdvPay po={p.id} poNo={p.poNo} amount={p.advanceAmount} done={() => setAdvPay(undefined)} /></td></tr>}
              </Fragment>
            ))}</tbody>
          </table></Table>
        )}
      </Card>}
        {toAccept.length > 0 && <Card title="Invoices to accept">
        {(
          <Table><table>
            <thead><tr><th>Invoice</th><th>PO</th><th>Vendor</th><th>Items</th><th className="r">Grand total</th><th className="r">Advance adj.</th><th className="r">Payable</th><th></th></tr></thead>
            <tbody>{toAccept.map(r => {
              const po = poOf(s, r.poId);
              return <tr key={r.id}><td>{r.invoiceNo}<br /><span className="mut">{fmtDate(r.invoiceDate)}</span></td><td>{po && <Link to={`/pos/${po.id}`}>{po.poNo}</Link>}</td><td>{vendorOf(s, r.vendorId)?.name}</td>
                <td className="mut">{r.lines.map(l => `${lineName(s, l)} × ${l.qty}`).join(', ')}</td>
                <td className="r">{inr(r.grandTotal)}</td><td className="r">{inr(r.advanceAdjusted)}</td><td className="r">{inr(r.payable)}</td>
                <td className="r">{canAccept && <button className="btn sm primary" onClick={() => accept(r)}>Accept</button>} <FileLink id={r.invoiceFile} label="Invoice copy" /></td></tr>;
            })}</tbody>
          </table></Table>
        )}
      </Card>}
        <Card title={`Bills to pay · ${inr(sum(open))}`} actions={msme.length > 0 && <span className="mut">MSME first: {inr(sum(msme))}</span>}>
          {table([...msme, ...others, ...old])}
          {canOpen && <OpeningForm />}
        </Card>
      </>}
      {tab === 'vendors' && <Card title="Paid and pending">
        {(() => {
          const rows = s.vendors.map(v => ({ v, a: vendorAccount(s, v.id) })).filter(({ a }) => a.billed || a.paid || a.pendingDelivery)
            .sort((x, y) => y.a.toPay - x.a.toPay || y.a.pendingDelivery - x.a.pendingDelivery);
          if (!rows.length) return <Empty>No vendor activity yet.</Empty>;
          const tot = rows.reduce((t0, { a }) => ({ billed: t0.billed + a.billed, paid: t0.paid + a.paid, toPay: t0.toPay + a.toPay, adv: t0.adv + a.advanceHeld, pend: t0.pend + a.pendingDelivery }), { billed: 0, paid: 0, toPay: 0, adv: 0, pend: 0 });
          return (
            <Table><table>
              <thead><tr><th>Vendor</th><th className="r">Billed</th><th className="r">Paid</th><th className="r">To pay</th><th className="r">Advance held</th><th className="r">Goods to come</th><th>Status</th></tr></thead>
              <tbody>{rows.map(({ v, a }) => (
                <tr key={v.id} {...tap(() => sees('Vendors') && go('/vendors/' + v.id))}><td>{sees('Vendors') ? <Link to={'/vendors/' + v.id}>{v.name}</Link> : v.name}</td><td className="r">{inr(a.billed)}</td><td className="r">{inr(a.paid)}</td><td className={'r' + (a.toPay ? ' bad' : '')}>{inr(a.toPay)}</td><td className="r">{a.advanceHeld ? inr(a.advanceHeld) : ''}</td><td className="r">{a.pendingDelivery ? inr(a.pendingDelivery) : ''}</td>
                  <td>{a.toPay === 0 ? <span className="ok">{a.billed ? 'Paid up' : a.paid ? 'Advance paid' : '—'}</span> : a.paid > 0 ? <span className="bad">Part paid</span> : <span className="bad">Unpaid</span>}</td></tr>
              ))}
              <tr className="tot"><td>Total</td><td className="r">{inr(tot.billed)}</td><td className="r">{inr(tot.paid)}</td><td className="r">{inr(tot.toPay)}</td><td className="r">{inr(tot.adv)}</td><td className="r">{inr(tot.pend)}</td><td></td></tr></tbody>
            </table></Table>
          );
        })()}
      </Card>}
      {tab === 'done' && <Card title="Payments made">
        {s.payments.length === 0 ? <Empty>No payments yet.</Empty> : (
          <Table><table>
            <thead><tr><th>Date</th><th>Type</th><th>Vendor</th><th>Reference</th><th className="r">Amount</th><th>Screenshot</th></tr></thead>
            <tbody>{[...s.payments].sort((a, b) => b.date.localeCompare(a.date)).slice(0, shown).map(p => {
              const po = poOf(s, p.poId ?? '');
              const r = s.receipts.find(x => x.id === p.receiptId);
              return <tr key={p.id}><td className="nw">{fmtDate(p.date)}</td><td>{p.kind}</td><td>{vendorOf(s, r?.vendorId ?? po?.vendorId ?? '')?.name}</td>
                <td>{[po?.poNo, r?.invoiceNo].filter(Boolean).join(' · ')}</td><td className="r">{inr(p.amount)}</td><td><FileLink id={p.screenshot} /></td></tr>;
            })}</tbody>
          </table></Table>
        )}
        {s.payments.length > shown && <button className="btn" onClick={() => setShown(shown + 100)}>Show more ({s.payments.length - shown} left)</button>}
        <Older />
      </Card>}
    </>
  );
}

function AdvPay({ po, poNo, amount, done }: { po: string; poNo: string; amount: number; done: () => void }) {
  return (
    <PayForm max={amount} defaultAmount={amount} folder={poNo} requireShot onCancel={done} submitLabel="Mark paid"
      onSubmit={async (a, d, shot) => { if (await run(() => actions.payAdvance(po, a, d, false, shot))) done(); }} />
  );
}

function OpeningForm() {
  const s = useStore();
  const [vendorId, setVendorId] = useState('');
  const [ref, setRef] = useState('');
  const [amount, setAmount] = useState(0);
  const [due, setDue] = useState(addDays(today(), 0));
  return (
    <details style={{ marginTop: 12 }}>
      <summary className="mut" style={{ cursor: 'pointer' }}>Add an old pending balance (a bill from before this app)</summary>
      <div className="form2" style={{ marginTop: 10 }}>
        <Field label="Vendor"><select value={vendorId} onChange={e => setVendorId(e.target.value)}><option value="">Select…</option>{s.vendors.filter(v => v.active).map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
        <Field label="Bill / reference"><input value={ref} onChange={e => setRef(e.target.value)} /></Field>
        <Field label="Amount"><input type="number" min={0} value={amount || ''} onChange={e => setAmount(+e.target.value)} /></Field>
        <Field label="Due date"><DateInput value={due} onChange={setDue} /></Field>
      </div>
      <SaveButton className="btn" onClick={() => run(() => actions.addOpening(vendorId, ref, amount, due), 'Old balance added').then(ok => { if (ok) { setRef(''); setAmount(0); } })}>Add balance</SaveButton>
    </details>
  );
}
