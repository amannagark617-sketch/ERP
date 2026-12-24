import { Fragment, useEffect, useState } from 'react';
import { actions, fetchHistory, uploadFile, useAuth, useStore } from '../store';
import { downloadPdf, makePoPdf } from '../pdf/makePo';
import {
  advancePaid, displayStatus, invoicesOf, isDelayed, itemName, lineName, outstanding, paidTotal, pendingQty, pendingValue, poValue,
  receiptBalance, receiptPaid, receivedQty, receivedValue, theirName, vendorOf,
} from '../domain';
import { Badge, Card, Empty, FileLink, Link, More, Older, PayForm, SaveButton, Stat, ask, go, run, Table, toast } from '../ui';
import { CorrectReceipt } from './ReceiptForm';
import { fmtDate, inr, num } from '../utils';
import { HistoryEntry } from '../types';

export default function PoDetail({ id }: { id: string }) {
  const s = useStore();
  const { can, role, sees } = useAuth();
  const money = sees('Accounts'); // payment details are for Accounts and Admin only
  const [remark, setRemark] = useState('');
  const [paying, setPaying] = useState(false);
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const po = s.pos.find(p => p.id === id);
  const version = po?._v;
  // The history lives in the Log tab; fetch it for this PO and again whenever the PO changes.
  useEffect(() => { fetchHistory(id).then(setHistory).catch(() => setHistory([])); }, [id, version]);
  const [fix, setFix] = useState('');
  if (!po) return <Card><p>This PO is not in the list.</p><Older /><Link to="/pos">Back to list</Link></Card>;
  const vendor = vendorOf(s, po.vendorId) ?? ({ name: '(vendor row missing in the Vendors tab)', contact: '', email: '', whatsapp: '', msme: false, msmeType: '', udyamNo: '', gstin: '', city: '' } as NonNullable<ReturnType<typeof vendorOf>>);
  const sent = po.status === 'Sent to Vendor';
  const canApprove = can('po.approve') && po.status === 'Pending ' + role;
  const poText = `Purchase Order ${po.poNo} – Little Nap Recliners\n` +
    po.lines.map(l => `${lineName(s, l)}: ${l.qty} x ${l.price}`).join('\n') + `\nTotal: ${poValue(po)}\nExpected delivery: ${po.expectedDate}\nTerms: ${po.terms}`;
  const queries = po.lines.filter(l => l.queryNote);
  const phone = vendor.whatsapp.replace(/\D/g, '').replace(/^0+/, ''), wa = (text: string) => `https://wa.me/${phone.length === 10 ? '91' + phone : phone}?text=${encodeURIComponent(text)}`;
  /** Phone: hand the PDF itself to WhatsApp or the mail app. Computer: download it. */
  const share = () => run(async () => {
    const f = await makePoPdf(s, po), file = new File([f.data as BlobPart], f.filename, { type: 'application/pdf' });
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], text: poText }).catch(e => { if ((e as Error).name !== 'AbortError') throw e; });
    else { downloadPdf(f.data, f.filename); toast('PDF downloaded. Attach it to your message.'); }
  });
  const closeRest = async () => {
    const r = await ask({ title: `Close ${po.poNo}?`, text: 'Use this when the rest will not come. The items can then be ordered again.', yes: 'Close PO', danger: true, fields: [{ key: 'why', label: 'Reason', required: true }] });
    if (r) await run(() => actions.closePO(po.id, r.why.trim()), `${po.poNo} closed`);
  };
  /** Save the exact PDF that goes out (best effort), then record the PO as sent. */
  const markSent = async (via: 'Email' | 'WhatsApp') => {
    setPdfBusy(true);
    let fileId: string | undefined;
    try {
      const f = await makePoPdf(s, po);
      fileId = await uploadFile(new File([f.data as BlobPart], f.filename, { type: 'application/pdf' }), po.poNo);
    } catch (e) { console.warn('Could not archive the PO PDF', e); }
    await run(() => actions.sendToVendor(po.id, via, fileId));
    setPdfBusy(false);
  };
  const pendingTotal = po.lines.reduce((a, l) => a + pendingQty(s, po, l), 0);

  return (
    <>
      <div className="page-h">
        <h2>{po.poNo || 'New PO'} <Badge>{displayStatus(s, po)}</Badge> {isDelayed(s, po) && <Badge>Delay</Badge>} {po.advanceRequired && po.advanceStatus !== 'Not Required' && <Badge>{po.advanceStatus}</Badge>}</h2>
        <div className="row">
          <button className="btn primary" disabled={pdfBusy} onClick={async () => {
            setPdfBusy(true);
            await run(async () => { const f = await makePoPdf(s, po); downloadPdf(f.data, f.filename); });
            setPdfBusy(false);
          }}>{pdfBusy ? 'Preparing PDF…' : po.status === 'Approved' || po.status === 'Closed' || sent ? 'Download PDF' : 'Download draft PDF'}</button>
          {can('po.send') && isDelayed(s, po) && phone && <a className="btn" target="_blank" rel="noreferrer" href={wa(`${po.poNo}: delivery was expected on ${fmtDate(po.expectedDate)}. Still pending:\n${po.lines.filter(l => pendingQty(s, po, l) > 0).map(l => `${lineName(s, l)}: ${pendingQty(s, po, l)}`).join('\n')}\nPlease confirm the delivery date.\nLittle Nap Recliners`)}>Remind vendor</a>}
          {can('po.close') && (sent || po.status === 'Approved') && pendingTotal > 0 && <button className="btn" onClick={closeRest}>Close PO</button>}
          <Link to="/pos">← All POs</Link>
        </div>
      </div>

      {/* ---- Role actions ---- */}
      {can('po.save') && (po.status === 'Draft' || po.status === 'Rejected') && (
        <Card title="Next step">
          <div className="row">
            <Link to={`/pos/${po.id}/edit`} className="btn">Edit quantity / terms</Link>
            <SaveButton onClick={() => run(() => actions.submitPO(po.id))}>{po.status === 'Rejected' ? 'Resubmit for approval' : 'Submit for approval'}</SaveButton>
          </div>
        </Card>
      )}
      {canApprove && (
        <Card title={`Approval – ${role}`}>
          <textarea placeholder="Remark (optional)" value={remark} onChange={e => setRemark(e.target.value)} style={{ width: '100%' }} />
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn primary" onClick={() => run(() => actions.approve(po.id, remark))}>Approve</button>
            <button className="btn danger" onClick={() => run(() => actions.reject(po.id, remark))}>Not approved</button>
          </div>
        </Card>
      )}
      {can('advance.pay') && po.advanceStatus === 'Requested' && (
        <Card title="Advance payment request">
          <p>Advance of <b>{inr(po.advanceAmount)}</b> requested for {vendor.name}.</p>
          {!paying ? <button className="btn primary" onClick={() => setPaying(true)}>Record advance payment</button> : (
            <AdvanceForm onCancel={() => setPaying(false)} amount={po.advanceAmount} folder={po.poNo}
              onSubmit={async (a, d, shot) => { if (await run(() => actions.payAdvance(po.id, a, d, false, shot))) setPaying(false); }} />
          )}
        </Card>
      )}
      {can('po.send') && po.status === 'Approved' && (
        <Card title="Send PO to vendor">
          {po.advanceStatus === 'Requested' ? <div className="note">Waiting for Accounts to pay the advance before the PO can go to the vendor.</div> : (
            <>
              <p className="mut">1. Send the PDF</p>
              <div className="row">
                <button className="btn" onClick={share}>Share PDF</button>
                <a className="btn" target="_blank" rel="noreferrer" href={wa(poText)}>Open WhatsApp</a>
                <a className="btn" target="_blank" rel="noreferrer" href={`mailto:${vendor.email}?subject=${encodeURIComponent('Purchase Order ' + po.poNo)}&body=${encodeURIComponent(poText + '\n\n(PO PDF attached)')}`}>Open email</a>
              </div>
              <p className="mut">2. Then tell the app how you sent it</p>
              <div className="row">
                <button className="btn primary" disabled={pdfBusy} onClick={() => markSent('WhatsApp')}>Sent on WhatsApp</button>
                <button className="btn primary" disabled={pdfBusy} onClick={() => markSent('Email')}>Sent by email</button>
              </div>
            </>
          )}
        </Card>
      )}
      {can('receipt.create') && (sent || po.status === 'Approved') && pendingTotal > 0 && (
        <Card title="Receive goods"><button className="btn primary" onClick={() => go(`/receipts/${po.id}/new`)}>Receive goods</button></Card>
      )}

      <Card title={<>{vendor.name} {vendor.msme && <Badge>MSME</Badge>}</>} actions={<span className="mut">Expected {fmtDate(po.expectedDate)}</span>}>
        <Table><table>
          <thead><tr><th>Item</th><th className="r">Price</th><th className="r">Ordered</th><th className="r">Received</th><th className="r">To come</th><th className="r">Amount</th></tr></thead>
          <tbody>{po.lines.map(l => (
            <tr key={l.itemId + '|' + l.brand}><td>{itemName(s, l.itemId)}{l.brand && <span className="brandtag">{l.brand}</span>}{theirName(s, po.vendorId, l) && <div className="mut small">Vendor calls it “{theirName(s, po.vendorId, l)}”</div>}</td><td className="r">{inr(l.price)}</td><td className="r">{num(l.qty)}</td>
              <td className="r">{num(receivedQty(s, po.id, l.itemId, l.brand))}</td><td className={'r' + (sent && pendingQty(s, po, l) > 0 ? ' bad' : '')}>{num(pendingQty(s, po, l))}</td><td className="r">{inr(l.qty * l.price)}</td></tr>
          ))}<tr className="tot"><td colSpan={5} className="r">Total before tax</td><td className="r">{inr(poValue(po))}</td></tr></tbody>
        </table></Table>
      </Card>

      {money && (sent || paidTotal(s, po.id) > 0) && <Card title="Payment">
        <div className="grid">
          <Stat label="Goods received" value={inr(receivedValue(s, po.id))} sub={sent && pendingTotal > 0 ? `${inr(pendingValue(s, po))} still to come` : undefined} />
          <Stat label="Paid" value={inr(paidTotal(s, po.id))} sub={`of which advance ${inr(advancePaid(s, po.id))}`} />
          <Stat label="To pay" value={inr(outstanding(s, po.id))} tone={outstanding(s, po.id) ? 'amber' : 'green'} />
        </div>
      </Card>}

      {invoicesOf(s, po.id).length > 0 && <Card title="Goods received">
        {(
          <Table><table>
            <thead><tr><th>GRN</th><th>Invoice</th><th>Received</th><th className="r">Invoice total</th>{money && <><th className="r">Advance adj.</th><th className="r">Payable</th><th className="r">Paid</th><th className="r">Balance</th></>}<th>Accounts</th><th>Invoice copy</th>{can('receipt.correct') && <th></th>}</tr></thead>
            <tbody>{invoicesOf(s, po.id).map(r => (
              <Fragment key={r.id}><tr><td>{r.grnNo || '…'}</td><td>{r.invoiceNo}<br /><span className="mut">{fmtDate(r.invoiceDate)}</span>{r.note && <div className="mut small">{r.note}</div>}</td><td className="nw">{fmtDate(r.receivedDate)}</td>
                <td className="r">{inr(r.grandTotal)}</td>{money && <><td className="r">{inr(r.advanceAdjusted)}</td><td className="r">{inr(r.payable)}</td>
                <td className="r">{inr(receiptPaid(s, r))}</td><td className="r">{inr(receiptBalance(s, r))}</td></>}<td>{r.type === 'Cancelled' ? <span className="mut">Cancelled</span> : r.accepted ? <span className="ok">Accepted</span> : <span className="mut">Awaiting</span>}</td><td><FileLink id={r.invoiceFile} /></td>{can('receipt.correct') && <td className="r">{r.type === 'Invoice' && (!r.accepted || can('master.manage')) && <button className="btn sm" onClick={() => setFix(fix === r.id ? '' : r.id)}>Correct</button>}</td>}</tr>
              {fix === r.id && <tr className="detail"><td colSpan={11} className="wide"><CorrectReceipt r={r} onClose={() => setFix('')} /></td></tr>}</Fragment>
            ))}</tbody>
          </table></Table>
        )}
      </Card>}

      {queries.length > 0 && (
        <Card title="Price queries to the Admin">
          <table><tbody>{queries.map(l => <tr key={l.itemId + '|' + l.brand}><td>{lineName(s, l)}</td><td>{l.queryNote}</td><td className="mut">{l.queryBy}</td><td><Badge>{l.queryStatus === 'Resolved' ? 'Resolved' : 'Open'}</Badge></td></tr>)}</tbody></table>
        </Card>
      )}

      <More title="Vendor, terms and history">
      <Card title="Details">
        <div className="form2">
          <p><b>Vendor:</b> {vendor.name}<br /><span className="mut">{vendor.contact} · {vendor.email} · {vendor.whatsapp}</span>
            {vendor.msme && <><br /><span className="mut">Udyam: {vendor.udyamNo || '—'} ({vendor.msmeType || 'type not set'})</span></>}<br /><span className="mut">GSTIN {vendor.gstin || '—'} · {vendor.city}</span></p>
          <p><b>PO date:</b> {fmtDate(po.date)}<br /><b>Expected delivery:</b> {fmtDate(po.expectedDate)}</p>
          <p><b>Created by:</b> {po.createdBy} ({po.department})<br /><b>Advance:</b> {po.advanceRequired ? inr(po.advanceAmount) : 'Not required'}<br />{po.sentVia && <><b>Sent via:</b> {po.sentVia} to {po.sentTo}</>}{po.poFile && <><br /><b>PO copy sent:</b> <FileLink id={po.poFile} label="Open PDF" /></>}</p>
        </div>
        <p><b>Terms &amp; conditions:</b> {po.terms || <span className="mut">None</span>}</p>
      </Card>

      <Card title="History">
        {history === null ? <Empty>Loading…</Empty> : history.length === 0 ? <Empty>No history yet.</Empty> : (
          <ul className="timeline">{history.map(h => <li key={h.id}><b>{fmtDate(h.time.slice(0, 10))}</b> · {h.by} – {h.text}</li>)}</ul>
        )}
      </Card>
      </More>
    </>
  );
}

function AdvanceForm({ amount, folder, onSubmit, onCancel }: { amount: number; folder: string; onSubmit: (a: number, d: string, shot?: string) => unknown; onCancel: () => void }) {
  return <PayForm max={amount} defaultAmount={amount} folder={folder} requireShot onCancel={onCancel} submitLabel="Mark paid" onSubmit={onSubmit} />;
}
