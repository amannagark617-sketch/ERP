import { Op } from './model';
import type { FifoBase } from './shared/fifo';
import { User, Approver, RoleInfo, HistoryEntry } from './types';
import { SERVER_URL } from './serverUrl';

export class ApiError extends Error {
  constructor(message: string, public code = 'ERROR') { super(message); }
}

export interface Boot {
  user: User;
  config: { settings: Record<string, string>; roles: any[]; approvers: Approver[] };
  data: Record<string, any[]>;
  stockBase: Record<string, number>;
  fifoBase?: Record<string, FifoBase>;
  /** true when older settled records were left out (see "Show older") */
  partial: boolean;
  cutoff: string;
  stamp: string;
  /** rows in the Sheet that need a look (Admin only) */
  issues?: string[];
  /** version of the pasted Code.gs; missing on old scripts */
  server?: number;
}
export interface Applied { applied: { table: string; row: any }[]; deleted: { table: string; id: string }[]; stamp: string; /** the save had already been done; read it again */ reload?: boolean }

const URL_KEY = 'littlenap-api-url';
const ls = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  del: (k: string) => { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

/** Where the Google Apps Script web app lives: serverUrl.ts, else VITE_API_URL, else pasted on the first screen. */
export const getApiUrl = (): string => SERVER_URL || (import.meta as any).env?.VITE_API_URL || ls.get(URL_KEY) || '';
export const isConnected = () => !!getApiUrl();
export const saveApiUrl = (url: string) => ls.set(URL_KEY, url.trim());

/** Say what is wrong with a pasted address before trying it. '' = looks right. */
export function urlProblem(url: string): string {
  const u = url.trim();
  if (/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(u)) return '';
  if (/docs\.google\.com\/spreadsheets/.test(u)) return 'This is the address of the Google Sheet. The app needs the Web app URL: in the Sheet open Extensions → Apps Script → Deploy → Manage deployments and copy the URL there.';
  if (/\/home\/projects\/|\/d\/.+\/edit/.test(u)) return 'This is the address of the script editor. Copy the Web app URL from Deploy → Manage deployments instead.';
  if (/^https:\/\/script\.google\.com\/.+\/dev$/.test(u)) return 'This is the test address (it ends in /dev) and works only for you. Copy the Web app URL that ends in /exec.';
  if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(u)) return 'The Web app URL starts with https://script.google.com/ and ends with /exec.';
  return '';
}

/** Link the Admin sends to the staff: opening it once connects that browser, nobody has to paste an address. */
export const staffLink = () => `${location.origin}${location.pathname}#connect=${encodeURIComponent(getApiUrl())}`;
/** Address inside a staff link that was just opened. Only Google script addresses are accepted. */
export function linkedUrl(): string {
  const m = /^#connect=(.+)$/.exec(location.hash);
  if (!m) return '';
  let u = '';
  try { u = decodeURIComponent(m[1]); } catch { /* damaged link */ }
  history.replaceState(null, '', location.pathname + location.search + '#/');
  return u && !urlProblem(u) ? u : '';
}
export const disconnect = () => ls.del(URL_KEY);

async function call(req: Record<string, unknown>): Promise<any> {
  const url = getApiUrl();
  if (!url) throw new ApiError('No server connected', 'SETUP');
  let res: any;
  let r: Response;
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 100_000); // a dead connection must not hang for ever
  try {
    r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(req), signal: stop.signal });
  } catch {
    clearTimeout(timer);
    throw new ApiError('Cannot reach the server. Check the internet connection and the Web app URL.', 'NETWORK');
  }
  try { res = await r.json(); } catch { throw new ApiError('The server did not return valid data. Is the Web app URL correct and access set to "Anyone"?', 'NETWORK'); } finally { clearTimeout(timer); }
  if (!res.ok) throw new ApiError(res.error || 'Request failed', res.code);
  return res;
}

export const api = {
  ping: () => call({ action: 'ping' }),
  login: (loginId: string, password: string): Promise<{ token: string; user: User; boot?: Boot }> => call({ action: 'login', loginId, password, boot: true }),
  logout: (token: string) => call({ action: 'logout', token }).catch(() => undefined),
  bootstrap: (token: string, all = false): Promise<Boot> => call({ action: 'bootstrap', token, all }),
  stamp: (token: string): Promise<{ stamp: string }> => call({ action: 'stamp', token }),
  /** `rid` marks this one request: sent twice (weak connection), it is booked once */
  commit: (token: string, name: string, ops: Op[], note: string, rid: string): Promise<Applied> => call({ action: 'commit', token, name, ops, note, rid }),
  history: (token: string, ref: string): Promise<{ entries: HistoryEntry[] }> => call({ action: 'history', token, ref }),
  upload: (token: string, folder: string, f: { name: string; mime: string; base64: string }): Promise<{ fileId: string }> =>
    call({ action: 'upload', token, folder, name: f.name, mime: f.mime, data: f.base64 }),
  file: (token: string, fileId: string): Promise<{ name: string; mime: string; base64: string }> => call({ action: 'file', token, fileId }),
  changePassword: (token: string, oldPassword: string, newPassword: string) => call({ action: 'changePassword', token, oldPassword, newPassword }),
  usersList: (token: string): Promise<{ users: any[]; roles: RoleInfo[] }> => call({ action: 'users.list', token }),
  usersSave: (token: string, user: any): Promise<{ users: any[]; roles: RoleInfo[] }> => call({ action: 'users.save', token, user }),
};
