import React from 'react';
import { Radio, Video, Users, MessageCircle, ShieldCheck, LogOut, ArrowLeft, Plus, ArrowRight, CalendarDays } from 'lucide-react';
import { ViventApi, EventRecord, Session } from './api';
import type { Snapshot } from './ControlPlanePanel';
import { EventWorkspace } from './EventWorkspace';
import { ProductionConsole } from './ProductionConsole';
import { DevicePublisher } from './DevicePublisher';
import './flow.css';
import { AdminApp } from './AdminApp';

const permissions = ['manage_stream', 'manage_chat', 'manage_guests', 'manage_access'];
export function StudioApp() {
  const api = React.useMemo(() => new ViventApi(), []);
  const [session, setSession] = React.useState<Session | null>(null);
  const [restoring, setRestoring] = React.useState(true);
  const [events, setEvents] = React.useState<EventRecord[]>([]);
  const [snapshot, setSnapshot] = React.useState<Snapshot | null>(null);
  const [selected, setSelected] = React.useState('');
  const [creating, setCreating] = React.useState(false);
  const [view, setView] = React.useState('live');
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [publicUrl, setPublicUrl] = React.useState(location.origin);
  const epoch = React.useRef(0);
  function logout() { epoch.current++; api.clear(); localStorage.removeItem('vivent:session'); setSession(null); setSnapshot(null); setSelected(''); setEvents([]); }
  async function list() { setEvents((await api.request<{ events: EventRecord[] }>('/events/mine')).events); }
  async function signedIn(next: Session) {
    setSession(next); localStorage.setItem('vivent:session', JSON.stringify(next));
    if (next.role === 'host') await list(); else if (next.eventId) setSelected(next.eventId);
  }
  async function act(work: () => Promise<void>) { setBusy(true); setError(''); try { await work(); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); } }
  React.useEffect(() => {
    let active = true;
    api.request<{ publicWebUrl: string }>('/config').then(value => { if (active && value.publicWebUrl) setPublicUrl(value.publicWebUrl.replace(/\/$/, '')); }).catch(() => {});
    async function restore() {
      try {
        if (api.token) {
          const cached = JSON.parse(localStorage.getItem('vivent:session') || 'null') as Session | null;
          if (cached && cached.role !== 'host') { if (active) await signedIn({ ...cached, token: api.token }); }
          else { const value = await api.request<{ publisher: { name: string } }>('/auth/me'); if (active) await signedIn({ token: api.token, role: 'host', label: value.publisher.name, permissions }); }
        }
      } catch { if (active) logout(); } finally { if (active) setRestoring(false); }
    }
    restore();
    const expired = () => { logout(); setError('Your session ended. Please sign in again.'); };
    window.addEventListener('vivent:session-expired', expired);
    return () => { active = false; window.removeEventListener('vivent:session-expired', expired); };
  }, []);
  React.useEffect(() => {
    if (!selected || !session) return;
    const version = ++epoch.current;
    let timer: number;
    const controller = new AbortController();
    async function refresh() {
      try {
        const options = { signal: controller.signal };
        const event = await api.request<EventRecord>(`/events/${selected}`, options);
        const sources = session!.permissions.includes('manage_stream') ? (await api.request<any>(`/events/${selected}/sources?credentials=true`, options)).sources : [];
        if (version === epoch.current && !controller.signal.aborted) setSnapshot({ event, sources, guests: [], grants: [], session: session! });
      } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)); }
      finally { if (!controller.signal.aborted) timer = window.setTimeout(refresh, 4000); }
    }
    refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [selected, session]);
  if (restoring) return <div className="flow-loading" role="status">Opening your studio…</div>;
  if (!session) return <Login api={api} onLogin={signedIn} error={error} />;
  const openEvent = (id: string) => { epoch.current++; setSnapshot(null); setSelected(id); setCreating(false); setView('live'); setError(''); };
  return <div className="flow-app">
    <header className="flow-header"><a href="/" className="flow-brand"><span>V</span> Vivent <small>STUDIO</small></a><div><span className="host-label">{session.label}</span><button onClick={logout}><LogOut size={16}/> Sign out</button></div></header>
    <main className="flow-main">
      {error && <p className="connection-error" role="alert">{error}</p>}
      {!selected && !creating && <>
        <section className="flow-heading"><div><p className="eyebrow">Your broadcast workspace</p><h1>Your events</h1><p>Create an event, connect your cameras, and bring everyone together.</p></div><button className="primary" onClick={() => setCreating(true)}><Plus size={17}/> Create event</button></section>
        <div className="flow-steps"><span><b>1</b> Create an event</span><ArrowRight size={16}/><span><b>2</b> Connect devices</span><ArrowRight size={16}/><span><b>3</b> Go live & share</span></div>
        {!events.length ? <section className="flow-empty"><Radio size={40}/><h2>Your first broadcast starts here</h2><p>Every event gets its own camera invitations, live control room, and viewer link.</p><button className="primary" onClick={() => setCreating(true)}>Create your first event</button></section> : <div className="event-grid">{events.map(event => <button className="event-card" key={event.eventId} onClick={() => openEvent(event.eventId)}><div className="event-art"><Video size={28}/><span className={`state-pill ${event.state}`}>{event.state === 'starting' ? 'Ready for cameras' : event.state}</span></div><h2>{event.title}</h2><p>Hosted by {event.hostName}</p><small>{event.eventId}</small><span className="event-open">Open control room <ArrowRight size={16}/></span></button>)}</div>}
      </>}
      {creating && <CreateEvent busy={busy} onCancel={() => setCreating(false)} onCreate={values => act(async () => { const event = await api.request<EventRecord>('/events', { method: 'POST', body: JSON.stringify(values) }); await list(); openEvent(event.eventId); })} />}
      {selected && <>
        {session.role === 'host' && <button className="back-link" onClick={() => { epoch.current++; setSelected(''); setSnapshot(null); act(list); }}><ArrowLeft size={16}/> All events</button>}
        {!snapshot ? <p role="status">Opening event control room…</p> : <>
          <section className="flow-heading"><div><p className="eyebrow">Event control room · {snapshot.event.eventId}</p><h1>{snapshot.event.title}</h1><p>One event. A separate camera feed for every connected device.</p></div><span className={`state-pill ${snapshot.event.state}`}>{snapshot.event.state === 'starting' ? 'Ready for cameras' : snapshot.event.state}</span></section>
          <nav className="event-tabs" aria-label="Event sections">{[['live','Live studio',Radio],['guests','Guests',Users],['chat','Chat',MessageCircle],['memories','Recordings',Video],['safety','Settings & team',ShieldCheck]].map(([id,label,Icon]: any) => <button key={id} aria-current={view === id ? 'page' : undefined} className={view === id ? 'selected' : ''} onClick={() => setView(id)}><Icon size={16}/>{label}</button>)}</nav>
          {view === 'live' && (session.permissions.includes('manage_stream') ? <ProductionConsole key={selected} snapshot={snapshot} publicUrl={publicUrl}/> : <div className="panel empty-state">Your role does not include live production controls.</div>)}
          {view !== 'live' && <EventWorkspace key={`${selected}:${view}`} snapshot={snapshot} view={view}/>}
        </>}
      </>}
    </main>
    <footer className="flow-footer">Vivent · Host, devices, and viewers connect to the same streaming server.</footer>
  </div>;
}

function Login({ api, onLogin, error: externalError }: { api: ViventApi; onLogin: (session: Session) => Promise<void>; error: string }) {
  const [register, setRegister] = React.useState(false);
  const [registrationEnabled, setRegistrationEnabled] = React.useState(false);
  React.useEffect(() => { api.request<any>('/config').then(value => setRegistrationEnabled(value.registrationEnabled)).catch(() => {}); }, []);
  const [email, setEmail] = React.useState(''); const [password, setPassword] = React.useState(''); const [name, setName] = React.useState('');
  const [busy, setBusy] = React.useState(false); const [error, setError] = React.useState(''); const [key, setKey] = React.useState(''); const [delegate, setDelegate] = React.useState(false);
  // Links from account email land here as #reset=… or #verify=…
  const [link] = React.useState(() => { const match = /^#(reset|verify)=([\w-]+)$/.exec(location.hash); if (match) history.replaceState(null, '', location.pathname + location.search); return match ? { kind: match[1], token: match[2] } : null; });
  const [forgot, setForgot] = React.useState(false); const [notice, setNotice] = React.useState(''); const [unverified, setUnverified] = React.useState(false);
  async function begin(result: any) {
    api.token = result.token; localStorage.setItem('vivent:token', result.token);
    await onLogin({ token: result.token, role: 'host', label: result.publisher.name, permissions });
  }
  async function run(work: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('');
    try { await work(); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); }
  }
  // A link opened into an already-loaded tab changes only the hash.
  React.useEffect(() => { const onHash = () => { if (/^#(reset|verify)=/.test(location.hash)) location.reload(); }; addEventListener('hashchange', onHash); return () => removeEventListener('hashchange', onHash); }, []);
  React.useEffect(() => { if (link?.kind === 'verify') run(async () => begin(await api.request<any>('/auth/email/verify', { method: 'POST', body: JSON.stringify({ token: link.token }) }))); }, []);
  const post = (path: string, body: any) => api.request<any>(path, { method: 'POST', body: JSON.stringify(body) });
  async function submit(legacy = false) {
    await run(async () => {
      if (legacy) return onLogin(delegate ? await api.delegate(key) : await api.publisher(key));
      if (link?.kind === 'reset') return begin(await post('/auth/password/reset', { token: link.token, password }));
      if (forgot) {
        const result = await post('/auth/password/forgot', { email });
        setNotice(result.emailConfigured ? 'If that email has an account, a reset link is on its way. It expires in 1 hour.' : 'Email is not set up on this server. Ask your administrator for a password reset link.');
        return;
      }
      setUnverified(false);
      try {
        const result = await post(register ? '/auth/register' : '/auth/login', { email, password, name });
        if (result.verificationRequired) { setRegister(false); setUnverified(true); setNotice(`We sent a confirmation link to ${result.email}. Open it to finish setting up your account.`); return; }
        await begin(result);
      } catch (cause) { if (String(cause).includes('Confirm your email')) setUnverified(true); throw cause; }
    });
  }
  if (link?.kind === 'reset' || link?.kind === 'verify' || forgot) {
    const title = link?.kind === 'reset' ? 'Choose a new password' : link?.kind === 'verify' ? 'Confirming your email' : 'Reset your password';
    return <main className="login-layout"><section className="login-story"><div className="flow-brand"><span>V</span> Vivent</div><p className="eyebrow">YOUR MOMENT. EVERY ANGLE.</p><h1>One event.<br/>Every camera.<br/>Everyone together.</h1></section><section className="login-side"><div className="login-card"><p className="eyebrow">Vivent Studio account</p><h2>{title}</h2>
      {link?.kind === 'verify' ? <p role="status">{busy ? 'Confirming…' : error ? '' : 'Signing you in…'}</p> : <form onSubmit={e => { e.preventDefault(); submit(); }}>
        {link?.kind === 'reset' ? <><label className="field">New password<input type="password" required minLength={12} maxLength={128} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)}/></label><small>Use at least 12 characters. Signing in elsewhere will end.</small></>
          : <label className="field">Account email<input type="email" required autoComplete="email" value={email} onChange={e => setEmail(e.target.value)}/></label>}
        <button className="primary" disabled={busy}>{busy ? 'Please wait…' : link?.kind === 'reset' ? 'Save password and sign in' : 'Send reset link'}<ArrowRight size={16}/></button>
      </form>}
      {error && <p className="connection-error" role="alert">{error}</p>}{notice && <p role="status" className="connection-ok">{notice}</p>}
      <button className="text-button" onClick={() => { location.hash = ''; location.reload(); }}>Back to sign in</button></div></section></main>;
  }
  return <main className="login-layout"><section className="login-story"><div className="flow-brand"><span>V</span> Vivent</div><p className="eyebrow">YOUR MOMENT. EVERY ANGLE.</p><h1>One event.<br/>Every camera.<br/>Everyone together.</h1><p>Bring phones, laptops, and professional cameras into one live control room.</p><div className="login-route"><span>Host creates event</span><span>Devices join by link</span><span>Guests watch together</span></div></section><section className="login-side"><div className="login-card"><p className="eyebrow">Welcome to Vivent Studio</p><h2>{register ? 'Create your account' : 'Sign in to your studio'}</h2><p>{register ? 'Your account owns your events and their camera invitations.' : 'Manage events, connect your devices, and go live.'}</p><form onSubmit={e => { e.preventDefault(); submit(); }}>
    {register && <label className="field">Your name<input required autoComplete="name" value={name} onChange={e => setName(e.target.value)}/></label>}
    <label className="field">Email<input type="email" required autoComplete="email" value={email} onChange={e => setEmail(e.target.value)}/></label>
    <label className="field">Password<input type="password" required minLength={register ? 12 : undefined} maxLength={128} autoComplete={register ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)}/></label>
    {register && <small>Use at least 12 characters.</small>}{(error || externalError) && <p className="connection-error" role="alert">{error || externalError}</p>}{notice && <p role="status" className="connection-ok">{notice}</p>}
    <button className="primary" disabled={busy}>{busy ? 'Please wait…' : register ? 'Create account' : 'Sign in'}<ArrowRight size={16}/></button>
  </form>{!register && <button className="text-button" onClick={() => { setForgot(true); setError(''); setNotice(''); }}>Forgot password?</button>}{unverified && <button className="text-button" disabled={busy || !email} onClick={() => run(async () => { await post('/auth/email/resend', { email }); setNotice(`If ${email} still needs confirming, a new link is on its way.`); })}>Resend confirmation email</button>}{registrationEnabled && <button className="text-button" onClick={() => { setRegister(!register); setError(''); }}>{register ? 'Already have an account? Sign in' : 'New here? Create an account'}</button>}{!registrationEnabled && <p>Contact your administrator to create an account.</p>}<a href="/admin">Administrator sign in</a><details className="legacy-login"><summary>Team access or existing API key</summary><label className="field">Access type<select aria-label="Access type" value={delegate ? 'delegate' : 'publisher'} onChange={e => setDelegate(e.target.value === 'delegate')}><option value="publisher">Publisher API key</option><option value="delegate">Team access token</option></select></label><label className="field">Access credential<input type="password" value={key} onChange={e => setKey(e.target.value)}/></label><button disabled={busy || !key} onClick={() => submit(true)}>Connect team account</button></details><p className="login-camera-note">Connecting a camera? Open the camera invitation from your host. No host account is needed.</p></div></section></main>;
}
function CreateEvent({ busy, onCreate, onCancel }: { busy: boolean; onCreate: (values: any) => void; onCancel: () => void }) {
  const [title, setTitle] = React.useState(''); const [hostName, setHostName] = React.useState(''); const [description, setDescription] = React.useState(''); const [scheduled, setScheduled] = React.useState(''); const [record, setRecord] = React.useState(true);
  const [recordingAvailable, setRecordingAvailable] = React.useState(false);
  React.useEffect(() => { fetch('/api/v1/config').then(response => response.json()).then(value => { setRecordingAvailable(value.recordingAvailable); setRecord(value.recordingAvailable); }).catch(() => setRecord(false)); }, []);
  return <section className="create-event"><button className="back-link" onClick={onCancel}><ArrowLeft size={16}/> Back to events</button><div className="flow-heading"><div><p className="eyebrow">Step 1 of 3</p><h1>Create an event</h1><p>Set the details now. Connect devices in the next step.</p></div><CalendarDays size={36}/></div><form className="panel create-form" onSubmit={e => { e.preventDefault(); onCreate({ title, hostName, description, scheduledFor: scheduled ? new Date(scheduled).toISOString() : undefined, recordingEnabled: recordingAvailable && record, retentionDays: 30 }); }}><label className="field">Event title<input required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Annual conference · Main stage"/></label><label className="field">Host name<input required maxLength={200} value={hostName} onChange={e => setHostName(e.target.value)}/></label><label className="field">Scheduled time (optional)<input type="datetime-local" value={scheduled} onChange={e => setScheduled(e.target.value)}/></label><label className="field">Description (optional)<textarea rows={3} maxLength={2000} value={description} onChange={e => setDescription(e.target.value)}/></label>{recordingAvailable ? <label className="check-label"><input type="checkbox" checked={record} onChange={e => setRecord(e.target.checked)}/> Record camera feeds · 30-day retention</label> : <p>Live streaming is enabled. Cloud recording is not configured for this test environment.</p>}<button className="primary" disabled={busy}>{busy ? 'Creating event…' : 'Create event & connect devices'}<ArrowRight size={16}/></button></form></section>;
}

export function Application() { return location.pathname === '/admin' ? <AdminApp/> : location.pathname === '/camera' ? <DevicePublisher/> : <StudioApp/>; }
