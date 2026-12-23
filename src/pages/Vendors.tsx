import { useState } from 'react';
import { actions, useAuth, useStore } from '../store';
import { itemName, knownBrands, vendorAccount } from '../domain';
import { normBrand, sameBrand } from '../shared/keys';
import { Badge, Card, Empty, Field, ItemPicker, PageHead, SearchBox, Stat, Table, run, sure, toast } from '../ui';
import { Plus } from 'lucide-react';
import { inr, inr0 } from '../utils';
import { Vendor } from '../types';

type Draft = Omit<Vendor, 'id'> & { id?: string };
const blank: Draft = {
  name: '', contact: '', email: '', whatsapp: '', msme: false, msmeType: '', udyamNo: '', gstin: '', pan: '', address: '', city: '', state: '',
  paymentTermsDays: 30, bankName: '', accountNo: '', ifsc: '', active: true, items: [],
};

export default function Vendors() {
  const s = useStore();
  const { can, sees } = useAuth();
  const ho = can('master.manage');
  const showBank = can('payment.make') || can('master.manage'); // bank details are for Accounts and Admin only
  const [editing, setEditing] = useState<Draft | null>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const list = s.vendors.filter(v => (showInactive || v.active) && (!q || `${v.name} ${v.udyamNo} ${v.gstin} ${v.city}`.toLowerCase().includes(q.toLowerCase())));

  return (
    <>
      <PageHead title="Vendors">{ho && <button className="btn primary" onClick={() => setEditing({ ...blank })}><Plus size={18} />New vendor</button>}</PageHead>

      {editing && <VendorEditor v={editing} onClose={() => setEditing(null)} />}

      <div className="toolbar">
        <SearchBox value={q} onChange={setQ} placeholder="Search name, GSTIN or city" />
        <label className="check"><input type="checkbox" checked={showInactive} onChange={e => setShowInactive(e.target.checked)} /> show inactive</label>
      </div>
      {list.map(v => (
        <Card key={v.id} title={<>{v.name} {v.msme && <Badge>MSME</Badge>} {!v.active && <Badge>Off</Badge>}</>} actions={<span className="row"><button className="btn sm" aria-expanded={open === v.id} onClick={() => setOpen(open === v.id ? '' : v.id)}>{open === v.id ? 'Hide prices' : `Prices (${v.items.length})`}</button>{ho && <button className="btn sm" onClick={() => { setEditing(structuredClone(v)); window.scrollTo(0, 0); }}>Edit</button>}</span>}>
          <div className="form2">
            <p className="mut" style={{ margin: '0 0 8px' }}>{v.contact} · {v.email} · WhatsApp {v.whatsapp}<br />{[v.address, v.city, v.state].filter(Boolean).join(', ')}</p>
            <p className="mut" style={{ margin: '0 0 8px' }}>
              {v.msme ? <>Udyam <b>{v.udyamNo || 'missing'}</b> ({v.msmeType || 'type not set'})<br /></> : null}
              GSTIN {v.gstin || '—'} · PAN {v.pan || '—'} · Terms {v.paymentTermsDays} days
              {showBank && <><br />Bank {v.bankName || '—'} · A/c {v.accountNo || '—'} · IFSC {v.ifsc || '—'}</>}
            </p>
          </div>
          {sees('Accounts') && <VendorMoney id={v.id} />}
          {open !== v.id ? null : v.items.length === 0 ? <Empty>No items on this vendor's price list.</Empty> : (
            <Table><table style={{ maxWidth: 560 }}><thead><tr><th>Item</th><th>Brand</th><th className="r">Agreed price</th></tr></thead>
              <tbody>{v.items.map(i => <tr key={i.itemId + '|' + i.brand}><td>{itemName(s, i.itemId)}</td><td>{i.brand || <span className="mut">—</span>}</td><td className="r">{inr(i.price)}</td></tr>)}</tbody></table></Table>
          )}
        </Card>
      ))}
      {list.length === 0 && <Empty>No vendors found.</Empty>}
    </>
  );
}

/** Paid / pending summary for one vendor. */
function VendorMoney({ id }: { id: string }) {
  const s = useStore();
  const a = vendorAccount(s, id);
  if (!a.billed && !a.paid && !a.pendingDelivery) return null;
  return (
    <div className="grid" style={{ marginBottom: 10 }}>
      <Stat label="Billed (invoices)" value={inr0(a.billed)} />
      <Stat label="Paid" value={inr0(a.paid)} tone="green" />
      <Stat label="Pending to pay" value={inr0(a.toPay)} tone={a.toPay ? 'amber' : 'green'} sub={a.advanceHeld ? `advance ${inr(a.advanceHeld)} not yet adjusted` : undefined} />
      <Stat label="Goods pending from vendor" value={inr0(a.pendingDelivery)} tone={a.pendingDelivery ? 'amber' : ''} sub="open POs, before tax" />
    </div>
  );
}

function VendorEditor({ v, onClose }: { v: Draft; onClose: () => void }) {
  const s = useStore();
  const [d, setD] = useState(v);
  const [saving, setSaving] = useState(false);
  const [addItem, setAddItem] = useState('');
  const [addBrand, setAddBrand] = useState('');
  const [addPrice, setAddPrice] = useState(0);
  const f = (key: keyof Draft, label: string, props: Record<string, unknown> = {}) => (
    <Field label={label}><input value={String(d[key] ?? '')} onChange={e => setD({ ...d, [key]: e.target.value })} {...props} /></Field>
  );
  const setPrice = (itemId: string, brand: string, price: number) => setD({ ...d, items: d.items.map(i => (i.itemId === itemId && sameBrand(i.brand, brand) ? { ...i, price } : i)) });
  const dup = !!addItem && d.items.some(x => x.itemId === addItem && sameBrand(x.brand, addBrand));
  const save = async () => {
    if (!d.name.trim()) return toast('Enter the vendor name', true);
    if (d.msme && !d.udyamNo.trim() && !(await sure('Save without a Udyam number?', 'This vendor is marked as MSME but has no Udyam registration number.', 'Save anyway'))) return;
    setSaving(true);
    if (await run(() => actions.saveVendor(d))) onClose();
    setSaving(false);
  };
  return (
    <Card title={d.id ? 'Edit vendor' : 'New vendor'}>
      <div className="form2">
        {f('name', 'Vendor name')}{f('contact', 'Contact person')}{f('email', 'Email', { type: 'email' })}{f('whatsapp', 'WhatsApp (with country code)')}
        {f('address', 'Address')}{f('city', 'City')}{f('state', 'State')}
        {f('gstin', 'GSTIN')}{f('pan', 'PAN')}
        <Field label="Payment terms (days)"><input type="number" min={0} value={d.paymentTermsDays} onChange={e => setD({ ...d, paymentTermsDays: +e.target.value })} /></Field>
        <Field label="MSME vendor?"><select value={d.msme ? 'Yes' : 'No'} onChange={e => setD({ ...d, msme: e.target.value === 'Yes' })}><option>No</option><option>Yes</option></select></Field>
        {d.msme && <>
          <Field label="MSME type"><select value={d.msmeType} onChange={e => setD({ ...d, msmeType: e.target.value })}><option value="">Select…</option><option>Micro</option><option>Small</option><option>Medium</option></select></Field>
          {f('udyamNo', 'Udyam registration no.', { placeholder: 'UDYAM-XX-00-0000000' })}
        </>}
        {f('bankName', 'Bank name')}{f('accountNo', 'Bank account no.')}{f('ifsc', 'IFSC')}
        <Field label="Active" hint="Set to No to stop using this vendor. Old POs are kept."><select value={d.active ? 'Yes' : 'No'} onChange={e => setD({ ...d, active: e.target.value === 'Yes' })}><option>Yes</option><option>No</option></select></Field>
      </div>
      <h3 style={{ margin: '8px 0' }}>This vendor's price list</h3>
      <Table><table style={{ maxWidth: 760, marginBottom: 8 }}>
        <thead><tr><th>Item</th><th>Brand</th><th className="r">Agreed price</th><th></th></tr></thead>
        <tbody>
          {d.items.map(i => (
            <tr key={i.itemId + '|' + i.brand}><td>{itemName(s, i.itemId)}</td><td>{i.brand || <span className="mut">—</span>}</td>
              <td className="r"><input type="number" min={0} style={{ width: 120 }} value={i.price} onChange={e => setPrice(i.itemId, i.brand, +e.target.value)} /></td>
              <td className="r"><button className="btn sm danger" onClick={() => setD({ ...d, items: d.items.filter(x => !(x.itemId === i.itemId && sameBrand(x.brand, i.brand))) })}>Remove</button></td></tr>
          ))}
          <tr>
            <td><ItemPicker key={d.items.length} clear={false} onPick={setAddItem} placeholder="Add an item…" /></td>
            <td><input list="vendor-brands" placeholder="Brand (optional)" style={{ width: 140 }} value={addBrand} onChange={e => setAddBrand(e.target.value)} />
              <datalist id="vendor-brands">{knownBrands(s, addItem || undefined).map(b => <option key={b} value={b} />)}</datalist></td>
            <td className="r"><input type="number" min={0} style={{ width: 120 }} value={addPrice || ''} placeholder="Price" onChange={e => setAddPrice(+e.target.value)} /></td>
            <td className="r"><button className="btn sm" disabled={!addItem || !(addPrice >= 0) || dup} title={dup ? 'Already on the list with this brand' : ''}
              onClick={() => { setD({ ...d, items: [...d.items, { itemId: addItem, brand: normBrand(addBrand), price: addPrice }] }); setAddItem(''); setAddBrand(''); setAddPrice(0); }}>Add</button></td>
          </tr>
        </tbody>
      </table></Table>
      <p className="mut" style={{ marginTop: 0 }}>A vendor can sell the same item in several brands: add one row per brand, each with its own price.</p>
      <div className="row">
        <button className="btn primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save vendor'}</button>
        <button className="btn" onClick={onClose}>Cancel</button>
      </div>
    </Card>
  );
}
