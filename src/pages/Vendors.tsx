import { Fragment, useState } from 'react';
import { actions, useAuth, useStore } from '../store';
import { displayStatus, itemName, knownBrands, poValue, vendorAccount } from '../domain';
import { normBrand, sameBrand } from '../shared/keys';
import { Badge, Card, Empty, Field, ItemPicker, Link, PageHead, SearchBox, Table, go, run, sure, tap, toast } from '../ui';
import { Plus } from 'lucide-react';
import { fmtDate, inr } from '../utils';
import { Vendor } from '../types';

type Draft = Omit<Vendor, 'id'> & { id?: string };
const blank: Draft = {
  name: '', contact: '', email: '', whatsapp: '', msme: false, msmeType: '', udyamNo: '', gstin: '', pan: '', address: '', city: '', state: '',
  paymentTermsDays: 30, bankName: '', accountNo: '', ifsc: '', active: true, items: [],
};

export default function Vendors({ id }: { id?: string }) {
  const s = useStore();
  const { can, sees } = useAuth();
  const money = sees('Accounts');
  const ho = can('master.manage');
  const showBank = can('payment.make') || can('master.manage'); // bank details are for Accounts and Admin only
  const [editing, setEditing] = useState<Draft | null>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(id ?? '');
  const [showInactive, setShowInactive] = useState(false);
  const list = s.vendors.filter(v => (showInactive || v.active || v.id === id) && (!q || `${v.name} ${v.udyamNo} ${v.gstin} ${v.city}`.toLowerCase().includes(q.toLowerCase())));

  return (
    <>
      <PageHead title="Vendors">{ho && <button className="btn primary" onClick={() => setEditing({ ...blank })}><Plus size={18} />New vendor</button>}</PageHead>

      {editing && <VendorEditor v={editing} onClose={() => setEditing(null)} />}

      <div className="toolbar">
        <SearchBox value={q} onChange={setQ} placeholder="Search name, GSTIN or city" />
        <label className="check"><input type="checkbox" checked={showInactive} onChange={e => setShowInactive(e.target.checked)} /> show inactive</label>
      </div>
      {list.length > 0 && <Card><Table><table>
        <thead><tr><th>Vendor</th><th>City</th><th className="r">Items sold</th>{money && <th className="r">To pay</th>}</tr></thead>
        <tbody>{list.map(v => {
          const due = money ? vendorAccount(s, v.id).toPay : 0, flip = () => setOpen(open === v.id ? '' : v.id);
          return (
            <Fragment key={v.id}>
              <tr {...tap(flip)}><td><button className="linkish" aria-expanded={open === v.id} onClick={flip}>{v.name}</button> {v.msme && <Badge>MSME</Badge>} {!v.active && <Badge>Off</Badge>}</td>
                <td>{v.city}</td><td className="r">{v.items.length}</td>{money && <td className={'r' + (due ? ' bad' : '')}>{due ? inr(due) : '—'}</td>}</tr>
              {open === v.id && <tr className="detail"><td colSpan={money ? 4 : 3} className="wide">
                <VendorDetails v={v} bank={showBank} onEdit={ho ? () => { setEditing(structuredClone(v)); window.scrollTo(0, 0); } : undefined} />
              </td></tr>}
            </Fragment>
          );
        })}</tbody>
      </table></Table></Card>}
      {list.length === 0 && <Empty>No vendors found.</Empty>}
    </>
  );
}

/** Everything about one vendor: contact, papers, money, price list, orders. */
function VendorDetails({ v, bank, onEdit }: { v: Vendor; bank: boolean; onEdit?: () => void }) {
  const s = useStore();
  const { sees } = useAuth();
  const a = vendorAccount(s, v.id);
  const pos = s.pos.filter(p => p.vendorId === v.id).sort((x, y) => y.date.localeCompare(x.date));
  const [n, setN] = useState(8);
  const kv = (label: string, value: string) => <div><small>{label}</small><b>{value || '—'}</b></div>;
  return (
    <>
      <div className="kv">
        {kv('Contact', v.contact)}{kv('WhatsApp', v.whatsapp)}{kv('Email', v.email)}{kv('Address', [v.address, v.city, v.state].filter(Boolean).join(', '))}
        {kv('GSTIN', v.gstin)}{kv('PAN', v.pan)}{v.msme && kv('MSME', `${v.msmeType} ${v.udyamNo || '(Udyam no. missing)'}`)}{kv('Payment terms', `${v.paymentTermsDays} days`)}
        {bank && kv('Bank', [v.bankName, v.accountNo, v.ifsc].filter(Boolean).join(' · '))}
        {sees('Accounts') && <>{kv('Billed', inr(a.billed))}{kv('Paid', inr(a.paid))}{kv('To pay', inr(a.toPay))}{a.advanceHeld > 0 && kv('Advance not used yet', inr(a.advanceHeld))}{a.pendingDelivery > 0 && kv('Goods to come', inr(a.pendingDelivery))}</>}
        {onEdit && <button className="btn sm" onClick={onEdit}>Edit vendor</button>}
      </div>
      <div className="grid2">
        <div><h3>Price list</h3>
          {v.items.length === 0 ? <Empty>No items yet.</Empty> : <Table><table><thead><tr><th>Item</th><th className="r">Price</th></tr></thead>
            <tbody>{v.items.map(i => <tr key={i.itemId + '|' + i.brand}><td>{itemName(s, i.itemId)}{i.brand && <span className="brandtag">{i.brand}</span>}{i.theirName && <div className="mut small">calls it “{i.theirName}”</div>}</td><td className="r">{inr(i.price)}</td></tr>)}</tbody></table></Table>}
        </div>
        {sees('Purchase Orders') && <div><h3>Orders</h3>
          {pos.length === 0 ? <Empty>No orders yet.</Empty> : <Table><table><thead><tr><th>PO</th><th className="r">Value</th><th>Status</th></tr></thead>
            <tbody>{pos.slice(0, n).map(p => <tr key={p.id} {...tap(() => go('/pos/' + p.id))}><td className="nw"><Link to={'/pos/' + p.id}>{p.poNo || 'New'}</Link><div className="mut small">{fmtDate(p.date)}</div></td><td className="r">{inr(poValue(p))}</td><td><Badge>{displayStatus(s, p)}</Badge></td></tr>)}</tbody></table></Table>}
          {pos.length > n && <button className="btn sm" onClick={() => setN(n + 50)}>Older</button>}
        </div>}
      </div>
    </>
  );
}

function VendorEditor({ v, onClose }: { v: Draft; onClose: () => void }) {
  const s = useStore();
  const [d, setD] = useState(v);
  const [saving, setSaving] = useState(false);
  const [addItem, setAddItem] = useState('');
  const [addBrand, setAddBrand] = useState('');
  const [addPrice, setAddPrice] = useState(0), [addTheirs, setAddTheirs] = useState('');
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
        <thead><tr><th>Our item</th><th>Vendor’s name for it</th><th>Brand</th><th className="r">Agreed price</th><th></th></tr></thead>
        <tbody>
          {d.items.map(i => (
            <tr key={i.itemId + '|' + i.brand}><td>{itemName(s, i.itemId)}</td><td><input placeholder="If different" aria-label={`Vendor’s name for ${itemName(s, i.itemId)}`} value={i.theirName ?? ''} onChange={e => setD({ ...d, items: d.items.map(x => (x === i ? { ...x, theirName: e.target.value } : x)) })} /></td><td>{i.brand || <span className="mut">—</span>}</td>
              <td className="r"><input type="number" min={0} style={{ width: 120 }} value={i.price} onChange={e => setPrice(i.itemId, i.brand, +e.target.value)} /></td>
              <td className="r"><button className="btn sm danger" onClick={() => setD({ ...d, items: d.items.filter(x => !(x.itemId === i.itemId && sameBrand(x.brand, i.brand))) })}>Remove</button></td></tr>
          ))}
          <tr>
            <td><ItemPicker key={d.items.length} clear={false} onPick={setAddItem} placeholder="Add an item…" /></td>
            <td><input placeholder="If different" aria-label="Vendor’s name for it" value={addTheirs} onChange={e => setAddTheirs(e.target.value)} /></td>
            <td><input list="vendor-brands" placeholder="Brand (optional)" style={{ width: 140 }} value={addBrand} onChange={e => setAddBrand(e.target.value)} />
              <datalist id="vendor-brands">{knownBrands(s, addItem || undefined).map(b => <option key={b} value={b} />)}</datalist></td>
            <td className="r"><input type="number" min={0} style={{ width: 120 }} value={addPrice || ''} placeholder="Price" onChange={e => setAddPrice(+e.target.value)} /></td>
            <td className="r"><button className="btn sm" disabled={!addItem || !(addPrice >= 0) || dup} title={dup ? 'Already on the list with this brand' : ''}
              onClick={() => { setD({ ...d, items: [...d.items, { itemId: addItem, brand: normBrand(addBrand), price: addPrice, theirName: addTheirs.trim() }] }); setAddTheirs(''); setAddItem(''); setAddBrand(''); setAddPrice(0); }}>Add</button></td>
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
