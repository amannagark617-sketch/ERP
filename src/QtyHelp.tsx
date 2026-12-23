import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Item } from './types';
import { Pack, addUp, cutShare, parsePack, q6 } from './shared/pack';
import { Field } from './ui';
import { num } from './utils';

const MEASURED = /^(mtr|mtrs|m|meter|metre|kg|kgs|ltr|sq ?ft|sq ?mtr|yard|yds?)$/i;

/** How much one scan stands for: a roll with a known size counts as the whole roll; loose metres and kilos must be typed (0). */
export const scanStep = (item?: Item): number => {
  if (!item) return 1;
  const p = parsePack(item.pack, item.unit);
  return p?.kind === 'big' ? p.size : MEASURED.test(item.unit.trim()) ? 0 : 1;
};

/**
 * Small button next to a quantity: count in rolls, kg or cut pieces and get the stock unit.
 * `cut` = cut pieces make sense here (issuing, counting), not when buying whole sheets.
 */
export function QtyHelp({ item, onQty, cut = false }: { item?: Item; onQty: (qty: number, how: string) => void; cut?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!item) return null;
  const p = parsePack(item.pack, item.unit);
  if (p?.kind === 'area' && !cut) return null;
  if (!p && !MEASURED.test(item.unit.trim())) return null;
  const label = p?.kind === 'area' ? 'Cut size' : p ? `Count in ${p.name}` : 'Add sizes';
  return (
    <>
      <button type="button" className="btn sm qh" aria-label={`${label}: ${item.name}`} onClick={() => setOpen(true)}>{label}</button>
      {open && createPortal(<Box item={item} p={p} onClose={() => setOpen(false)} onQty={(q, how) => { setOpen(false); onQty(q, how); }} />, document.body)}
    </>
  );
}

function Box({ item, p, onQty, onClose }: { item: Item; p: Pack | null; onQty: (q: number, how: string) => void; onClose: () => void }) {
  const [n, setN] = useState(''), [a, setA] = useState(''), [b, setB] = useState(''), [sizes, setSizes] = useState('');
  let q: number | null = null, how = '', bad = '';
  if (p?.kind === 'area') {
    q = cutShare(p, +n, +a, +b);
    if (q === null && +n > 0 && +a > 0 && +b > 0) bad = `A piece this big does not fit on a ${p.l} × ${p.w} ${p.dim} sheet.`;
    how = `${n} pcs ${a}x${b} ${p.dim}`;
  } else if (sizes.trim()) {
    const s = addUp(sizes);
    if (s) { q = s.total; how = sizes.trim().replace(/[,;\s]+/g, ' '); } else bad = 'Type numbers with + between them.';
  } else if (p && +n > 0) { q = p.kind === 'big' ? q6(+n * p.size) : q6(+n / p.size); how = `${n} ${p.name}`; }
  const box = (label: string, v: string, set: (x: string) => void, focus = false) => <Field label={label}><input autoFocus={focus} type="number" min={0} step="any" inputMode="decimal" value={v} onChange={e => set(e.target.value)} /></Field>;
  return (
    <div className="shade" onClick={e => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
      <form className="dialog" role="dialog" aria-modal="true" aria-label="Work out the quantity" onSubmit={e => { e.preventDefault(); if (q) onQty(q, how); }}>
        <h3>{item.name}</h3>
        {p?.kind === 'area' ? <><p>1 {item.unit} = {p.l} × {p.w} {p.dim}</p><div className="cut3">{box('Pieces', n, setN, true)}{box(`Length (${p.dim})`, a, setA)}{box(`Width (${p.dim})`, b, setB)}</div></> : <>
          {p && <><p>{p.kind === 'big' ? `1 ${p.name} = ${num(p.size)} ${item.unit}` : `1 ${item.unit} = ${num(p.size)} ${p.name}`}</p>{box(`How many ${p.name}?`, n, setN, true)}</>}
          {p?.kind !== 'small' && <Field label={p ? 'Or, if they are not all the same size' : 'Size of each roll or hide'}><input autoFocus={!p} value={sizes} onChange={e => setSizes(e.target.value)} placeholder="25 + 23.5 + 24" /></Field>}
        </>}
        <div className="qh-sum">{bad ? <span className="bad">{bad}</span> : q ? <b>= {q < 0.1 ? q : num(q)} {item.unit}</b> : <span className="mut">= … {item.unit}</span>}</div>
        <div className="row"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!q}>Use this</button></div>
      </form>
    </div>
  );
}
