import { useEffect, useState } from 'react';
import { Link2, Plus } from 'lucide-react';
import { api, staffLink } from '../api';
import { currentToken, reload, useAuth, useSnap } from '../store';
import { Badge, Card, Field, PageHead, Table, ask, run, toast } from '../ui';
import { RoleInfo } from '../types';
import { SERVER_URL } from '../serverUrl';

interface U { loginId: string; name: string; role: string; department: string; level: number; reportsTo: string; active: boolean; password?: string; hasPassword?: boolean }
const blank: U = { loginId: '', name: '', role: '', department: '', level: 1, reportsTo: '', active: true, password: '' };

async function shareLink() {
  const link = SERVER_URL ? location.origin + location.pathname : staffLink();
  try { await navigator.clipboard.writeText(link); toast('Staff link copied. Send it to your team.'); }
  catch { await ask({ title: 'Staff link', text: 'Copy this link and send it to your team.', yes: 'Done', no: 'Close', fields: [{ key: 'link', label: 'Link', value: link }] }); }
}

export default function Admin() {
  const { can } = useAuth();
  const { user: me } = useSnap();
  const [users, setUsers] = useState<U[]>([]);
  const [roles, setRoles] = useState<RoleInfo[]>([]);
  const [edit, setEdit] = useState<(U & { isNew?: boolean }) | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { const r = await api.usersList(currentToken()); setUsers(r.users); setRoles(r.roles); };
  useEffect(() => { if (can('users.manage')) run(load); }, []);
  if (!can('users.manage')) return <div className="note">Only an Admin can manage users.</div>;

  const problem = (u: U) => (!u.active ? 'Switched off' : !roles.some(r => r.role.toLowerCase() === u.role.toLowerCase()) ? 'Role missing' : u.hasPassword === false ? 'No password' : '');
  const without = roles.filter(r => !users.some(u => u.role.toLowerCase() === r.role.toLowerCase() && !problem(u)));
  const add = (role = '') => { setEdit({ ...blank, role, department: role, loginId: role.toLowerCase().replace(/[^a-z0-9]/g, ''), name: role, isNew: true }); window.scrollTo(0, 0); };
  const save = async () => {
    setBusy(true);
    const level = roles.find(r => r.role === edit!.role)?.level ?? edit!.level;
    if (await run(async () => { const r = await api.usersSave(currentToken(), { ...edit, level }); setUsers(r.users); }, 'Login saved')) setEdit(null);
    setBusy(false);
  };
  return (
    <>
      <PageHead title="Users & access"><button className="btn" onClick={shareLink}><Link2 size={18} />Copy staff link</button><button className="btn primary" onClick={() => add()}><Plus size={18} />New login</button></PageHead>
      {!edit && without.length > 0 && <div className="note row"><span>No working login yet for:</span>{without.map(r => <button key={r.role} className="btn sm" onClick={() => add(r.role)}>{r.role}</button>)}</div>}
      {edit && (
        <Card title={edit.isNew ? 'New login' : `Edit ${edit.loginId}`}>
          <div className="form2">
            <Field label="Role"><select value={edit.role} onChange={e => setEdit({ ...edit, role: e.target.value, department: edit.department || e.target.value })}><option value="">Select…</option>{roles.map(r => <option key={r.role}>{r.role}</option>)}</select></Field>
            <Field label="Full name"><input value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} /></Field>
            <Field label="Login ID"><input value={edit.loginId} disabled={!edit.isNew} autoCapitalize="none" onChange={e => setEdit({ ...edit, loginId: e.target.value })} /></Field>
            <Field label={edit.isNew ? 'Password' : 'New password'} hint={edit.isNew ? 'At least 6 characters' : 'Leave blank to keep the old one. A new one also unlocks the login.'}><input type="text" autoComplete="off" value={edit.password} onChange={e => setEdit({ ...edit, password: e.target.value })} /></Field>
            <Field label="Department"><input value={edit.department} onChange={e => setEdit({ ...edit, department: e.target.value })} /></Field>
            <Field label="Can sign in"><select value={edit.active ? 'Yes' : 'No'} onChange={e => setEdit({ ...edit, active: e.target.value === 'Yes' })}><option>Yes</option><option>No</option></select></Field>
          </div>
          <div className="row"><button className="btn primary" disabled={busy || !edit.role || !edit.loginId.trim()} onClick={save}>{busy ? 'Saving…' : 'Save login'}</button><button className="btn" onClick={() => setEdit(null)}>Cancel</button></div>
        </Card>
      )}
      <Card>
        <Table><table>
          <thead><tr><th>Name</th><th>Login ID</th><th>Role</th><th>Status</th><th></th></tr></thead>
          <tbody>{[...users].sort((a, b) => a.role.localeCompare(b.role) || a.name.localeCompare(b.name)).map(u => (
            <tr key={u.loginId}>
              <td><b>{u.name || u.loginId}</b>{u.loginId === me?.loginId && <span className="mut"> (you)</span>}</td><td>{u.loginId}</td><td>{u.role || '—'}</td>
              <td>{problem(u) ? <span className="badge red">{problem(u)}</span> : <Badge>Active</Badge>}</td>
              <td className="r"><button className="btn sm" onClick={() => { setEdit({ ...u, password: '' }); window.scrollTo(0, 0); }}>Edit</button></td>
            </tr>
          ))}</tbody>
        </table></Table>
        <p className="mut small">What each role may do is set in the Roles tab of your Google Sheet. <a href="#/admin" onClick={() => run(async () => { await reload(); await load(); }, 'Up to date')}>Read it again</a></p>
      </Card>
    </>
  );
}
