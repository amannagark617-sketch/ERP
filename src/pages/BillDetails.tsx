import { useAuth, useStore } from '../store';
import { lineName, receiptBalance, receiptPaid, vendorOf } from '../domain';
import { FileLink, Table } from '../ui';
import { fmtDate, inr, num } from '../utils';
import { Receipt } from '../types';

/** Everything about one bill: goods, tax, advance, payments, papers. */
export function BillDetails({ r }: { r: Receipt }) {
  const s = useStore();
  const { can, sees } = useAuth();
  const v = vendorOf(s, r.vendorId), money = sees('Accounts'), lines = r.lines.filter(l => l.qty);
  const pays = s.payments.filter(p => p.receiptId === r.id);
  const kv = (label: string, value: string | false | undefined) => value ? <div><small>{label}</small><b>{value}</b></div> : null;
  return (
    <>
      <div className="kv">
        {kv('Vendor', v?.name)}{kv('GRN', r.grnNo)}{kv('Bill date', fmtDate(r.invoiceDate))}{kv('Received', r.type !== 'Opening' && fmtDate(r.receivedDate))}{kv('Received by', r.type !== 'Opening' && r.createdBy)}
        {kv('Before tax', r.subtotal > 0 && inr(r.subtotal))}{kv('Tax', r.taxTotal > 0 && inr(r.taxTotal))}{kv('Other charges', !!r.other && inr(r.other))}{kv('Bill total', inr(r.grandTotal))}
        {money && <>{kv('Advance used', r.advanceAdjusted > 0 && inr(r.advanceAdjusted))}{kv('Paid', inr(receiptPaid(s, r)))}{kv('To pay', r.type !== 'Cancelled' && inr(receiptBalance(s, r)))}{kv('Due', fmtDate(r.dueDate))}{kv('MSME', !!v?.msme && `${v.msmeType} ${v.udyamNo || '(Udyam no. missing)'}`)}</>}
        {can('payment.make') && kv('Bank', !!v?.accountNo && `${v.bankName} · ${v.accountNo} · ${v.ifsc}`)}
        {kv('Note', r.note)}
        {r.invoiceFile && <div><small>Bill copy</small><FileLink id={r.invoiceFile} label="Open" /></div>}
      </div>
      {lines.length > 0 && <Table><table>
        <thead><tr><th>Item</th><th className="r">Quantity</th><th className="r">Price</th><th className="r">Amount</th></tr></thead>
        <tbody>{lines.map((l, k) => <tr key={k}><td>{lineName(s, l)}</td><td className="r">{num(l.qty)}</td><td className="r">{inr(l.price)}</td><td className="r">{inr(l.qty * l.price)}</td></tr>)}</tbody>
      </table></Table>}
      {money && pays.length > 0 && <ul className="timeline">{pays.map(p => <li key={p.id}><b>{fmtDate(p.date)}</b> · paid {inr(p.amount)} {p.screenshot && <FileLink id={p.screenshot} />}</li>)}</ul>}
    </>
  );
}
