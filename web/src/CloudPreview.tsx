import React from 'react';
import { Room, RoomEvent, Track } from 'livekit-client';
const CloudContext = React.createContext<{ room: Room | null; revision: number }>({ room: null, revision: 0 });
export function CloudProvider({ eventId, enabled, children }: { eventId: string; enabled: boolean; children: React.ReactNode }) {
 const [room, setRoom] = React.useState<Room | null>(null); const [revision, update] = React.useReducer(n => n + 1, 0); const [error, setError] = React.useState('');
 React.useEffect(() => {
  setError('');
  if (!enabled) return;
  const connection = new Room({ adaptiveStream: true }); let closed = false;
  for (const event of [RoomEvent.TrackSubscribed, RoomEvent.TrackUnsubscribed, RoomEvent.ParticipantDisconnected]) connection.on(event, update);
  (async () => {
   const response = await fetch(`/api/v1/events/${eventId}/media-token`, { method: 'POST' }); const grant = await response.json(); if (!response.ok) throw Error(grant.error);
   if (closed) return; await connection.connect(grant.url, grant.token);
   if (closed) { await connection.disconnect(); return; } setRoom(connection);
  })().catch(e => { if (!closed) setError(e.message); });
  return () => { closed = true; void connection.disconnect(); setRoom(null); };
 }, [eventId, enabled]);
 return <CloudContext.Provider value={{ room, revision }}>{error && <p role="alert" className="connection-error">Cloud previews: {error}</p>}{children}</CloudContext.Provider>;
}
export function CloudPreview({ sourceId, label }: { sourceId: string | number; label: string }) {
 const { room, revision } = React.useContext(CloudContext); const ref = React.useRef<HTMLVideoElement>(null);
 React.useEffect(() => {
  const player = ref.current; const track = room?.remoteParticipants.get(`camera-${sourceId}`)?.getTrackPublication(Track.Source.Camera)?.track;
  if (!player || !track) return; track.attach(player); return () => { track.detach(player); player.srcObject = null; };
 }, [room, revision, sourceId]);
 return <div className="feed-preview"><video ref={ref} autoPlay muted playsInline controls aria-label={label}/></div>;
}
