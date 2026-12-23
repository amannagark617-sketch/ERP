import type { AppState } from './types';
import { brandsInStock, knownBrands } from './domain';
import { normBrand, sameBrand } from './shared/keys';

/**
 * Scan codes. Two kinds are understood everywhere:
 *  - our own labels:  LN-<item id>[-<brand code>]   (plain letters and digits, so every USB scanner types it correctly)
 *  - the maker's barcode, if the Admin entered it in the Items tab ("Barcodes"): `8901234567890` or, for one brand only, `8901234567890=Kurlon`
 * A code only ever says WHICH item it is. Quantity is counted on screen; the price always comes from FIFO / the PO.
 */
export interface ScanHit { itemId: string; brand?: string } // brand undefined = the code does not say which brand

/** Short, stable code for a brand name (same for Kurlon / kurlon). */
export function brandCode(brand?: string): string {
  const b = normBrand(brand).toLowerCase();
  if (!b) return '';
  let h = 2166136261;
  for (const ch of b) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0;
  return h.toString(36).toUpperCase().padStart(7, '0');
}
/** Every brand an item can carry: in stock, on a price list, or on order ('' = no brand). */
export const allBrands = (s: AppState, itemId: string): string[] => {
  const seen = new Map<string, string>();
  [...brandsInStock(s, itemId), ...knownBrands(s, itemId), ...s.pos.flatMap(p => p.lines.filter(l => l.itemId === itemId).map(l => normBrand(l.brand)))]
    .forEach(b => { if (!seen.has(b.toLowerCase())) seen.set(b.toLowerCase(), b); });
  return [...seen.values()];
};
export const labelCode = (itemId: string, brand?: string) => `LN-${itemId}${normBrand(brand) ? '-' + brandCode(brand) : ''}`;

// Capitals; a pure number is compared without leading zeros (Google Sheets drops them)
const norm = (c: string) => { const t = c.trim().toUpperCase(); return /^\d+$/.test(t) ? t.replace(/^0+(?=\d)/, '') : t; };

/** `8901, 8902=Kurlon` → codes with their optional brand. */
export function parseBarcodes(cell?: string): { code: string; brand?: string }[] {
  return String(cell ?? '').split(/[,;\n]/).map(x => x.trim()).filter(Boolean).map(x => {
    const k = x.indexOf('=');
    return k < 0 ? { code: norm(x) } : { code: norm(x.slice(0, k)), brand: normBrand(x.slice(k + 1)) };
  }).filter(x => x.code);
}

/** Which item(s) a scanned text stands for. Empty = unknown code. */
export function resolveScan(s: AppState, text: string): ScanHit[] {
  const code = norm(text);
  if (!code) return [];
  const hits: ScanHit[] = [];
  for (const it of s.items) {
    if (!it.active) continue;
    if (code === norm(labelCode(it.id))) hits.push({ itemId: it.id, brand: '' });
    else if (code.startsWith(norm(labelCode(it.id)) + '-')) {
      const b = allBrands(s, it.id).find(x => x && norm(labelCode(it.id, x)) === code);
      if (b !== undefined) hits.push({ itemId: it.id, brand: b });
    }
    for (const b of parseBarcodes(it.barcode)) if (b.code === code) hits.push({ itemId: it.id, brand: b.brand });
  }
  return hits;
}

/** Keep only the choices (PO lines, stock positions) the scanned code can mean. A label without brand means exactly "no brand". */
export const matchScan = <T extends { itemId: string; brand: string }>(hits: ScanHit[], choices: T[]): T[] =>
  choices.filter(c => hits.some(h => h.itemId === c.itemId && (h.brand === undefined || sameBrand(h.brand, c.brand))));

/** The same barcode on two items would make scanning ambiguous: returns the code already used elsewhere. */
export function barcodeClash(s: AppState, itemId: string | undefined, cell?: string): { code: string; name: string } | undefined {
  for (const { code } of parseBarcodes(cell)) {
    const other = s.items.find(i => i.id !== itemId && i.active && parseBarcodes(i.barcode).some(b => b.code === code));
    if (other) return { code, name: other.name };
  }
  return undefined;
}
