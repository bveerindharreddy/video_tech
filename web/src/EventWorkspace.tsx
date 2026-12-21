import React from 'react';
import { ViventApi } from './api';
import type { Snapshot } from './ControlPlanePanel';
import { ShareLinks } from './ShareLinks';

type Guest = { id: number; name: string; contact: string; rsvpStatus: string; inviteToken: string; partySize: number };
type Message = { id: number; body: string; pinned: boolean; createdAt: string; author: { displayName: string; role: string } };
type Participant = { id: number; displayName: string; muted: boolean; removed: boolean };
type Recording = { name: string; bytes: number };

export function EventWorkspace({ snapshot, view }: { snapshot: Snapshot; view: string }) {
  const api = React.useMemo(() => new ViventApi(), []);
  const path = `/events/${snapshot.event.eventId}`;
  const can = (permission: string) => snapshot.session.permissions.includes(permission);
  const [guests, setGuests] = React.useState<Guest[]>([]);
  const [messages, setMessages] = React.useState<Message[]>([]);
  const [participants, setParticipants] = React.useState<Participant[]>([]);
  const [recordings, setRecordings] = React.useState<Recording[]>([]);
  const [grants, setGrants] = React.useState<any[]>([]);
  const [name, setName] = React.useState('');
  const [contact, setContact] = React.useState('');
  const [memberName, setMemberName] = React.useState('');
  const [memberRole, setMemberRole] = React.useState('operator');
  const [teamToken, setTeamToken] = React.useState('');
  const [query, setQuery] = React.useState('');
  const [draft, setDraft] = React.useState('');
  const viewer = React.useRef('');
  const [enabled, setEnabled] = React.useState(snapshot.event.recordingEnabled ?? true);
  const [retention, setRetention] = React.useState(snapshot.event.retentionDays ?? 7);
  const [replayPublic, setReplayPublic] = React.useState(Boolean(snapshot.event.replayPublic));
  const [busy, setBusy] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  async function refresh(signal?: AbortSignal) {
    const options = { signal };
    if (view === 'guests' && can('manage_guests')) setGuests((await api.request<{ guests: Guest[] }>(`${path}/guests`, options)).guests);
    if (view === 'chat' && can('manage_chat')) {
      const [chat, people] = await Promise.all([
        api.request<{ messages: Message[] }>(`${path}/chat/messages?latest=true&limit=200`, options),
        api.request<{ participants: Participant[] }>(`${path}/chat/participants`, options)
      ]);
      setMessages(chat.messages); setParticipants(people.participants);
    }
    if (view === 'memories' && can('manage_stream')) setRecordings((await api.request<{ recordings: Recording[] }>(`${path}/recordings`, options)).recordings);
    if (view === 'safety' && snapshot.session.role === 'host') setGrants((await api.request<{ access: any[] }>(`${path}/access`, options)).access);
  }
  React.useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function poll() {
      try { await refresh(controller.signal); if (!controller.signal.aborted) setError(''); }
      catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)); }
      finally { if (!controller.signal.aborted) { setLoading(false); timer = window.setTimeout(poll, 10000); } }
    }
    poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [view, path]);

  async function act(work: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('');
    try { await work(); await refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }
  async function copy(text: string) { await navigator.clipboard.writeText(text); setNotice('Link copied. Share it with your guest.'); }
  const origin = api.baseUrl || location.origin;
  const denied = (view === 'guests' && !can('manage_guests')) || (view === 'chat' && !can('manage_chat')) || (view === 'memories' && !can('manage_stream'));
  if (denied) return <section className="panel empty-state"><h2>Host access required</h2><p>Your {snapshot.session.role.replace('_', ' ')} role does not have permission to manage this section.</p></section>;
  return <section className="panel workspace-panel" aria-busy={busy || loading}>
    <div className="section-title"><div><p className="eyebrow">{snapshot.event.eventId}</p><h2>{{ guests: 'Guests & invitations', chat: 'Event conversation', memories: 'Recordings', safety: 'Recording & team access', gifts: 'Gifting' }[view]}</h2></div><button disabled={busy} onClick={() => act(async () => {})}>Refresh</button></div>
    {error && <p className="connection-error" role="alert">{error}</p>}{notice && <p role="status" className="connection-ok">{notice}</p>}
    {loading && <p role="status">Loading event data…</p>}
    <fieldset disabled={busy} className="workspace-fields">
    {view === 'guests' && <>
      <div className="summary-strip"><article className="summary-card"><span>Invitations</span><strong>{guests.length}</strong></article><article className="summary-card"><span>Attending</span><strong>{guests.filter(g => g.rsvpStatus === 'yes').reduce((sum, g) => sum + g.partySize, 0)}</strong></article><article className="summary-card"><span>Awaiting reply</span><strong>{guests.filter(g => g.rsvpStatus === 'pending').length}</strong></article></div>
      <form className="inline-form" onSubmit={e => { e.preventDefault(); act(async () => { await api.request(`${path}/guests`, { method: 'POST', body: JSON.stringify({ name, contact }) }); setName(''); setContact(''); setNotice('Guest saved. Copy their personal RSVP link below.'); }); }}>
        <label className="field">Guest name<input required maxLength={200} value={name} onChange={e => setName(e.target.value)} /></label><label className="field">Email or phone (optional)<input maxLength={200} value={contact} onChange={e => setContact(e.target.value)} /></label><button className="primary">Add guest</button>
      </form>
      <label className="field">Search guests<input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Name or contact" /></label>
      <div className="workspace-list">{guests.filter(g => `${g.name} ${g.contact || ''}`.toLowerCase().includes(query.toLowerCase())).map(g => <article key={g.id} className="workspace-row"><div><strong>{g.name}</strong><p>{g.contact || 'No contact supplied'}</p></div><span className="small-chip">{g.rsvpStatus} · Party of {g.partySize}</span><button onClick={() => act(() => copy(`${origin}/rsvp.html?t=${encodeURIComponent(g.inviteToken)}`))}>Copy RSVP link</button><ShareLinks message={`You're invited to ${snapshot.event.title}. Please RSVP:`} url={`${origin}/rsvp.html?t=${encodeURIComponent(g.inviteToken)}`} contact={g.contact || ''} /><button onClick={() => { if (confirm(`Remove ${g.name} and revoke their RSVP link?`)) act(async () => { await api.request(`${path}/guests/${g.id}`, { method: 'DELETE' }); }); }}>Remove</button></article>)}</div>
      {!guests.length && !loading && <p className="empty-state">No invitations yet. Add your first guest above.</p>}
      <p>Guests submit their own RSVP through their personal link. Team permissions are managed in Safety.</p>
    </>}
    {view === 'chat' && <>
      <div className="message-list" aria-live="polite">{messages.map(m => <article className="workspace-row" key={m.id}><div><strong>{m.author.displayName}{m.pinned ? ' · Pinned' : ''}</strong><small> {new Date(m.createdAt).toLocaleString()}</small><p>{m.body}</p></div><button onClick={() => act(async () => { await api.request(`${path}/chat/messages/${m.id}/pin`, { method: 'POST', body: JSON.stringify({ pinned: !m.pinned }) }); })}>{m.pinned ? 'Unpin' : 'Pin'}</button><button onClick={() => act(async () => { await api.request(`${path}/chat/messages/${m.id}`, { method: 'DELETE' }); })}>Delete</button></article>)}</div>
      {!messages.length && !loading && <p className="empty-state">No messages yet. Welcome your guests.</p>}
      <form className="composer" onSubmit={e => { e.preventDefault(); act(async () => { if (!viewer.current) viewer.current = (await api.request<{ viewerId: string }>(`${path}/chat/join`, { method: 'POST', body: JSON.stringify({ displayName: snapshot.session.label }) })).viewerId; await api.request(`${path}/chat/messages`, { method: 'POST', body: JSON.stringify({ viewerId: viewer.current, body: draft }) }); setDraft(''); }); }}><input aria-label="Message" required maxLength={2000} value={draft} onChange={e => setDraft(e.target.value)} placeholder="Welcome your guests…" /><button className="primary" disabled={!draft.trim()}>Send message</button></form>
      <h3>Participants ({participants.length})</h3>{participants.map(p => <article className="workspace-row" key={p.id}><strong>{p.displayName}</strong><span>{p.removed ? 'Removed' : p.muted ? 'Muted' : 'Can post'}</span>{!p.removed && <><button onClick={() => act(async () => { await api.request(`${path}/chat/participants/${p.id}/mute`, { method: 'POST', body: JSON.stringify({ muted: !p.muted }) }); })}>{p.muted ? 'Unmute' : 'Mute'}</button><button onClick={() => act(async () => { await api.request(`${path}/chat/participants/${p.id}/remove`, { method: 'POST' }); })}>Remove</button></>}</article>)}
    </>}
    {view === 'memories' && <>{snapshot.event.mediaProvider === 'livekit' && <p>Cloud recording is not configured for this test environment.</p>}{snapshot.event.mediaProvider !== 'livekit' && can('manage_access') && <div className="workspace-row"><label className="check-label"><input type="checkbox" checked={replayPublic} onChange={e => { const next = e.target.checked; setReplayPublic(next); act(async () => { try { await api.request(`${path}/recording`, { method: 'PATCH', body: JSON.stringify({ replayPublic: next }) }); } catch (cause) { setReplayPublic(!next); throw cause; } setNotice(next ? 'Guests who open the viewer link after the event will see the replay.' : 'Replay hidden from guests.'); }); }}/> Let guests watch the replay after the event ends</label>{replayPublic && <ShareLinks message={`Watch the replay of ${snapshot.event.title}:`} url={`${origin}/watch.html?event=${encodeURIComponent(snapshot.event.eventId)}`} />}</div>}<p>Download original recording segments from each camera. Files appear after a live source has been recorded.</p>{recordings.map(file => <article className="workspace-row" key={file.name}><div><strong>{file.name}</strong><p>{(file.bytes / 1048576).toFixed(1)} MB</p></div><button onClick={() => act(async () => { const response = await fetch(`${origin}/api/v1${path}/recordings/${encodeURIComponent(file.name)}`, { headers: { Authorization: `Bearer ${api.token}` } }); if (!response.ok) throw new Error(`Download failed (${response.status})`); const url = URL.createObjectURL(await response.blob()); const link = document.createElement('a'); link.href = url; link.download = file.name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 60000); })}>Download</button></article>)}{!recordings.length && !loading && <p className="empty-state">No recordings available for this event.</p>}<p>AI highlights and photo extraction are not available in this version.</p></>}
    {view === 'safety' && <><p>Anyone with the event ID can open the viewer. Keep viewer links private. Operator tokens and stream keys grant additional access; share them only with your team.</p>{snapshot.session.role === 'host' ? <>{snapshot.event.mediaProvider !== 'livekit' && <form className="inline-form" onSubmit={e => { e.preventDefault(); act(async () => { await api.request(`${path}/recording`, { method: 'PATCH', body: JSON.stringify({ recordingEnabled: enabled, retentionDays: retention }) }); setNotice('Recording settings saved to this event.'); }); }}><label><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} /> Record camera feeds</label><label className="field">Retention in days<input type="number" min={1} max={365} required value={retention} onChange={e => setRetention(Number(e.target.value))} /></label><button className="primary">Save recording settings</button></form>}<h3>Team access</h3><p>Grant event management to a co-host, operator, or moderator. Camera-only devices should use invitations from the live studio.</p><form className="inline-form" onSubmit={e => { e.preventDefault(); act(async () => { const grant = await api.request<{ accessToken: string }>(`${path}/access`, { method: 'POST', body: JSON.stringify({ label: memberName, role: memberRole }) }); setTeamToken(grant.accessToken); setMemberName(''); }); }}><label className="field">Team member name<input required maxLength={120} value={memberName} onChange={e => setMemberName(e.target.value)}/></label><label className="field">Team role<select aria-label="Team role" value={memberRole} onChange={e => setMemberRole(e.target.value)}><option value="operator">Operator</option><option value="co_host">Co-host</option><option value="moderator">Moderator</option></select></label><button>Create team access</button></form>{teamToken && <label className="field">Team access token (shown once)<input readOnly value={teamToken} onFocus={e => e.target.select()}/></label>}{grants.map(grant => <article className="workspace-row" key={grant.id}><div><strong>{grant.label}</strong><p>{grant.role.replace('_', ' ')}</p></div><span>{grant.revoked ? 'Revoked' : 'Active'}</span><button disabled={grant.revoked} onClick={() => { if (confirm(`Revoke access for ${grant.label}?`)) act(async () => { await api.request(`${path}/access/${grant.id}/revoke`, { method: 'POST' }); }); }}>Revoke access</button></article>)}{!grants.length && !loading && <p>No team access granted.</p>}</> : <p>Only the host can change recording settings or grant and revoke team access.</p>}</>}
    {view === 'gifts' && <div className="empty-state"><h3>Gifting is not enabled</h3><p>Payment collection and gift delivery are not integrated. No gifts or payments are being collected.</p></div>}
    </fieldset>
  </section>;
}
