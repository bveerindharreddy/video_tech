import React from "react";
import { Camera, CheckCircle2, Copy, Link, LogOut, Plus, RefreshCcw, UserCheck, Wifi } from "lucide-react";
import { EventRecord, Session, ViventApi } from "./api";

export type Snapshot = { event: EventRecord; sources: any[]; guests: any[]; grants: any[]; session: Session };

export function ControlPlanePanel({ onSnapshot }: { onSnapshot: (value: Snapshot | null) => void }) {
  const snapshotCallback = React.useRef(onSnapshot); snapshotCallback.current = onSnapshot;
  const generation = React.useRef(0);
  const [manageOpen, setManageOpen] = React.useState(false);
  const [events, setEvents] = React.useState<EventRecord[]>([]);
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

  async function login() { await act(async () => { api.setBaseUrl(baseUrl); const next = kind === "publisher" ? await api.publisher(credential) : await api.delegate(credential); setCredential(""); setSession(next); if (next.role === "host") setEvents((await api.request<{ events: EventRecord[] }>("/events/mine")).events); if (next.eventId) { setEventId(next.eventId); await load(next.eventId, next); } }); }
  async function load(id = eventId, activeSession = session) { if (!id.trim() || !activeSession) throw new Error("Enter an event ID and connect first"); const version = generation.current; const normalized = id.trim().toUpperCase(); const event = await api.request<EventRecord>(`/events/${normalized}`); let sources: any[] = [], guests: any[] = [], grants: any[] = [];
    if (activeSession.permissions.includes("manage_stream")) sources = (await api.request<any>(`/events/${normalized}/sources?credentials=true`)).sources || [];
    if (activeSession.permissions.includes("manage_guests")) guests = (await api.request<any>(`/events/${normalized}/guests`)).guests || [];
    if (activeSession.role === "host") grants = (await api.request<any>(`/events/${normalized}/access`)).access || [];
    const next = { event, sources, guests, grants, session: activeSession }; if (version !== generation.current) return; setSnapshot(next); snapshotCallback.current(next); setEventId(normalized); localStorage.setItem("vivent:eventId", normalized);
  }
  async function create() { await act(async () => { if (!session || session.role !== "host") throw new Error("Publisher/host login is required to create an event"); const event = await api.request<EventRecord>("/events", { method: "POST", body: JSON.stringify({ title, hostName, recordingEnabled: true, retentionDays: 30 }) }); setEventId(event.eventId); await load(event.eventId); setEvents((await api.request<{ events: EventRecord[] }>("/events/mine")).events); }); }
  async function addSource() { await act(async () => { await api.request(`/events/${snapshot!.event.eventId}/sources`, { method: "POST", body: JSON.stringify({ label: sourceLabel }) }); await load(snapshot!.event.eventId); }); }
  async function grant() { await act(async () => { const value = await api.request<any>(`/events/${snapshot!.event.eventId}/access`, { method: "POST", body: JSON.stringify({ label: memberLabel, role: memberRole }) }); setIssuedToken(value.accessToken); await load(snapshot!.event.eventId); }); }
  async function act(fn: () => Promise<void>) { setBusy(true); setError(""); try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } }
  function logout() { generation.current++; api.clear(); snapshotCallback.current(null); setCredential(""); setEvents([]); setSession(null); setSnapshot(null); setIssuedToken(""); }
  React.useEffect(() => {
    if (!snapshot || !session) return;
    let cancelled = false; let timer: number;
    const poll = async () => { try { await load(snapshot.event.eventId, session); } catch (cause) { if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause)); } if (!cancelled) timer = window.setTimeout(poll, 10000); };
    timer = window.setTimeout(poll, 10000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [snapshot?.event.eventId, session]);
  React.useEffect(() => { const expired = () => { logout(); setError("Session expired. Connect again to continue."); }; window.addEventListener("vivent:session-expired", expired); return () => window.removeEventListener("vivent:session-expired", expired); }, []);
  const mediaHost = snapshot?.sources[0]?.ingest?.rtmp?.url;
  const networkHost = mediaHost ? new URL(mediaHost).hostname : "";
  const shareOrigin = ["localhost", "127.0.0.1"].includes(location.hostname) && networkHost && !["localhost", "127.0.0.1"].includes(networkHost)
    ? `${location.protocol}//${networkHost}:${location.port || 3000}` : location.origin;
  const shareUrl = eventId ? `${shareOrigin}/watch.html?event=${encodeURIComponent(snapshot?.event.eventId || eventId)}` : "";
  return <section className="panel backend-panel" aria-label="Connect Vivent web and mobile"><div className="section-title"><div><p className="eyebrow">Step 1 · Connect your event</p><h2>One event, every device</h2><p>Use the same event ID on this website and the mobile app. Hosts can invite co-hosts and add camera feeds here.</p></div>{session ? <button disabled={busy} onClick={logout}><LogOut size={15}/> Disconnect</button> : <span className="small-chip"><Wifi size={14}/> Connection required</span>}</div>
    {!session ? <><div className="connect-grid"><label className="field"><span>Connect as</span><select value={kind} onChange={e=>setKind(e.target.value as "publisher" | "delegate")}><option value="publisher">Event host</option><option value="delegate">Co-host or operator</option></select></label><label className="field"><span>{kind === "publisher" ? "Publisher API key" : "Event access token"}</span><input type="password" autoComplete="off" value={credential} onChange={e=>setCredential(e.target.value)} placeholder={kind === "publisher" ? "Enter your host key" : "Token shared by the host"}/></label><button className="primary" onClick={login} disabled={busy || !credential.trim()}><Link size={15}/> {busy ? "Connecting…" : "Connect"}</button></div><details className="advanced-connection"><summary>Using a different server?</summary><label className="field"><span>Server URL</span><input value={baseUrl} onChange={e=>setBaseUrl(e.target.value)} placeholder="Leave blank for this server"/></label></details></> : <><div className="connection-ok"><CheckCircle2 size={17}/><strong>{session.label}</strong><span>{session.role.replace("_", " ")}</span><span>{session.permissions.join(" · ")}</span></div>
      {snapshot && <div className="linked-event"><div><strong>{snapshot.event.title}</strong><span>{snapshot.event.eventId} · {snapshot.event.state} · {snapshot.event.viewers || 0} viewers</span></div><button onClick={()=>act(()=>navigator.clipboard.writeText(shareUrl))}><Copy size={15}/> Copy viewer link</button><button aria-expanded={manageOpen} onClick={() => setManageOpen(!manageOpen)}>{manageOpen ? "Close event setup" : "Event setup & team"}</button></div>}
      <div hidden={!!snapshot && !manageOpen}><div className="connect-grid">{events.length > 0 && <label className="field"><span>Your events</span><select value={events.some(e => e.eventId === eventId) ? eventId : ""} onChange={e => { setEventId(e.target.value); generation.current++; setSnapshot(null); snapshotCallback.current(null); act(() => load(e.target.value)); }}><option value="" disabled>Select an event</option>{events.map(e => <option key={e.eventId} value={e.eventId}>{e.title} · {e.state}</option>)}</select></label>}<label className="field"><span>Event ID</span><input value={eventId} onChange={e=>setEventId(e.target.value)}/></label><button onClick={()=>{ generation.current++; setSnapshot(null); snapshotCallback.current(null); act(()=>load()); }} disabled={busy}><RefreshCcw size={15}/> Load event</button>{session.role === "host" && <><label className="field"><span>New event title</span><input value={title} onChange={e=>setTitle(e.target.value)}/></label><label className="field"><span>Host name</span><input value={hostName} onChange={e=>setHostName(e.target.value)}/></label><button className="primary" onClick={create} disabled={busy}><Plus size={15}/> Create event</button></>}</div>
      {snapshot && <>
        {session.permissions.includes("manage_stream") && <div className="connect-grid"><label className="field"><span>New camera/source</span><input value={sourceLabel} onChange={e=>setSourceLabel(e.target.value)}/></label><button onClick={addSource} disabled={busy}><Camera size={15}/> Add source</button><span>{snapshot.sources.length} connected source(s)</span></div>}
        {session.role === "host" && <div className="connect-grid"><label className="field"><span>Family/member name</span><input value={memberLabel} onChange={e=>setMemberLabel(e.target.value)}/></label><label className="field"><span>Role</span><select aria-label="Role" value={memberRole} onChange={e=>setMemberRole(e.target.value)}><option value="co_host">Co-host</option><option value="operator">Camera operator</option><option value="moderator">Moderator</option><option value="photographer">Photographer</option></select></label><button onClick={grant} disabled={busy}><UserCheck size={15}/> Grant access</button><span>{snapshot.grants.length} member grant(s)</span></div>}
        {issuedToken && <div className="issued-token"><strong>Copy this access token now (shown once):</strong><code>{issuedToken}</code><button onClick={()=>act(()=>navigator.clipboard.writeText(issuedToken))}><Copy size={15}/> Copy</button></div>}</>}
    </div></>}{error && <p className="connection-error" role="alert">{error}</p>}</section>;
}
