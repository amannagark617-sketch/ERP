/**
 * "Pack Size" of an item, typed the way people say it. Stock and price always stay in the item's own unit; this only converts:
 *   1 roll = 25 mtr           fabric bought in rolls, used in metres (item unit mtr)
 *   1 drum = 25 kg            glue bought and priced per drum, used in kg (item unit drum)
 *   1 sheet = 48 x 72 inch    foam / ply bought in sheets, used in cut pieces (item unit sheet)
 */
export type Pack =
  | { kind: 'big'; name: string; size: number }                       // 1 name = size item units
  | { kind: 'small'; name: string; size: number }                     // 1 item unit = size names
  | { kind: 'area'; name: string; l: number; w: number; dim: string }; // 1 item unit = l x w

const ALIAS: Record<string, string> = { metre: 'mtr', meter: 'mtr', m: 'mtr', mt: 'mtr', piece: 'pc', no: 'pc', kilo: 'kg', litre: 'ltr', liter: 'ltr', l: 'ltr', packet: 'pkt', pack: 'pkt', sqft: 'sq ft' };
const one = (u: string) => { const x = u.trim().toLowerCase().replace(/\.$/, '').replace(/(.{2,})s$/, '$1'); return ALIAS[x] ?? x; };
const DIMS: Record<string, string> = { '"': 'inch', in: 'inch', inch: 'inch', inche: 'inch', "'": 'ft', ft: 'ft', feet: 'ft', foot: 'ft', mm: 'mm', cm: 'cm', mtr: 'mtr' };
export const sameUnit = (a: string, b: string) => one(a) === one(b);
/** Quantities keep 6 decimals, so 1 kg out of a 60 kg drum stays exact enough. */
export const q6 = (n: number) => Math.round((n + Number.EPSILON) * 1e6) / 1e6;

/** null = blank or not understood. */
export function parsePack(text: string | undefined, unit: string): Pack | null {
  const t = (text ?? '').trim().toLowerCase().replace(/[”“″]/g, '"').replace(/[’‘′]/g, "'").replace(/(\d),(?=\d{3}\b)/g, '$1');
  const m = /^(?:1\s*)?([a-z][a-z .]*?)?\s*=\s*(.+)$/.exec(t);
  if (!m) return null;
  const left = (m[1] ?? '').trim();
  const area = /^([\d.]+)\s*([a-z"']*)\s*[x*×]\s*([\d.]+)\s*([a-z"']*)$/.exec(m[2]);
  if (area) {
    const dim = DIMS[one(area[4] || area[2] || '"')], l = +area[1], w = +area[3];
    return dim && l > 0 && w > 0 ? { kind: 'area', name: left || unit, l, w, dim } : null;
  }
  const n = /^([\d.]+)\s*([a-z][a-z .]*)?$/.exec(m[2]);
  if (!n || !(+n[1] > 0) || !left || (n[2] ?? '').trim() === 'x') return null;
  const right = (n[2] ?? '').trim(), size = +n[1];
  if (sameUnit(left, unit)) return right && !sameUnit(right, unit) ? { kind: 'small', name: right, size } : null;
  return !right || sameUnit(right, unit) ? { kind: 'big', name: left, size } : null;
}

/** "25 + 23.5 + 24", "3 x 25 + 10": rolls or hides of different sizes added up. null = not a sum. */
export function addUp(text: string): { total: number; count: number } | null {
  const parts = text.replace(/[,;\n]+/g, '+').split('+').map(p => p.trim()).filter(Boolean);
  let total = 0, count = 0;
  for (const p of parts) {
    const m = /^(\d*\.?\d+)(?:\s*[x*×]\s*(\d*\.?\d+))?$/i.exec(p);
    if (!m) return null;
    if (m[2] === undefined) { total += +m[1]; count++; } else { total += +m[1] * +m[2]; count += +m[1]; }
  }
  return count ? { total: q6(total), count } : null;
}

/** Part of a sheet used by `n` pieces of a x b. null = a piece does not fit on one sheet. */
export function cutShare(p: Extract<Pack, { kind: 'area' }>, n: number, a: number, b: number): number | null {
  if (!(n > 0 && a > 0 && b > 0) || Math.max(a, b) > Math.max(p.l, p.w) || Math.min(a, b) > Math.min(p.l, p.w)) return null;
  return q6((n * a * b) / (p.l * p.w));
}

/** The same quantity in the other unit, e.g. "3 roll" or "62.5 kg"; '' when there is none. */
export function otherUnit(p: Pack | null, qty: number): string {
  if (!p || p.kind === 'area' || !qty) return '';
  const x = Math.round((p.kind === 'big' ? qty / p.size : qty * p.size) * 100) / 100;
  return `${x.toLocaleString('en-IN')} ${p.name}`;
}

/** Order whole rolls / boxes, never 2.3 of them. */
export const wholePacks = (p: Pack | null, qty: number) => (p?.kind === 'big' && qty > 0 ? q6(Math.ceil(q6(qty / p.size)) * p.size) : qty);

/** Left-overs from rounding (0.0001 of a sheet) are not stock: taking "all of it" takes exactly what is there. */
export const snapTo = (q: number, have: number) => (Math.abs(q - have) < 0.001 ? have : q);
