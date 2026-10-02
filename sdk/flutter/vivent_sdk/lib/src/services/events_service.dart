import '../http_client.dart';
import '../models/models.dart';

/// Event lifecycle, search, join/leave, playback refresh, camera feeds, and
/// delegated access — everything under `/events` in docs/API.md.
class EventsService {
  final ViventHttpClient _http;
  EventsService(this._http);

  /// `POST /events` — host only. Called when the invitation is created,
  /// long before the celebration. Returns the event with its `streamKey`,
  /// [ViventEvent.ingest] and [ViventEvent.playback].
  Future<ViventEvent> create({
    required String title,
    required String hostName,
    String? description,
    DateTime? scheduledFor,
    bool? recordingEnabled,
    int? retentionDays,
  }) async {
    final res = await _http.post('/events', body: {
      'title': title,
      'hostName': hostName,
      if (description != null) 'description': description,
      if (scheduledFor != null) 'scheduledFor': scheduledFor.toIso8601String(),
      if (recordingEnabled != null) 'recordingEnabled': recordingEnabled,
      if (retentionDays != null) 'retentionDays': retentionDays,
    });
    return ViventEvent.fromJson(res as Map<String, dynamic>);
  }

  Future<List<ViventEvent>> mine() async {
    final result = await _http.get('/events/mine');
    return (result['events'] as List)
        .map((row) => ViventEvent.fromJson(Map<String, dynamic>.from(row)))
        .toList();
  }

  /// `GET /events?q=&limit=` — public, powers the event search box. An exact
  /// Event ID match sorts first. With no [q], returns upcoming and live
  /// events.
  Future<List<ViventEvent>> search({String? q, int? limit}) async {
    final res = await _http.get('/events', query: {'q': q, 'limit': limit});
    return ((res as Map<String, dynamic>)['events'] as List)
        .map((e) => ViventEvent.fromJson(e))
        .toList();
  }

  /// `GET /events/:eventId` — public. State and current viewer count; never
  /// the stream key. This is what a waiting guest polls until `state` is
  /// live.
  Future<ViventEvent> get(String eventId) async {
    final res = await _http.get('/events/$eventId');
    return ViventEvent.fromJson(res as Map<String, dynamic>);
  }

  /// `GET /events/:eventId/credentials` — host, or delegate with
  /// `manage_stream`. The stream key plus every camera feed's endpoints:
  /// what a cameraman's app needs to configure an encoder.
  Future<ViventEvent> credentials(String eventId) async {
    final res = await _http.get('/events/$eventId/credentials');
    return ViventEvent.fromJson(res as Map<String, dynamic>);
  }

  /// `POST /events/:eventId/start` — the "Start Event" button. Arms the
  /// event and returns ingest endpoints; the media server's on_publish hook
  /// is what actually flips it to live. Idempotent, so a retry after a lost
  /// response is safe.
  Future<ViventEvent> start(String eventId) async {
    final res = await _http.post('/events/$eventId/start');
    return ViventEvent.fromJson(res as Map<String, dynamic>);
  }

  /// `POST /events/:eventId/end` — ends the event for good.
  Future<ViventEvent> end(String eventId) async {
    final res = await _http.post('/events/$eventId/end');
    return ViventEvent.fromJson(res as Map<String, dynamic>);
  }

  /// `POST /events/:eventId/webrtc/offer` — publish the phone's own camera
  /// over WebRTC. Send the local SDP offer; the answer comes back from the
  /// media server through this authenticated proxy (the app never talks to
  /// the media server's API directly). Requires `manage_stream`.
  ///
  /// Returns `(sdp, sessionId)`. Wire it to a `RTCPeerConnection` from
  /// `flutter_webrtc` — see the README's "publishing from the phone".
  Future<({String sdp, String? sessionId})> webrtcOffer(
      String eventId, String sdp) async {
    final res =
        await _http.post('/events/$eventId/webrtc/offer', body: {'sdp': sdp});
    final map = res as Map<String, dynamic>;
    return (sdp: map['sdp'] as String, sessionId: map['sessionId'] as String?);
  }

  /// Publishes this device to a named camera feed instead of the primary one.
  /// Multiple phones must each use a different [sourceId].
  Future<({String sdp, String? sessionId})> sourceWebrtcOffer(
    String eventId,
    int sourceId,
    String sdp,
  ) async {
    final res = await _http.post(
        '/events/$eventId/sources/$sourceId/webrtc/offer',
        body: {'sdp': sdp});
    final map = res as Map<String, dynamic>;
    return (sdp: map['sdp'] as String, sessionId: map['sessionId'] as String?);
  }

  /// `POST /events/:eventId/join` — "Join Celebration". Pass a previously
  /// issued [viewerId] on reconnect so the same guest is not counted twice.
  /// [ViventJoinResult.playback] is null until the host starts — poll [get]
  /// and rejoin, or let `ViventPlayer` handle the wait.
  Future<ViventJoinResult> join(String eventId, {String? viewerId}) async {
    final res = await _http.post('/events/$eventId/join', body: {
      if (viewerId != null) 'viewerId': viewerId,
    });
    return ViventJoinResult.fromJson(res as Map<String, dynamic>);
  }

  /// `POST /events/:eventId/leave` — decrements concurrency. Call it from
  /// `dispose()` and from `AppLifecycleState.detached`; a viewer who never
  /// leaves inflates the host's live count until the event ends.
  Future<void> leave(String eventId, String viewerId) =>
      _http.post('/events/$eventId/leave', body: {'viewerId': viewerId});

  /// `GET /events/:eventId/playback` — fresh signed URLs, so a long
  /// celebration outlives its CDN token without rejoining. 409 while the
  /// event is not live.
  Future<ViventPlaybackRefresh> playback(String eventId) async {
    final res = await _http.get('/events/$eventId/playback');
    return ViventPlaybackRefresh.fromJson(res as Map<String, dynamic>);
  }

  /// Public live camera list and the host-selected audience source.
  Future<ViventProgramViews> views(String eventId) async {
    final res = await _http.get('/events/$eventId/views');
    return ViventProgramViews.fromJson(res as Map<String, dynamic>);
  }

  /// Put a currently live camera on air for all guests.
  Future<void> selectProgram(String eventId, int sourceId) async {
    await _http.put('/events/$eventId/program', body: {'sourceId': sourceId});
  }

  /// `PATCH /events/:eventId/recording` — host only. Toggle recording and
  /// set how long the recording is kept (1–365 days).
  Future<ViventEvent> setRecording(
    String eventId, {
    bool? recordingEnabled,
    int? retentionDays,
  }) async {
    final res = await _http.patch('/events/$eventId/recording', body: {
      if (recordingEnabled != null) 'recordingEnabled': recordingEnabled,
      if (retentionDays != null) 'retentionDays': retentionDays,
    });
    return ViventEvent.fromJson(res as Map<String, dynamic>);
  }

  // ---- Camera feeds -------------------------------------------------------

  /// `POST /events/:eventId/sources` — add a camera (Stage, Bride, Groom,
  /// Entrance…). Returns the feed with its own stream key and endpoints.
  /// Requires `manage_stream`.
  Future<ViventSource> addSource(String eventId,
      {required String label}) async {
    final res =
        await _http.post('/events/$eventId/sources', body: {'label': label});
    return ViventSource.fromJson(res as Map<String, dynamic>);
  }

  /// `GET /events/:eventId/sources` — every feed with live status. Pass
  /// [withCredentials] to also get keys and ingest endpoints. This is what a
  /// switcher UI polls.
  Future<ViventSourceList> sources(String eventId,
      {bool withCredentials = false}) async {
    final res = await _http.get('/events/$eventId/sources', query: {
      if (withCredentials) 'credentials': 'true',
    });
    return ViventSourceList.fromJson(res as Map<String, dynamic>);
  }

  /// `PATCH /events/:eventId/sources/:sourceId` — rename. Safe mid-event:
  /// ingest names are random suffixes, never derived from the label, so an
  /// already-configured encoder keeps working.
  Future<ViventSource> renameSource(String eventId, int sourceId,
      {required String label}) async {
    final res = await _http
        .patch('/events/$eventId/sources/$sourceId', body: {'label': label});
    return ViventSource.fromJson(res as Map<String, dynamic>);
  }

  /// `DELETE /events/:eventId/sources/:sourceId` — retires a camera; its key
  /// stops authorizing ingest immediately. The primary feed cannot be
  /// removed (409).
  Future<void> removeSource(String eventId, int sourceId) =>
      _http.delete('/events/$eventId/sources/$sourceId');

  // ---- Delegated access ---------------------------------------------------

  /// `POST /events/:eventId/access` — host only. The returned
  /// [ViventAccessGrant.accessToken] is disclosed **exactly once**: hand it
  /// to the delegate immediately (they exchange it via
  /// `AuthService.signInWithAccessToken`). A lost token is replaced by
  /// granting again.
  Future<ViventAccessGrant> grantAccess(
    String eventId, {
    required ViventRole role,
    required String label,
  }) async {
    final res = await _http.post('/events/$eventId/access', body: {
      'role': role.wire,
      'label': label,
    });
    return ViventAccessGrant.fromJson(res as Map<String, dynamic>);
  }

  /// `GET /events/:eventId/access` — host only. Never re-discloses tokens.
  Future<List<ViventAccessGrant>> listAccess(String eventId) async {
    final res = await _http.get('/events/$eventId/access');
    return ((res as Map<String, dynamic>)['access'] as List)
        .map((e) => ViventAccessGrant.fromJson(e))
        .toList();
  }

  /// `POST /events/:eventId/access/:grantId/revoke` — host only. Immediate:
  /// the delegate's existing JWT stops working on their next request.
  Future<ViventAccessGrant> revokeAccess(String eventId, int grantId,
      {String? reason}) async {
    final res =
        await _http.post('/events/$eventId/access/$grantId/revoke', body: {
      if (reason != null) 'reason': reason,
    });
    return ViventAccessGrant.fromJson(res as Map<String, dynamic>);
  }
}
