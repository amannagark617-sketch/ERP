import { FormEvent, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { api, disconnect, getApiUrl, saveApiUrl, urlProblem } from '../api';
import { goLogin, goSetup, hasSession, lastLogin, login, retry } from '../store';
import { Field } from '../ui';
import { SERVER_URL } from '../serverUrl';

const Logo = () => <img src={import.meta.env.BASE_URL + 'logo.png'} alt="Little Nap Recliners" />;

/** Shown only when this browser does not know the server yet (staff normally open the link from the Admin and never see this). */
export function Setup() {
  const before = getApiUrl();
  const [url, setUrl] = useState(before);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const connect = async (e: FormEvent) => {
    e.preventDefault();
    const wrong = urlProblem(url);
    if (wrong) { setErr(wrong); return; }
    setBusy(true); setErr('');
    try {
      saveApiUrl(url);
      await api.ping();
      goLogin();
    } catch (x) { if (before) saveApiUrl(before); else disconnect(); setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="auth"><form className="authbox wide" onSubmit={connect}>
      <Logo />
      <h2>Connect this device</h2>
      <p>Staff: ask your Admin for the staff link and open it. You will not need to type anything here.</p>
      <b>Admin, first time only</b>
      <ol className="steps">
        <li>In the Google Sheet open <b>Extensions → Apps Script</b>.</li>
        <li>Choose <b>Deploy → Manage deployments</b> and copy the <b>Web app URL</b>.</li>
        <li>Paste it below. Afterwards, <b>Users &amp; Access</b> has a button that copies the staff link.</li>
      </ol>
      <Field label="Web app URL"><input value={url} inputMode="url" onChange={e => setUrl(e.target.value)} placeholder="https://script.google.com/macros/s/…/exec" /></Field>
      {err && <div className="warn" role="alert">{err}</div>}
      <button className="btn primary big" disabled={!url.trim() || busy}>{busy ? 'Connecting…' : 'Connect'}</button>
      {before && <div className="authfoot"><a href="#/" onClick={() => goLogin()}>Back to sign in</a></div>}
    </form></div>
  );
}

export function Login({ notice }: { notice?: string }) {
  const [id, setId] = useState(lastLogin.get());
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const [keep, setKeep] = useState(false);
  const [err, setErr] = useState(notice ?? '');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!id.trim() || !pw) { setErr('Enter your Login ID and password.'); return; }
    setBusy(true); setErr('');
    try { await login(id, pw, keep); } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  return (
    <div className="auth"><form className="authbox" onSubmit={submit}>
      <Logo />
      <h2>Sign in</h2>
      <p>Purchase, goods receipt, stock and payments</p>
      <Field label="Login ID"><input name="username" autoComplete="username" value={id} autoFocus={!id} autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={e => setId(e.target.value)} /></Field>
      <Field label="Password"><span className="pw">
        <input name="password" autoComplete="current-password" autoCapitalize="none" type={show ? 'text' : 'password'} autoFocus={!!id} value={pw} onChange={e => setPw(e.target.value)} />
        <button type="button" aria-label={show ? 'Hide password' : 'Show password'} onClick={() => setShow(!show)}>{show ? <EyeOff size={20} /> : <Eye size={20} />}</button>
      </span></Field>
      <label className="check" style={{ marginBottom: 16 }}><input type="checkbox" checked={keep} onChange={e => setKeep(e.target.checked)} /> Keep me signed in on this device</label>
      {err && <div className="warn" role="alert">{err}{notice && err === notice && hasSession() && <> <a href="#/" onClick={() => retry()}>Try again</a></>}</div>}
      <button className="btn primary big" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <div className="authfoot"><span className="mut">Forgot it? Ask your Admin for a new password.</span>{!SERVER_URL && <a href="#/" onClick={() => goSetup()}>Connection</a>}</div>
    </form></div>
  );
}
