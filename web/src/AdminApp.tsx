import React from 'react';
import './flow.css';
import './admin.css';

export function AdminApp() {
  const [token, setToken] = React.useState(sessionStorage.getItem('vivent:admin') || '');
  const [email, setEmail] = React.useState(''); const [password, setPassword] = React.useState('');
  const [name, setName] = React.useState(''); const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false); const [tab, setTab] = React.useState('Accounts');
  const [data, setData] = React.useState<any>(null); const [query, setQuery] = React.useState('');
  const [notice, setNotice] = React.useState('');
  function logout() { sessionStorage.removeItem('vivent:admin'); setToken(''); setData(null); setPassword(''); }
  async function api(path: string, method = 'GET', body?: any) {
    const response = await fetch(`/api/v1/admin${path}`, { method, signal: AbortSignal.timeout(20000), headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const value = await response.json();
    if (!response.ok) { if (response.status === 401 && path !== '/login') logout(); throw new Error(value.error || 'Request failed'); }
    return value;
  }
  async function refresh() {
    const [overview, accounts, events, devices, actions] = await Promise.all(['/overview', '/publishers', '/events?limit=200', '/devices', '/actions'].map(path => api(path)));
    return { overview, accounts: accounts.publishers, events: events.events, devices: devices.devices, actions: actions.actions };
  }
  React.useEffect(() => {
    if (!token) return;
    let active = true; let timer: number;
    async function poll() { try { const next = await refresh(); if (active) { setData(next); setError(''); } } catch (e) { if (active) setError(String(e instanceof Error ? e.message : e)); } finally { if (active) timer = window.setTimeout(poll, 5000); } }
    poll(); return () => { active = false; clearTimeout(timer); };
  }, [token]);
  async function run(work: () => Promise<void>) { setBusy(true); setError(''); setNotice(''); try { await work(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } }
  async function action(path: string, verb: string, label: string, explanation: string) {
    if (!window.confirm(`${label}? ${explanation}`)) return;
    await run(async () => { await api(path, verb); setData(await refresh()); setNotice(`${label} completed.`); });
  }
  if (!token) return <main className="login-layout"><section className="login-story"><div className="flow-brand"><span>V</span> Vivent</div><p className="eyebrow">INTERNAL OPERATIONS</p><h1>One view.<br/>Every event.</h1><p>Manage accounts and monitor broadcasts across your organization.</p></section><section className="login-side"><div className="login-card"><h2>Super admin sign in</h2><p>Use your internal administrator account.</p><form onSubmit={e => { e.preventDefault(); run(async () => { const value = await api('/login', 'POST', { email, password }); sessionStorage.setItem('vivent:admin', value.token); setPassword(''); setToken(value.token); }); }}><label className="field">Admin email<input type="email" required autoComplete="username" value={email} onChange={e => setEmail(e.target.value)}/></label><label className="field">Password<input type="password" required autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)}/></label>{error && <p role="alert" className="connection-error">{error}</p>}<button className="primary" disabled={busy}>Sign in as administrator</button></form><a href="/">Back to host studio</a></div></section></main>;
  const filtered = (rows: any[]) => rows.filter(row => JSON.stringify(row).toLowerCase().includes(query.toLowerCase()));
  return <div className="flow-app admin-app"><header className="flow-header"><a className="flow-brand" href="/admin"><span>V</span> Vivent <small>SUPER ADMIN</small></a><div><a href="/">Host studio</a><button onClick={logout}>Sign out</button></div></header><main className="flow-main"><section className="flow-heading"><div><p className="eyebrow">Internal operations</p><h1>Organization overview</h1><p>Accounts, broadcasts, and connected devices. Refreshes every 5 seconds.</p></div></section>{error && <p className="connection-error" role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}{!data ? <p role="status">Loading organization…</p> : <><div className="admin-metrics">{[['Accounts',data.overview.publishers.total],['Live events',data.overview.events.live],['Viewers now',data.overview.concurrentViewers],['Suspended accounts',data.overview.publishers.banned]].map(([label,value]) => <section className="panel" key={label}><span>{label}</span><strong>{value}</strong></section>)}</div><nav className="event-tabs" aria-label="Admin sections">{['Accounts','Events','Devices','Audit log'].map(label => <button key={label} className={tab === label ? 'selected' : ''} onClick={() => { setTab(label); setQuery(''); }}>{label}</button>)}</nav>
    {tab === 'Accounts' && <section className="panel"><h2>Create host account</h2><form className="admin-create" onSubmit={e => { e.preventDefault(); run(async () => { await api('/publishers', 'POST', { name, email, password }); setName(''); setEmail(''); setPassword(''); setData(await refresh()); setNotice('Account created. Share the email and password with the host.'); }); }}><label className="field">Name<input required maxLength={200} value={name} onChange={e => setName(e.target.value)}/></label><label className="field">Email<input type="email" required value={email} onChange={e => setEmail(e.target.value)}/></label><label className="field">Initial password<input type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={password} onChange={e => setPassword(e.target.value)}/></label><button className="primary" disabled={busy}>Create account</button></form><p>Deleting an account removes login credentials and revokes access. Event and audit history is retained.</p></section>}
    <label className="field admin-search">Search {tab.toLowerCase()}<input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search by name, email or event…"/></label>
    <div className="admin-table"><table><thead><tr>{(tab === 'Accounts' ? ['Account','Status','Events','Actions'] : tab === 'Events' ? ['Event','Owner','State','Feeds / viewers','Actions'] : tab === 'Devices' ? ['Device','Event / owner','Connection','Last seen'] : ['When','Administrator','Action','Target']).map(label => <th key={label}>{label}</th>)}</tr></thead><tbody>
    {tab === 'Accounts' && filtered(data.accounts).map((p:any) => <tr key={p.id}><td><b>{p.name}</b><small>{p.email || 'API account'}</small></td><td>{p.deleted_at ? 'Deleted' : p.banned ? 'Suspended' : 'Active'}</td><td>{p.event_count}</td><td>{!p.deleted_at && <div className="admin-actions"><button disabled={busy} onClick={() => action(`/publishers/${p.id}/${p.banned ? 'unban' : 'ban'}`, 'POST', `${p.banned ? 'Restore' : 'Suspend'} ${p.name}`, p.banned ? 'Login will be enabled. Ended events remain ended.' : 'Active events will end and devices and team access will be revoked.')}>{p.banned ? 'Restore' : 'Suspend'}</button><button disabled={busy} onClick={() => action(`/publishers/${p.id}`, 'DELETE', `Delete ${p.name}`, 'Login credentials will be removed permanently. All devices and team access will be revoked. History will be retained.')}>Delete account</button></div>}</td></tr>)}
    {tab === 'Events' && filtered(data.events).map((e:any) => <tr key={e.eventId}><td><b>{e.title}</b><small>{e.eventId}</small></td><td>{e.publisher.name}</td><td>{e.terminated ? 'Terminated' : e.state}</td><td>{e.liveSources} / {e.sources} feeds · {e.viewers} viewers</td><td><div className="admin-actions"><a href={`/watch.html?event=${encodeURIComponent(e.eventId)}`} target="_blank" rel="noreferrer">Watch</a>{e.state !== 'ended' && <button disabled={busy} onClick={() => action(`/events/${e.eventId}/terminate`, 'POST', `Terminate ${e.title}`, 'All camera streams will stop.')}>Terminate</button>}</div></td></tr>)}
    {tab === 'Devices' && filtered(data.devices).map((d:any) => <tr key={d.id}><td><b>{d.label}</b><small>{d.device_name || 'Unclaimed invitation'}</small></td><td>{d.title}<small>{d.owner}</small></td><td>{d.revoked ? 'Revoked' : d.live ? 'Streaming' : d.connected ? 'Connected' : 'Offline'}</td><td>{d.last_seen_at ? new Date(d.last_seen_at).toLocaleString() : 'Never'}</td></tr>)}
    {tab === 'Audit log' && filtered(data.actions).map((a:any) => <tr key={a.id}><td>{new Date(a.created_at).toLocaleString()}</td><td>{a.actor}</td><td>{a.action}<small>{a.reason}</small></td><td>{a.target}</td></tr>)}
    </tbody></table></div><p className="admin-limit">Events and devices show the latest 200 records; audit log shows the latest 100 actions.</p></>}</main></div>;
}
