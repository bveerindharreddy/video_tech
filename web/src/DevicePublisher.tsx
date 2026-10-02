import React from 'react';
import { Camera, Radio } from 'lucide-react';

type CameraSession = { mediaProvider?: string; eventId: string; title: string; state: string; label: string; iceServers: RTCIceServer[] };
export function DevicePublisher() {
  const [invite] = React.useState(() => new URLSearchParams(location.hash.slice(1)).get('invite') || '');
  const token = React.useRef(invite ? '' : sessionStorage.getItem('vivent:camera-session') || '');
  const [session, setSession] = React.useState<CameraSession | null>(null);
  const [name, setName] = React.useState(''); const [busy, setBusy] = React.useState(false); const [status, setStatus] = React.useState('Not connected');
  const [error, setError] = React.useState(''); const [streaming, setStreaming] = React.useState(false); const [facing, setFacing] = React.useState('environment'); const [bitrate, setBitrate] = React.useState<number | null>(null);
  const cloud = React.useRef<import('livekit-client').Room | null>(null);
  const video = React.useRef<HTMLVideoElement>(null); const media = React.useRef<MediaStream | null>(null); const peer = React.useRef<RTCPeerConnection | null>(null); const epoch = React.useRef(0);
  async function request<T>(path: string, body?: object): Promise<T> {
    const response = await fetch(`/api/v1/device/${path}`, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(token.current ? { Authorization: `Bearer ${token.current}` } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    const value = await response.json();
    if (!response.ok) { if ([401,403].includes(response.status)) { token.current = ''; sessionStorage.removeItem('vivent:camera-session'); stopLocal(); setSession(null); } throw new Error(value.error || 'Camera request failed'); }
    return value;
  }
  function stopLocal() { epoch.current++; const oldCloud = cloud.current; cloud.current = null; void oldCloud?.disconnect(); if (peer.current) { peer.current.onconnectionstatechange = null; peer.current.close(); peer.current = null; } media.current?.getTracks().forEach(track => track.stop()); media.current = null; if (video.current) video.current.srcObject = null; setStreaming(false); setBitrate(null); }
  async function stop() { stopLocal(); setStatus('Connected · camera stopped'); try { await request('stop', {}); } catch (cause) { setError(String(cause)); } }
  React.useEffect(() => {
    let closed = false; let timer: number; let failures = 0;
    async function heartbeat() {
      if (token.current) {
        try { const value = await request<CameraSession>('heartbeat', {}); if (!closed) { setSession(value); setStatus(current => current === 'Not connected' ? 'Connected · ready' : current); failures = 0; } }
        catch (cause) { if (!closed) { setError(cause instanceof Error ? cause.message : String(cause)); if (++failures >= 3) { stopLocal(); setStatus('Connection lost · reconnect before sending video'); } } }
      }
      if (!closed) timer = window.setTimeout(heartbeat, 10000);
    }
    heartbeat();
    return () => { closed = true; clearTimeout(timer); stopLocal(); };
  }, []);
  async function connect() {
    if (!window.isSecureContext) { setError('Open the Android app, choose Connect another camera, and paste this invitation. This browser needs HTTPS to use its camera.'); return; }
    setBusy(true); setError('');
    try {
      const result = await request<{ token: string }>('connect', { inviteToken: invite, deviceName: name || 'Browser camera' });
      token.current = result.token; sessionStorage.setItem('vivent:camera-session', result.token); history.replaceState(null, '', '/camera');
      setSession(await request<CameraSession>('session')); setStatus('Connected · ready');
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); }
  }
  async function publish() {
    if (!window.isSecureContext) { setError('Browser cameras require HTTPS. On Wi-Fi, use the Vivent mobile app with this invitation, or open the server through trusted HTTPS.'); return; }
    setBusy(true); setError(''); const version = epoch.current;
    try {
      const freshSession = await request<CameraSession>('session');
      if (version !== epoch.current) return;
      setSession(freshSession);
      if (freshSession.mediaProvider === 'livekit') {
        const { Room, RoomEvent, Track } = await import('livekit-client');
        const grant = await request<{ url: string; token: string }>('media-token', {});
        if (version !== epoch.current) return;
        const connection = new Room(); cloud.current = connection;
        connection.on(RoomEvent.Disconnected, () => { if (cloud.current === connection) { stopLocal(); setStatus('Camera disconnected'); setError('Connection ended. Check the event and start the camera again.'); } });
        await connection.connect(grant.url, grant.token, { autoSubscribe: false });
        await connection.localParticipant.setCameraEnabled(true, { facingMode: facing === 'user' ? 'user' : 'environment' });
        await connection.localParticipant.setMicrophoneEnabled(true);
        if (version !== epoch.current) { await connection.disconnect(); return; }
        const camera = connection.localParticipant.getTrackPublication(Track.Source.Camera)?.track;
        if (camera && video.current) { camera.attach(video.current); media.current = new MediaStream([camera.mediaStreamTrack]); }
        setStreaming(true); setStatus('Sending live video'); return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing === 'user' ? 'user' : 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: true });
      if (version !== epoch.current) { stream.getTracks().forEach(track => track.stop()); return; }
      media.current = stream; if (video.current) video.current.srcObject = stream;
      const connection = new RTCPeerConnection({ iceServers: freshSession.iceServers }); peer.current = connection;
      stream.getTracks().forEach(track => { connection.addTrack(track, stream); track.onended = () => { stop(); }; });
      connection.onconnectionstatechange = () => {
        if (connection.connectionState === 'connected') { setStreaming(true); setStatus('Sending live video'); }
        else if (['failed','disconnected'].includes(connection.connectionState)) { stopLocal(); setStatus('Camera disconnected'); setError('Connection lost. Check your internet connection and press Start camera to reconnect.'); }
      };
      await connection.setLocalDescription(await connection.createOffer());
      await new Promise<void>(resolve => { if (connection.iceGatheringState === 'complete') return resolve(); const timer = setTimeout(resolve, 5000); connection.addEventListener('icegatheringstatechange', () => { if (connection.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); } }); });
      if (version !== epoch.current) return;
      const answer = await request<{ sdp: string }>('offer', { sdp: connection.localDescription?.sdp });
      if (version !== epoch.current) return;
      await connection.setRemoteDescription({ type: 'answer', sdp: answer.sdp }); setStatus('Connecting video to the event…');
    } catch (cause) { stopLocal(); setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); }
  }
  React.useEffect(() => {
    if (!streaming) return;
    let previous: { bytes: number; time: number } | null = null;
    const timer = window.setInterval(async () => { const stats = await peer.current?.getStats().catch(() => null); stats?.forEach(row => { if (row.type === 'outbound-rtp' && row.kind === 'video') { if (previous) setBitrate(Math.round((row.bytesSent - previous.bytes) * 8 / (row.timestamp - previous.time))); previous = { bytes: row.bytesSent, time: row.timestamp }; } }); }, 2000);
    return () => clearInterval(timer);
  }, [streaming]);
  return <main className="camera-page"><div className="flow-brand"><span>V</span> Vivent <small>CAMERA</small></div><section className="panel camera-connect"><p className="eyebrow">A camera invitation from your host</p><h1>{session?.title || 'Connect this device'}</h1>{error && <p role="alert" className="connection-error">{error}</p>}{!session ? <><p>Each camera invitation connects one device to one feed. Keep this tab open while you broadcast.</p>{!window.isSecureContext && invite && <div className="network-note"><div><strong>Connect with the Android app on this Wi-Fi</strong><p>Download the app, choose “Connect another camera”, and paste this link. Browser cameras require HTTPS.</p><label className="field">Invitation for the mobile app<input readOnly value={location.href} onFocus={e => e.target.select()}/></label><a className="button-link" href="/downloads/app-release.apk">Download Android app</a></div></div>}{invite ? <form onSubmit={e => { e.preventDefault(); connect(); }}><label className="field">Device name<input required value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Priya’s phone" maxLength={120}/></label><button className="primary" disabled={busy || !window.isSecureContext}>Connect this device <Camera size={17}/></button></form> : <p>Open a new camera invitation from your host, or return to the tab where you connected this camera.</p>}</> : <><div className="camera-identity"><strong>{session.label}</strong><span>{session.eventId}</span></div><div className="camera-preview"><video ref={video} autoPlay muted playsInline/>{!media.current && <span><Camera size={36}/>Your camera preview appears here</span>}</div><div className="camera-status" role="status"><Radio size={17}/>{streaming ? 'Sending live video' : status}{bitrate !== null && ` · ${bitrate} kbps`}</div>{session.state === 'scheduled' && <p className="network-note">Connected to the event. Waiting for the host to start it.</p>}<label className="field">Camera<select disabled={busy || (!!peer.current || !!cloud.current)} value={facing} onChange={e => setFacing(e.target.value)}><option value="environment">Rear / main camera</option><option value="user">Front camera</option></select></label><div className="button-row"><button className="primary" disabled={busy || (!!peer.current || !!cloud.current) || session.state === 'scheduled'} onClick={publish}>{busy ? 'Connecting…' : 'Start camera'}</button><button disabled={!peer.current && !cloud.current} onClick={stop}>Stop camera</button></div><p>The host chooses the main program feed. Viewers can also see live cameras in the optional grid. Stopping this camera does not end the event.</p></>}</section><p className="flow-footer"><a href="/downloads/app-release.apk">Download the Android camera app</a><br/>On a public HTTPS server, each phone can use Wi-Fi, mobile data, or a hotspot. Keep this page open and the phone awake.</p></main>;
}
