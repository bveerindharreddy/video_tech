import React from "react";
import { Camera, CheckCircle2, Copy, Link, LogOut, Plus, RefreshCcw, UserCheck, Wifi } from "lucide-react";
import { EventRecord, Session, ViventApi } from "./api";

export type Snapshot = { event: EventRecord; sources: any[]; guests: any[]; grants: any[]; session: Session };

export function ControlPlanePanel({ onSnapshot }: { onSnapshot: (value: Snapshot) => void }) {
  const api = React.useMemo(() => new ViventApi(), []);
  const [baseUrl, setBaseUrl] = React.useState(api.baseUrl);
  const [credential, setCredential] = React.useState("");
  const [kind, setKind] = React.useState<"publisher" | "delegate">("publisher");
  const [session, setSession] = React.useState<Session | null>(null);
  const [eventId, setEventId] = React.useState(localStorage.getItem("vivent:eventId") || "");
  const [title, setTitle] = React.useState(""); const [hostName, setHostName] = React.useState("");
  const [sourceLabel, setSourceLabel] = React.useState("Mobile camera");
  const [memberLabel, setMemberLabel] = React.useState(""); const [memberRole, setMemberRole] = React.useState("co_host");
  const [snapshot, setSnapshot] = React.useState<Snapshot | null>(null);
  const [error, setError] = React.useState(""); const [busy, setBusy] = React.useState(false); const [issuedToken, setIssuedToken] = React.useState("");

  async function login() { await act(async () => { api.setBaseUrl(baseUrl); const next = kind === "publisher" ? await api.publisher(credential) : await api.delegate(credential); setSession(next); if (next.eventId) { setEventId(next.eventId); await load(next.eventId, next); } }); }
  async function load(id = eventId, activeSession = session) { if (!id.trim() || !activeSession) throw new Error("Enter an event ID and connect first"); const normalized = id.trim().toUpperCase(); const event = await api.request<EventRecord>(`/events/${normalized}`); let sources: any[] = [], guests: any[] = [], grants: any[] = [];
    if (activeSession.permissions.includes("manage_stream")) sources = (await api.request<any>(`/events/${normalized}/sources?credentials=true`)).sources || [];
    if (activeSession.permissions.includes("manage_guests")) guests = (await api.request<any>(`/events/${normalized}/guests`)).guests || [];
    if (activeSession.role === "host") grants = (await api.request<any>(`/events/${normalized}/access`)).grants || [];
    const next = { event, sources, guests, grants, session: activeSession }; setSnapshot(next); onSnapshot(next); setEventId(normalized); localStorage.setItem("vivent:eventId", normalized);
  }
  async function create() { await act(async () => { if (!session || session.role !== "host") throw new Error("Publisher/host login is required to create an event"); const event = await api.request<EventRecord>("/events", { method: "POST", body: JSON.stringify({ title, hostName, recordingEnabled: true, retentionDays: 30 }) }); setEventId(event.eventId); await load(event.eventId); }); }
  async function addSource() { await act(async () => { await api.request(`/events/${eventId}/sources`, { method: "POST", body: JSON.stringify({ label: sourceLabel }) }); await load(); }); }
  async function grant() { await act(async () => { const value = await api.request<any>(`/events/${eventId}/access`, { method: "POST", body: JSON.stringify({ label: memberLabel, role: memberRole }) }); setIssuedToken(value.accessToken); await load(); }); }
  async function act(fn: () => Promise<void>) { setBusy(true); setError(""); try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } }
  function logout() { api.clear(); setSession(null); setSnapshot(null); setIssuedToken(""); }
  const shareUrl = eventId ? `${location.origin}/watch.html?event=${encodeURIComponent(eventId)}` : "";
  return <section className="panel backend-panel"><div className="section-title"><div><p className="eyebrow">Shared control plane</p><h2>Web + mobile connection</h2><p>One event ID connects hosts, delegated family/operators, mobile cameras and viewers.</p></div>{session ? <button onClick={logout}><LogOut size={15}/> Disconnect</button> : <span className="small-chip"><Wifi size={14}/> Not connected</span>}</div>
    {!session ? <div className="connect-grid"><label className="field"><span>Server URL</span><input value={baseUrl} onChange={e=>setBaseUrl(e.target.value)} placeholder="blank = this server"/></label><label className="field"><span>Credential type</span><select value={kind} onChange={e=>setKind(e.target.value as any)}><option value="publisher">Publisher / host</option><option value="delegate">Co-host / operator token</option></select></label><label className="field"><span>{kind === "publisher" ? "Publisher API key" : "Access token"}</span><input type="password" value={credential} onChange={e=>setCredential(e.target.value)}/></label><button className="primary" onClick={login} disabled={busy}><Link size={15}/> Connect</button></div> : <><div className="connection-ok"><CheckCircle2 size={17}/><strong>{session.label}</strong><span>{session.role.replace("_", " ")}</span><span>{session.permissions.join(" · ")}</span></div>
      <div className="connect-grid"><label className="field"><span>Event ID</span><input value={eventId} onChange={e=>setEventId(e.target.value)}/></label><button onClick={()=>act(()=>load())} disabled={busy}><RefreshCcw size={15}/> Load event</button>{session.role === "host" && <><label className="field"><span>New event title</span><input value={title} onChange={e=>setTitle(e.target.value)}/></label><label className="field"><span>Host name</span><input value={hostName} onChange={e=>setHostName(e.target.value)}/></label><button className="primary" onClick={create} disabled={busy}><Plus size={15}/> Create event</button></>}</div>
      {snapshot && <><div className="linked-event"><div><strong>{snapshot.event.title}</strong><span>{snapshot.event.eventId} · {snapshot.event.state} · {snapshot.event.viewers || 0} viewers</span></div><button onClick={()=>navigator.clipboard.writeText(shareUrl)}><Copy size={15}/> Copy viewer link</button></div>
        {session.permissions.includes("manage_stream") && <div className="connect-grid"><label className="field"><span>New camera/source</span><input value={sourceLabel} onChange={e=>setSourceLabel(e.target.value)}/></label><button onClick={addSource} disabled={busy}><Camera size={15}/> Add source</button><span>{snapshot.sources.length} connected source(s)</span></div>}
        {session.role === "host" && <div className="connect-grid"><label className="field"><span>Family/member name</span><input value={memberLabel} onChange={e=>setMemberLabel(e.target.value)}/></label><label className="field"><span>Role</span><select value={memberRole} onChange={e=>setMemberRole(e.target.value)}><option value="co_host">Co-host</option><option value="operator">Camera operator</option><option value="moderator">Moderator</option><option value="photographer">Photographer</option></select></label><button onClick={grant} disabled={busy}><UserCheck size={15}/> Grant access</button><span>{snapshot.grants.length} member grant(s)</span></div>}
        {issuedToken && <div className="issued-token"><strong>Copy this access token now (shown once):</strong><code>{issuedToken}</code><button onClick={()=>navigator.clipboard.writeText(issuedToken)}><Copy size={15}/> Copy</button></div>}</>}
    </>}{error && <p className="connection-error">{error}</p>}</section>;
}
