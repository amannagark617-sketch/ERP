import { lineKey } from './keys';
import { parseDate, parseDateTime, showDate, showDateTime } from './dates';

/**
 * Sheet layout - ONE Google Spreadsheet, 12 tabs.
 *   Tabs you edit by hand:   Users, Roles, Settings, Vendors, Items, Prices
 *   Tabs the app writes:     PurchaseOrders, POLines, Receipts, Payments, Stock, Log
 * Column HEADERS are what people see/edit in the Sheet; KEYS are used in code.
 * Columns are matched by header name, so you can re-order or add your own extra columns freely.
 */
export type ColType = 'text' | 'num' | 'bool' | 'date' | 'datetime';
export interface Col { key: string; header: string; type: ColType; dflt?: boolean }
export interface TableDef {
  sheet: string;
  id: string;                    // key of the unique-ID column
  kind: 'data' | 'config';       // data tables get Version / Updated At / Updated By columns and are sent to the app
  cols: Col[];
  color: string;                 // tab colour: orange = access, green = master data you edit, grey = written by the app
  autoId?: string;               // prefix used to fill a blank ID (e.g. rows typed by hand)
  deriveId?: (r: any) => string; // ID computed from other columns
}

const c = (key: string, header: string, type: ColType = 'text', dflt = false): Col => ({ key, header, type, dflt });

export const SYSTEM_COLS: Col[] = [c('_v', 'Version', 'num'), c('_at', 'Updated At', 'datetime'), c('_by', 'Updated By')];

const ACCESS = '#e69138', MASTER = '#38761d', APP = '#999999';

export const TABLES = {
  // ---------- Access & settings (Admin) ----------
  users: {
    sheet: 'Users', id: 'loginId', kind: 'config', color: ACCESS,
    cols: [
      c('loginId', 'Login ID'), c('password', 'Password'), c('name', 'Full Name'), c('role', 'Role'), c('department', 'Department'),
      c('level', 'Level', 'num'), c('reportsTo', 'Reports To (Login ID)'), c('active', 'Active (Yes/No)', 'bool', true),
    ],
  },
  roles: {
    sheet: 'Roles', id: 'role', kind: 'config', color: ACCESS,
    cols: [
      c('role', 'Role'), c('level', 'Level', 'num'), c('approvesAbove', 'Approves POs above Rs (blank = not an approver)'),
      c('cPo', 'Create & Send POs', 'bool'), c('cAdvance', 'Pay Advances', 'bool'), c('cReceive', 'Receive Goods (Stock In)', 'bool'),
      c('cIssue', 'Issue Stock (Stock Out)', 'bool'), c('cAdjust', 'Adjust Stock', 'bool'), c('cPay', 'Accept Invoices & Pay', 'bool'),
      c('cMaster', 'Manage Vendors, Items & Prices', 'bool'), c('cUsers', 'Manage Users', 'bool'),
      c('screens', 'Screens this role sees (comma separated, or All)'),
    ],
  },
  settings: {
    sheet: 'Settings', id: 'key', kind: 'config', color: ACCESS,
    cols: [c('key', 'Setting'), c('value', 'Value'), c('description', 'Meaning')],
  },
  // ---------- Master data (Admin) ----------
  vendors: {
    sheet: 'Vendors', id: 'id', kind: 'data', color: MASTER, autoId: 'V',
    cols: [
      c('id', 'Vendor ID'), c('name', 'Vendor Name'), c('contact', 'Contact Person'), c('email', 'Email'), c('whatsapp', 'WhatsApp'),
      c('msme', 'MSME (Yes/No)', 'bool'), c('msmeType', 'MSME Type'), c('udyamNo', 'Udyam Registration No'),
      c('gstin', 'GSTIN'), c('pan', 'PAN'), c('address', 'Address'), c('city', 'City'), c('state', 'State'),
      c('paymentTermsDays', 'Payment Terms (days)', 'num'),
      c('bankName', 'Bank Name'), c('accountNo', 'Bank Account No'), c('ifsc', 'IFSC'), c('active', 'Active (Yes/No)', 'bool', true),
    ],
  },
  items: {
    sheet: 'Items', id: 'id', kind: 'data', color: MASTER, autoId: 'I',
    cols: [
      c('id', 'Item ID'), c('name', 'Item Name'), c('code', 'Item Code'), c('group', 'Group'), c('category', 'Category'), c('unit', 'Unit'),
      c('pack', 'Pack Size'), c('dailyUse', 'Daily Use', 'num'), c('leadDays', 'Lead Time (days)', 'num'), c('safety', 'Safety Factor', 'num'),
      c('minStock', 'Min Stock (low-stock alert)', 'num'), c('tax', 'Tax % (blank = standard rate)'), c('barcode', 'Barcodes (optional, comma separated)'), c('active', 'Active (Yes/No)', 'bool', true),
    ],
  },
  prices: {
    sheet: 'Prices', id: 'id', kind: 'data', color: MASTER, deriveId: (r: any) => (r.vendorId && r.itemId ? lineKey(r.vendorId, r.itemId, r.brand) : ''),
    cols: [
      c('id', 'Key (auto)'), c('vendorName', 'Vendor Name'), c('itemName', 'Item Name'), c('theirName', 'Vendor\'s Item Name (optional)'), c('brand', 'Brand'), c('price', 'Agreed Price (Rs)', 'num'),
      c('vendorId', 'Vendor ID'), c('itemId', 'Item ID'),
    ],
  },
  // ---------- Written by the app ----------
  pos: {
    sheet: 'PurchaseOrders', id: 'id', kind: 'data', color: APP,
    cols: [
      c('poNo', 'PO No'), c('date', 'PO Date', 'date'), c('vendorName', 'Vendor'), c('status', 'Status'), c('advanceStatus', 'Advance Status'),
      c('expectedDate', 'Expected Delivery', 'date'), c('advanceRequired', 'Advance Required (Yes/No)', 'bool'), c('advanceAmount', 'Advance Amount', 'num'),
      c('terms', 'Terms & Conditions'), c('route', 'Approval Route'), c('step', 'Approval Step', 'num'),
      c('sentVia', 'Sent Via'), c('sentTo', 'Sent To'), c('poFile', 'PO PDF sent (Drive ID)'), c('createdBy', 'Created By'), c('department', 'Department'),
      c('vendorId', 'Vendor ID'), c('id', 'PO Key'),
    ],
  },
  poLines: {
    sheet: 'POLines', id: 'id', kind: 'data', color: APP, deriveId: (r: any) => (r.poId && r.itemId ? lineKey(r.poId, r.itemId, r.brand) : ''),
    cols: [
      c('poNo', 'PO No'), c('itemName', 'Item'), c('brand', 'Brand'), c('qty', 'Quantity', 'num'), c('price', 'Price', 'num'),
      c('queryNote', 'Price Query to Admin'), c('queryStatus', 'Query Status'), c('queryBy', 'Query Raised By'),
      c('poId', 'PO Key'), c('itemId', 'Item ID'), c('id', 'Key (auto)'),
    ],
  },
  receipts: {
    sheet: 'Receipts', id: 'id', kind: 'data', color: APP,
    cols: [
      c('grnNo', 'GRN No'), c('type', 'Type (Invoice / Opening)'), c('poNo', 'PO No'), c('vendorName', 'Vendor'),
      c('invoiceNo', 'Invoice No / Reference'), c('invoiceDate', 'Invoice Date', 'date'), c('receivedDate', 'Received Date (Factory In)', 'date'),
      c('subtotal', 'Sub-total', 'num'), c('taxTotal', 'Tax', 'num'), c('other', 'Freight / Other', 'num'), c('grandTotal', 'Grand Total', 'num'),
      c('advanceAdjusted', 'Advance Adjusted', 'num'), c('payable', 'Payable', 'num'), c('dueDate', 'Payment Due Date', 'date'),
      c('accepted', 'Accepted by Accounts (Yes/No)', 'bool'), c('acceptedDate', 'Accepted Date', 'date'),
      c('note', 'Note'), c('invoiceFile', 'Invoice File (Drive ID)'), c('createdBy', 'Created By'),
      c('poId', 'PO Key'), c('vendorId', 'Vendor ID'), c('id', 'Receipt Key'),
    ],
  },
  payments: {
    sheet: 'Payments', id: 'id', kind: 'data', color: APP,
    cols: [
      c('date', 'Payment Date', 'date'), c('kind', 'Type (advance / invoice)'), c('vendorName', 'Vendor'), c('poNo', 'PO No'), c('amount', 'Amount', 'num'),
      c('screenshot', 'Screenshot (Drive ID)'), c('paidBy', 'Paid By'), c('poId', 'PO Key'), c('receiptId', 'Receipt Key'), c('id', 'Key'),
    ],
  },
  stock: {
    sheet: 'Stock', id: 'id', kind: 'data', color: APP,
    cols: [
      c('date', 'Date', 'date'), c('itemName', 'Item'), c('brand', 'Brand'), c('type', 'Type (IN / OUT / ADJUST)'), c('qty', 'Quantity', 'num'),
      c('toDept', 'Issued To (Dept / Purpose)'), c('note', 'Note'), c('grnNo', 'GRN No'), c('price', 'Price', 'num'), c('taxRate', 'Tax %', 'num'),
      c('by', 'By'), c('itemId', 'Item ID'), c('receiptId', 'Receipt Key'), c('id', 'Key'),
    ],
  },
  log: {
    sheet: 'Log', id: 'id', kind: 'config', color: APP,
    cols: [c('time', 'Time', 'datetime'), c('user', 'User'), c('role', 'Role'), c('action', 'Action'), c('event', 'Event'), c('ref', 'PO Key'), c('detail', 'Detail'), c('id', 'Key')],
  },
} as const satisfies Record<string, TableDef>;

export type TableKey = keyof typeof TABLES;
export const DATA_TABLES = (Object.keys(TABLES) as TableKey[]).filter(k => TABLES[k].kind === 'data');
export const def = (k: TableKey): TableDef => TABLES[k] as TableDef;
export const allCols = (d: TableDef): Col[] => (d.kind === 'data' ? [...d.cols, ...SYSTEM_COLS] : d.cols);

/** How a tab looks for the person editing it: drop-downs, a note on the heading, and technical columns out of sight. */
export interface Dress { header: string; hide?: boolean; auto?: boolean; note?: string; list?: string[]; from?: [string, string]; money?: boolean; num?: boolean; width?: number }
const HIDDEN: Partial<Record<TableKey, string[]>> = {
  users: ['level', 'reportsTo'], vendors: ['id'], items: ['id'], prices: ['id', 'vendorId', 'itemId'],
  pos: ['route', 'step', 'sentTo', 'poFile', 'vendorId', 'id'], poLines: ['queryStatus', 'queryBy', 'poId', 'itemId', 'id'],
  receipts: ['invoiceFile', 'poId', 'vendorId', 'id'], payments: ['screenshot', 'poId', 'receiptId', 'id'], stock: ['itemId', 'receiptId', 'id'], log: ['ref', 'id'],
};
const NOTES: Partial<Record<TableKey, Record<string, string>>> = {
  users: { loginId: 'Any short name, e.g. store1. Type a new row to add a person.', password: 'Type the password here. After the first sign-in it turns into a long code: that is normal and keeps it secret. To change it, type a new one over it.', role: 'Pick from the list. It decides what the person sees and may do.', active: 'No = cannot sign in.' },
  roles: { screens: 'Menu entries for this role, with commas between them.', approvesAbove: 'Approves POs above this amount. Blank = does not approve.', cAdjust: 'Yes = may count stock and correct it.' },
  settings: { value: 'Change only this column.' },
  vendors: { name: 'To add a vendor, just type in the next empty row.', active: 'No = hidden in the app. Use this instead of deleting the row.' },
  items: {
    name: 'To add an item, just type in the next empty row. You may also rename an item here.', code: 'Your own code. Optional.', group: 'e.g. Domestic, OKIN, La-Z-Boy', dailyUse: 'How much is used per day. Leave blank and the app works it out from what is issued.',
    unit: 'The unit you pay for. Stock and price are always in this unit. Do not change it once the item has stock: make a new item instead.', pack: 'Optional, for things bought in one unit and used in another. Examples: 1 roll = 25 mtr   or   1 drum = 25 kg   or   1 sheet = 48 x 72 inch',
    leadDays: 'Days from ordering to delivery.', safety: 'Blank = 1. Maximum stock = daily use x lead time x safety factor.', minStock: 'The app warns when stock falls to this quantity.', tax: 'Blank = standard rate.',
    barcode: 'Codes printed on the product, with commas between them.', active: 'No = hidden in the app. Use this instead of deleting the row.',
  },
  prices: { vendorName: 'Pick from the list.', itemName: 'Pick from the list.', theirName: 'What this vendor calls the item on its bill, if different from our name.', brand: 'Leave blank if there is no brand.', price: 'One row for each vendor, item and brand. POs already made keep their old price.' },
  payments: { amount: 'Numbers only. A wrong entry can be corrected here.' },
  stock: { itemName: 'You can type a correction in the next empty row: Date, Item, Quantity and a Note.', type: 'Blank or ADJUST = correction. OUT = issued. IN is written by goods receipts.', qty: 'For a correction: plus adds, minus removes.', price: 'Only for opening stock or corrections that add. Purchases take the PO price.' },
};
const LISTS: Partial<Record<TableKey, Record<string, string[] | [string, string, 'from']>>> = {
  users: { role: ['Roles', 'Role', 'from'] },
  vendors: { msmeType: ['Micro', 'Small', 'Medium'] },
  items: { group: ['Items', 'Group', 'from'], category: ['Items', 'Category', 'from'], unit: ['pcs', 'mtr', 'kg', 'set', 'pkt', 'roll', 'box', 'sheet', 'ltr', 'bundle', 'drum', 'pair'] },
  prices: { vendorName: ['Vendors', 'Vendor Name', 'from'], itemName: ['Items', 'Item Name', 'from'] },
  stock: { itemName: ['Items', 'Item Name', 'from'], type: ['ADJUST', 'OUT', 'IN'] },
};
const WIDE = /name|terms|address|description|meaning|screens|note|detail|^value$/i;
export function dressOf(k: TableKey): Dress[] {
  return allCols(def(k)).map(col => {
    const l = LISTS[k]?.[col.key];
    return {
      header: col.header, note: NOTES[k]?.[col.key], hide: col.key.charAt(0) === '_' || (HIDDEN[k] || []).indexOf(col.key) >= 0,
      list: col.type === 'bool' ? ['Yes', 'No'] : l && l[2] !== 'from' ? (l as string[]) : undefined, from: l && l[2] === 'from' ? [l[0], l[1]] as [string, string] : undefined,
      num: col.type === 'num', money: col.type === 'num' && /price|amount|total|payable|^tax$|adjusted|above/i.test(col.key), width: WIDE.test(col.key) || (k === 'poLines' && col.key === 'itemName') ? 240 : 120,
    };
  });
}

const truthy = (v: any) => v === true || /^(yes|y|true|1)$/i.test(String(v ?? '').trim());

/** Sheet row (header → cell) → entity (key → typed value) */
export function fromSheet(d: TableDef, raw: Record<string, any>): any {
  const e: any = {};
  for (const col of allCols(d)) {
    const v = raw[col.header];
    const blank = v === '' || v == null;
    if (col.type === 'num') {
      const n = blank ? 0 : typeof v === 'number' ? v : Number(String(v).replace(/₹|rs\.?|[,\s]/gi, '')); // "Rs 1,250" typed by hand is fine
      if (Number.isNaN(n)) (e.__bad = e.__bad || []).push(col.header);
      e[col.key] = n || 0;
    }
    else if (col.type === 'date') e[col.key] = blank ? '' : parseDate(v);
    else if (col.type === 'datetime') e[col.key] = blank ? '' : parseDateTime(v);
    else if (col.type === 'bool') e[col.key] = blank && col.dflt ? true : truthy(v);
    else e[col.key] = blank ? '' : String(v).trim();
  }
  if (!e[d.id] && d.deriveId) e[d.id] = d.deriveId(e);
  return e;
}

/** Entity → sheet row */
export function toSheet(d: TableDef, e: any): Record<string, any> {
  const r: Record<string, any> = {};
  for (const col of allCols(d)) {
    const v = e[col.key];
    if (col.type === 'bool') r[col.header] = v ? 'Yes' : 'No';
    else if (col.type === 'num') r[col.header] = v == null || v === '' ? '' : Number(v);
    else if (col.type === 'date') r[col.header] = showDate(v);
    else if (col.type === 'datetime') r[col.header] = showDateTime(v);
    else r[col.header] = v == null ? '' : String(v);
  }
  return r;
}
