import { useState } from 'react';
import { actions, useAuth, useStore } from '../store';
import { approvalRoute, expectedIn, itemOf, offersFor, orderNow, poValue, vendorOf } from '../domain';
import { Card, DateInput, Field, More, PageHead, SearchBox, go, run, Table } from '../ui';
import { inr, uid } from '../utils';
import { PoLine } from '../types';
import { QtyHelp } from '../QtyHelp';
import { otherUnit, parsePack } from '../shared/pack';
import { sameBrand, stockKey } from '../shared/keys';

export default function PoForm({ id, vendor: startVendor }: { id?: string; vendor?: string }) {
  const s = useStore();
  const { can } = useAuth();
  const existing = id ? s.pos.find(p => p.id === id) : undefined;
  const [vendorId, setVendorId] = useState(existing?.vendorId ?? (s.vendors.some(v => v.id === startVendor && v.active) ? startVendor! : ''));
  const [qty, setQty] = useState<Record<string, number>>(
    // coming from Stock → To order: the low items this vendor sells cheapest are filled in already
    () => (existing || !startVendor ? Object.fromEntries((existing?.lines ?? []).map(l => [stockKey(l.itemId, l.brand), l.qty])) : Object.fromEntries(s.items.filter(i => i.active).flatMap(i => {
      const best = offersFor(s, i.id).filter(o => o.vendor.active)[0], n = best?.vendor.id === startVendor ? orderNow(s, i) : 0;
      return n > 0 ? [[stockKey(i.id, best.brand), n]] : [];
    }))),
  );
  const [q, setQ] = useState('');
  const [terms, setTerms] = useState(existing?.terms ?? '');
  const [adv, setAdv] = useState(existing?.advanceRequired ?? false);
  const [advAmt, setAdvAmt] = useState(existing?.advanceAmount ?? 0);
  const [expected, setExpected] = useState(existing?.expectedDate ?? ''); // '' = worked out from the items' lead times
  const [newId] = useState(uid), [busy, setBusy] = useState(false);

  if (!can('po.save')) return <div className="note">Your role is not allowed to create or edit POs.</div>;
  if (existing && existing.status !== 'Draft' && existing.status !== 'Rejected') return <div className="warn">This PO can no longer be edited.</div>;

  const vendor = vendorOf(s, vendorId);
  const lines: PoLine[] = (vendor?.items ?? []).filter(i => qty[stockKey(i.itemId, i.brand)] > 0).map(i => ({ itemId: i.itemId, brand: i.brand, qty: qty[stockKey(i.itemId, i.brand)], price: i.price }));
  const total = poValue({ lines } as never);
  const due = expected || expectedIn(s, lines.map(l => l.itemId));
  const input = () => ({ id, vendorId, lines, terms, advanceRequired: adv, advanceAmount: advAmt, expectedDate: due });
  const save = async (submit: boolean) => {
    setBusy(true);
    const ok = await run(() => actions.savePO(input(), submit, newId));
    setBusy(false);
    if (ok) go(`/pos/${id ?? newId}`);
  };

  return (
    <>
      <PageHead title={existing ? `Edit ${existing.poNo}` : 'New purchase order'} />
      {existing?.status === 'Rejected' && <div className="warn">Not approved. You can edit the quantity and resubmit. If the price needs to change, take it up with the Admin.</div>}
      <Card title="Vendor & delivery">
        <div className="form2">
          <Field label="Vendor">
            <select value={vendorId} disabled={!!existing} onChange={e => { setVendorId(e.target.value); setQty({}); }}>
              <option value="">Select vendor…</option>
              {s.vendors.filter(v => v.active || v.id === vendorId).map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </Field>
          <Field label="Expected delivery date"><DateInput value={due} onChange={setExpected} /></Field>
        </div>
        {vendor && <p className="mut">Payment in {vendor.paymentTermsDays} days{vendor.msme ? ' · MSME' : ''}</p>}
      </Card>
      <Card title="Items" actions={vendor && vendor.items.length > 8 ? <SearchBox value={q} onChange={setQ} placeholder="Search items" /> : undefined}>
        {!vendor ? <p className="empty">Select a vendor to see its items and prices.</p> : (
          <Table><table>
            <thead><tr><th>Item</th><th className="r">Price</th><th className="r">Quantity</th><th className="r">Amount</th></tr></thead>
            <tbody>{vendor.items.filter(vi => itemOf(s, vi.itemId)?.active !== false && (!q || `${itemOf(s, vi.itemId)?.name ?? ''} ${vi.theirName ?? ''}`.toLowerCase().includes(q.toLowerCase()) || qty[stockKey(vi.itemId, vi.brand)] > 0)).map(vi => {
              const cheaper = offersFor(s, vi.itemId).find(o => o.vendor.id !== vendor.id && sameBrand(o.brand, vi.brand) && o.price < vi.price);
              const k = stockKey(vi.itemId, vi.brand);
              return (
              <tr key={k}>
                <td>{itemOf(s, vi.itemId)?.name} <span className="mut">/{itemOf(s, vi.itemId)?.unit}</span>{vi.brand && <span className="brandtag">{vi.brand}</span>}{vi.theirName && <div className="mut small">Vendor calls it “{vi.theirName}”</div>}</td>
                <td className="r">{inr(vi.price)}{cheaper && <div className="bad small">{inr(cheaper.price)} at {cheaper.vendor.name}</div>}</td>
                <td className="r"><input className="n" type="number" min={0} step="any" inputMode="decimal" aria-label={`Quantity ${itemOf(s, vi.itemId)?.name}`} value={qty[k] ?? ''} onChange={e => setQty({ ...qty, [k]: +e.target.value })} /> <QtyHelp item={itemOf(s, vi.itemId)} onQty={q => setQty({ ...qty, [k]: q })} />{qty[k] > 0 && <div className="mut small">{otherUnit(parsePack(itemOf(s, vi.itemId)?.pack, itemOf(s, vi.itemId)?.unit ?? ''), qty[k])}</div>}</td>
                <td className="r">{inr((qty[k] || 0) * vi.price)}</td>
              </tr>
            );})}
            <tr className="tot"><td colSpan={3} className="r">PO value (before tax)</td><td className="r">{inr(total)}</td></tr></tbody>
          </table></Table>
        )}
        {total > 0 && <p className="mut">Goes to: {approvalRoute({ lines }).join(' → ') || 'no approval needed'}</p>}
      </Card>
      <More title="Advance and terms (optional)" open={!!existing && (existing.advanceRequired || !!existing.terms)}>
      <Card>
        <Field label="Terms and conditions"><textarea value={terms} onChange={e => setTerms(e.target.value)} /></Field>
        <div className="form2">
          <Field label="Advance payment required?">
            <select value={adv ? 'Yes' : 'No'} onChange={e => setAdv(e.target.value === 'Yes')}><option>No</option><option>Yes</option></select>
          </Field>
          {adv && <Field label="Advance amount (Rs)"><input type="number" min={0} value={advAmt} onChange={e => setAdvAmt(+e.target.value)} /></Field>}
        </div>
      </Card>
      </More>
      <div className="savebar">
        <span>{lines.length} item{lines.length === 1 ? '' : 's'} · <b>{inr(total)}</b></span>
        <button className="btn primary end" disabled={busy || !lines.length} onClick={() => save(true)}>{busy ? 'Saving…' : 'Submit for approval'}</button>
        <button className="btn" disabled={busy || !lines.length} onClick={() => save(false)}>Save as draft</button>
        <button className="btn" onClick={() => go(existing ? `/pos/${existing.id}` : '/pos')}>Cancel</button>
      </div>
    </>
  );
}
