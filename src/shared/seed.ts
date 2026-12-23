import { TableKey } from './schema';
import { DEFAULT_SCREENS } from './screens';

type Rows = Partial<Record<TableKey, any[]>>;

const caps = (...on: string[]) => Object.fromEntries(['cPo', 'cAdvance', 'cReceive', 'cIssue', 'cAdjust', 'cPay', 'cMaster', 'cUsers'].map(k => [k, on.includes(k)]));

/** Written on first setup: the process policy only - no business data. */
export function configSeed(): Rows {
  return {
    roles: ([
      // Admin does everything: second-level approver for POs above Rs 10 Lac, vendors/items/prices, stock corrections, users
      { role: 'Admin', level: 5, approvesAbove: '1000000', ...caps('cPo', 'cAdvance', 'cReceive', 'cIssue', 'cAdjust', 'cPay', 'cMaster', 'cUsers') },
      { role: 'Factory Head', level: 3, approvesAbove: '0', ...caps() },
      { role: 'Purchase', level: 2, approvesAbove: '', ...caps('cPo') },
      { role: 'Accounts', level: 2, approvesAbove: '', ...caps('cAdvance', 'cPay') },
      { role: 'Inventory', level: 1, approvesAbove: '', ...caps('cReceive', 'cIssue') },
    ] as any[]).map(r => ({ ...r, screens: (DEFAULT_SCREENS[r.role] ?? []).join(', ') })),
    // One starter login with NO password: the admin types one into the Users tab before first use.
    users: [{ loginId: 'admin', password: '', name: 'Administrator', role: 'Admin', department: 'Management', level: 5, reportsTo: '', active: true }],
    settings: [
      { key: 'CompanyName', value: 'Little Nap Recliners', description: 'Shown in the app header' },
      { key: 'MsmeMaxDays', value: '45', description: 'Maximum payment days for MSME vendors' },
      { key: 'TaxRates', value: '0,5,18', description: 'Tax rates offered at goods receipt (%)' },
      { key: 'InvoiceTolerance', value: '1', description: 'Allowed difference (Rs) between system total and invoice total' },
      { key: 'ExtraReceivePercent', value: '5', description: 'How much more than ordered the store may receive (%). More than this only the Admin can receive' },
      { key: 'RecentMonths', value: '6', description: 'The app loads settled POs/stock from the last N months (open items always load). "Show older" in the app shows everything' },
      { key: 'PoSignatory', value: 'Authorised Signatory', description: 'Text under the signature line on the PO' },
      { key: 'PoTerms', value: 'Please quote the PO number on every invoice, delivery challan and correspondence.|Goods are subject to inspection and acceptance at our factory. Rejected goods will be returned or replaced at the supplier\'s cost.|Invoices must carry GSTIN, HSN code, PO number and the vendor\'s bank details. Payment is released after invoice acceptance, as per the payment terms above.|MSME suppliers are paid within the period required by law (maximum 45 days).', description: 'Standard terms printed on every PO. Use | between points' },
      { key: 'DriveFolderId', value: '', description: 'Drive folder for uploads (filled in automatically)' },
    ],
  };
}
