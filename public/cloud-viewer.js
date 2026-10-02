// Optional LiveKit renderer. One subscription connection per viewer, with the
// host's selected program audio and muted camera-grid previews.
window.ViventCloudViewer = class {
  constructor(player, grid) {
    this.player = player; this.grid = grid; this.tiles = new Map();
    this.audio = document.createElement('audio'); this.audio.autoplay = true; this.audio.muted = true;
    player.parentElement.append(this.audio);
    this.onVolume = () => { this.audio.muted = player.muted; this.audio.volume = player.volume; };
    player.addEventListener('volumechange', this.onVolume);
    this.room = new LivekitClient.Room({ adaptiveStream: true });
    this.room.on(LivekitClient.RoomEvent.Disconnected, () => { if (!this.closed) this.failed = true; });
    for (const event of [LivekitClient.RoomEvent.TrackSubscribed, LivekitClient.RoomEvent.TrackUnsubscribed, LivekitClient.RoomEvent.ParticipantDisconnected]) this.room.on(event, () => this.draw());
  }
  async connect(eventId) {
    const response = await fetch(`/api/v1/events/${encodeURIComponent(eventId)}/media-token`, { method: 'POST' });
    const grant = await response.json(); if (!response.ok) throw Error(grant.error || 'Cannot connect to the event');
    if (this.closed) return;
    await this.room.connect(grant.url, grant.token);
    if (this.closed) await this.room.disconnect();
  }
  render(views, program, gridEnabled) { this.views = views; this.program = String(program); this.gridEnabled = gridEnabled; this.draw(); }
  draw() {
    if (this.closed) return;
    const participant = this.room.remoteParticipants.get(`camera-${this.program}`);
    const video = participant?.getTrackPublication(LivekitClient.Track.Source.Camera)?.track;
    const audio = participant?.getTrackPublication(LivekitClient.Track.Source.Microphone)?.track;
    if (this.videoTrack !== video) { this.videoTrack?.detach(this.player); this.videoTrack = video; if (video) { video.attach(this.player); this.player.play().catch(() => {}); } else this.player.srcObject = null; }
    if (this.audioTrack !== audio) { this.audioTrack?.detach(this.audio); this.audioTrack = audio; audio?.attach(this.audio); this.onVolume(); this.audio.play().catch(() => {}); }
    const views = this.gridEnabled ? (this.views || []).filter(view => view.live) : [];
    for (const [id, tile] of this.tiles) if (!views.some(view => String(view.id) === id)) { tile.track?.detach(tile.video); tile.card.remove(); this.tiles.delete(id); }
    for (const view of views) {
      const id = String(view.id); let tile = this.tiles.get(id);
      if (!tile) {
        const card = document.createElement('figure'); card.className = 'grid-camera';
        const player = document.createElement('video'); player.muted = true; player.autoplay = true; player.playsInline = true; player.controls = true;
        const label = document.createElement('figcaption'); card.append(player,label); this.grid.append(card);
        tile = { card, video: player, label, track: null }; this.tiles.set(id,tile);
      }
      tile.label.textContent = view.label + (id === this.program ? ' · ON AIR' : '');
      const track = this.room.remoteParticipants.get(`camera-${id}`)?.getTrackPublication(LivekitClient.Track.Source.Camera)?.track;
      if (tile.track !== track) { tile.track?.detach(tile.video); tile.track = track; track?.attach(tile.video); tile.video.play().catch(() => {}); }
    }
  }
  close() {
    this.closed = true; this.videoTrack?.detach(this.player); this.audioTrack?.detach(this.audio);
    for (const tile of this.tiles.values()) { tile.track?.detach(tile.video); tile.card.remove(); }
    this.tiles.clear(); this.audio.remove(); this.player.removeEventListener('volumechange', this.onVolume); void this.room.disconnect();
  }
};
