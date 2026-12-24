// Row keys that include the BRAND. A blank brand keeps the old key (vendor:item), so existing sheets stay valid.

/** Clean a typed brand: no key separators, single spaces. Case is kept for display. */
export const normBrand = (b?: string): string => String(b ?? '').replace(/[:|]/g, ' ').replace(/\s+/g, ' ').trim();

/** Key of a price / PO / receipt line: `parent:item` or `parent:item:brand` (brand lower-cased so Kurlon = kurlon). */
export const lineKey = (parent: string, itemId: string, brand?: string): string => {
  const b = normBrand(brand).toLowerCase();
  return parent + ':' + itemId + (b ? ':' + b : '');
};

/** Key of one stock position: an item in one brand. */
export const stockKey = (itemId: string, brand?: string): string => itemId + '|' + normBrand(brand).toLowerCase();

export const sameBrand = (a?: string, b?: string): boolean => normBrand(a).toLowerCase() === normBrand(b).toLowerCase();
export const brandLabel = (b?: string): string => normBrand(b) || '(no brand)';
/** Tax % of an item: its own "Tax %" cell in the Items tab, or the standard rate (18 if offered, else the first of Settings → TaxRates). */
export function parseRates(setting: string | undefined): number[] {
  const r = String(setting || '').split(',').map(s => Number(s.trim())).filter(n => Number.isFinite(n) && n >= 0);
  return r.length ? r : [0, 5, 18];
}
export function standardTax(rates: number[]): number { return rates.indexOf(18) >= 0 ? 18 : rates[0]; }
export function itemTaxRate(cell: unknown, rates: number[]): number {
  const t = String(cell ?? '').trim().replace('%', '');
  const n = Number(t);
  return t !== '' && Number.isFinite(n) && n >= 0 ? n : standardTax(rates);
}
