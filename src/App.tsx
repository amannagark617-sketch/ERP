import { Component, Fragment, ReactElement, ReactNode, Suspense, lazy, useEffect, useState } from 'react';
import { goLogin, goSetup, init, logout, reload, useSnap, useStore } from './store';
import { api, getApiUrl, linkedUrl, saveApiUrl } from './api';
import { SERVER_URL } from './serverUrl';
import { SERVER_VERSION } from './shared/version';
import { Boxes, ClipboardList, Download, Ellipsis, House, KeyRound, LogOut, PackageCheck, RefreshCw, Store, Tags, Users, Wallet, X } from 'lucide-react';
import { displayStatus, isReceivable } from './domain';
import { cfg } from './config';
import { currentToken } from './store';
import Dashboard from './pages/Dashboard';
import { Login, Setup } from './pages/Login';
import { Overlays, ask, run, sure, toast } from './ui';
import { installNow, useInstall } from './install';

// Only the screen being opened is downloaded: quick on a phone
const PoList = lazy(() => import('./pages/PoList'));
const PoForm = lazy(() => import('./pages/PoForm'));
const PoDetail = lazy(() => import('./pages/PoDetail'));
const Receipts = lazy(() => import('./pages/Receipts'));
const ReceiptForm = lazy(() => import('./pages/ReceiptForm'));
const Accounts = lazy(() => import('./pages/Accounts'));
const Vendors = lazy(() => import('./pages/Vendors'));
const ItemsPrices = lazy(() => import('./pages/ItemsPrices'));
const Stock = lazy(() => import('./pages/Stock'));
const Admin = lazy(() => import('./pages/Admin'));

function Route({ path }: { path: string }) {
  const p = path.split('/').filter(Boolean);
  if (p.length === 0) return <Dashboard />;
  if (p[0] === 'pos') {
    if (p.length === 1) return <PoList />;
    if (p[1] === 'new') return <PoForm key={path} vendor={p[2]} />;
    if (p[2] === 'edit') return <PoForm id={p[1]} />;
    return <PoDetail id={p[1]} />;
  }
  if (p[0] === 'receipts') return p[2] === 'new' ? <ReceiptForm poId={p[1]} /> : <Receipts />;
  if (p[0] === 'accounts') return <Accounts />;
  if (p[0] === 'vendors') return <Vendors key={p[1]} id={p[1]} />;
  if (p[0] === 'items') return <ItemsPrices />;
  if (p[0] === 'stock') return <Stock key={p[1]} tab={p[1]} />;
  if (p[0] === 'admin') return <Admin />;
  return <p>Page not found.</p>;
}

/** Last line of defence: a bad row in the Sheet must never leave users with a blank screen. */
class Guard extends Component<{ children: ReactNode; resetKey: string }, { error?: Error; key: string }> {
  state: { error?: Error; key: string } = { key: this.props.resetKey };
  static getDerivedStateFromError(error: Error) { return { error }; }
  static getDerivedStateFromProps(p: { resetKey: string }, st: { key: string }) { return p.resetKey !== st.key ? { error: undefined, key: p.resetKey } : null; }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="warn">
        <b>This page could not be shown.</b> A record in the Google Sheet may be incomplete (for example a deleted vendor or item that an older PO still uses).
        <div className="mut">{this.state.error.message}</div>
        <button className="btn sm" onClick={() => { this.setState({ error: undefined }); reload().catch(() => undefined); }}>Reload data</button>
      </div>
    );
  }
}

async function changePassword() {
  const v = await ask({ title: 'Change your password', yes: 'Change password', fields: [
    { key: 'old', label: 'Current password', type: 'password', required: true },
    { key: 'pw', label: 'New password', type: 'password', required: true, hint: 'At least 6 characters' },
    { key: 'again', label: 'New password again', type: 'password', required: true },
  ] });
  if (!v) return;
  if (v.pw !== v.again) { toast('The two new passwords are not the same', true); return; }
  await run(() => api.changePassword(currentToken(), v.old, v.pw), 'Password changed');
}

/** A staff link (#connect=…) tells this browser where the server is, so nobody pastes an address. */
async function start() {
  const link = SERVER_URL ? '' : linkedUrl();
  if (link && link !== getApiUrl()) {
    if (!getApiUrl()) saveApiUrl(link);
    else {
      goLogin();
      if (await sure('Connect to another Google Sheet?', 'This device is already connected. Continue only if your Admin sent you this new link.', 'Connect')) { await logout(); saveApiUrl(link); }
    }
  }
  await init();
  if (!SERVER_URL && location.hash === '#setup') goSetup(); // for the Admin only, when the server address has changed: no button leads here
}

const ICON: Record<string, ReactElement> = {
  '/': <House size={20} />, '/pos': <ClipboardList size={20} />, '/receipts': <PackageCheck size={20} />, '/stock': <Boxes size={20} />,
  '/accounts': <Wallet size={20} />, '/vendors': <Store size={20} />, '/items': <Tags size={20} />, '/admin': <Users size={20} />,
};
const SHORT: Record<string, string> = { Dashboard: 'Home', 'Purchase Orders': 'Orders', 'Goods Receipt': 'Receive', 'Items & Prices': 'Items', 'Users & Access': 'Users' };
/** Screen names in the Roles tab stay as they are; people read these */
const LABEL: Record<string, string> = { 'Goods Receipt': 'Receive goods', Dashboard: 'Home' };
const initials = (n: string) => n.replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(Boolean).slice(0, 2).map(x => x[0]).join('').toUpperCase() || '?';

export default function App() {
  return <><Screen /><Overlays /></>;
}

function Screen() {
  const s = useSnap();
  const [path, setPath] = useState(() => (location.hash.startsWith('#/') ? location.hash.slice(1) : '/'));
  const [more, setMore] = useState(false);
  const canInstall = useInstall();
  const install = () => (canInstall === 'prompt' ? installNow() : ask({ title: 'Install on iPhone', text: '1. Open this page in Safari.\n2. Tap the Share button.\n3. Choose “Add to Home Screen”.', yes: 'OK', no: 'Close' }));
  useEffect(() => { start(); }, []);
  useEffect(() => {
    const h = () => { setPath(location.hash.slice(1) || '/'); setMore(false); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);
  useEffect(() => { document.title = `${cfg.company} – ERP`; }, [s.syncedAt]);

  if (s.phase === 'boot') return <div className="boot"><div><img src={import.meta.env.BASE_URL + 'logo.png'} alt="" />Opening…</div></div>;
  if (s.phase === 'setup') return <Setup />;
  if (s.phase === 'login' || !s.user) return <Login key={s.error} notice={s.error} />;
  const user = s.user;

  // Every role sees only its own screens (Roles tab → "Screens this role sees")
  const ALL_NAV: [string, string][] = [
    ['/', 'Dashboard'], ['/pos', 'Purchase Orders'], ['/receipts', 'Goods Receipt'], ['/stock', 'Stock'], ['/accounts', 'Accounts'], ['/vendors', 'Vendors'], ['/items', 'Items & Prices'], ['/admin', 'Users & Access'],
  ];
  const NAV = ALL_NAV.filter(([, label]) => user.screens.includes(label) && (label !== 'Users & Access' || user.permissions.includes('users.manage')));
  const firstSetup = NAV.find(([to]) => ['/vendors', '/items', '/admin'].includes(to));
  const here = ALL_NAV.find(([to]) => (to === '/' ? path === '/' || path === '' : path === to || path.startsWith(to + '/')))?.[0];
  const allowed = NAV.some(([to]) => to === here);
  const link = ([to, label]: [string, string], short = false) => (
    <a key={to} href={'#' + to} className={to === here ? 'active' : ''} aria-current={to === here ? 'page' : undefined} onClick={() => setMore(false)}>{ICON[to]}<span>{(short && SHORT[label]) || LABEL[label] || label}</span><Waiting to={to} /></a>
  );
  const logo = <a className="brand" href="#/"><img src={import.meta.env.BASE_URL + 'logo.png'} alt="" /><span><b>{cfg.company}</b><small>Purchase to inventory</small></span></a>;
  const who = <><div className="avatar">{initials(user.name)}</div><div><b>{user.name}</b><small>{user.role}</small></div></>;
  const refresh = <button className={'iconbtn' + (s.busy ? ' spin' : '')} title="Get the latest from the Google Sheet" aria-label="Refresh" onClick={() => run(reload, 'Up to date')}><RefreshCw size={18} /></button>;
  const tabs = NAV.length > 5 ? NAV.slice(0, 4) : NAV;
  return (
    <>
      <aside className="side">
        {logo}
        <nav className="menu" aria-label="Main menu">{NAV.map(n => <Fragment key={n[0]}>{n === firstSetup && <span className="sep">Lists</span>}{link(n)}</Fragment>)}</nav>
        <div className="menu" style={{ flex: 'none' }}>
          {canInstall && <button onClick={install}><Download size={20} />Install app</button>}
          <button onClick={changePassword}><KeyRound size={20} />Change password</button>
          <button onClick={() => logout()}><LogOut size={20} />Sign out</button>
        </div>
        <div className="me">{who}{refresh}</div>
      </aside>
      <header className="phonebar">{logo}{refresh}<button className="avatar" aria-label="Your account" onClick={() => setMore(true)}>{initials(user.name)}</button></header>
      <nav className="tabbar" aria-label="Main menu">
        {tabs.map(n => link(n, true))}
        {NAV.length > tabs.length && <button className={here && !tabs.some(([to]) => to === here) ? 'active' : ''} onClick={() => setMore(true)}><Ellipsis size={20} /><span>More</span></button>}
      </nav>
      {more && (
        <div className="sheet" onClick={e => { if (e.target === e.currentTarget) setMore(false); }}><div role="dialog" aria-label="Menu">
          <div className="me">{who}<button className="iconbtn" aria-label="Close menu" onClick={() => setMore(false)}><X size={18} /></button></div>
          <nav className="menu">{NAV.slice(tabs.length).map(n => link(n))}
            {canInstall && <button onClick={() => { setMore(false); install(); }}><Download size={20} />Install app</button>}
            <button onClick={() => { setMore(false); changePassword(); }}><KeyRound size={20} />Change password</button>
            <button onClick={() => logout()}><LogOut size={20} />Sign out</button>
          </nav>
        </div></div>
      )}
      <main>
        {s.error && <div className="warn">{s.error}</div>}
        {s.server < SERVER_VERSION && user.permissions.includes('users.manage') && (
          <div className="warn"><b>The Google script is older than this app.</b> Until it is updated some things will not be saved. In the Google Sheet: Extensions → Apps Script → paste the new Code.gs, run <b>setup</b>, then Deploy → Manage deployments → Edit → New version.</div>
        )}
        {allowed ? <Guard resetKey={path}><div className="page" key={here}><Suspense fallback={<p className="mut">Opening…</p>}><Route path={path} /></Suspense></div></Guard> : (
          <div className="note">This screen is not part of your role ({user.role}). <a href="#/">Go to your home screen</a></div>
        )}
      </main>
    </>
  );
}

/** Red number next to a menu entry: work waiting for this role there. */
function Waiting({ to }: { to: string }) {
  const s = useStore();
  const { user } = useSnap();
  const can = (p: string) => !!user?.permissions.includes(p);
  let n = 0;
  if (to === '/pos') n = s.pos.filter(p => (can('po.approve') && p.status === 'Pending ' + user!.role) || (can('po.save') && (p.status === 'Rejected' || displayStatus(s, p) === 'Approved'))).length;
  if (to === '/receipts' && can('receipt.create')) n = s.pos.filter(p => isReceivable(s, p)).length;
  if (to === '/accounts') n = (can('invoice.accept') ? s.receipts.filter(r => !r.accepted).length : 0) + (can('advance.pay') ? s.pos.filter(p => p.advanceStatus === 'Requested').length : 0);
  return n ? <span className="pill" aria-label={`${n} waiting`}>{n}</span> : null;
}
