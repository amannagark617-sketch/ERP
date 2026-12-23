import { Approver } from './types';

/** Runtime settings, loaded from the Settings and Roles tabs. */
export const cfg = {
  company: 'Little Nap Recliners',
  msmeMaxDays: 45,
  taxRates: [0, 5, 18] as number[],
  tolerance: 1,
  /** % more than ordered the store may receive */ extra: 5,
  /** the signed-in person is an Admin */ admin: false,
  approvers: [] as Approver[],
  settings: {} as Record<string, string>,
};

export function applyConfig(settings: Record<string, string>, approvers: Approver[]) {
  cfg.company = settings.CompanyName || cfg.company;
  cfg.msmeMaxDays = Number(settings.MsmeMaxDays) || 45;
  const rates = String(settings.TaxRates || '').split(',').map(s => Number(s.trim())).filter(n => Number.isFinite(n) && n >= 0);
  cfg.taxRates = rates.length ? rates : [0, 5, 18];
  cfg.tolerance = settings.InvoiceTolerance !== undefined && settings.InvoiceTolerance !== '' ? Number(settings.InvoiceTolerance) : 1;
  const extra = Number(settings.ExtraReceivePercent || 5);
  cfg.extra = Number.isFinite(extra) && extra >= 0 ? extra : 5;
  cfg.approvers = approvers;
  cfg.settings = settings;
}
