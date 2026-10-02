// Models mirror the exact JSON the control plane emits (see src/routes/*.js
// and docs/API.md). Unknown/absent fields decode to null rather than throwing,
// so an older app build keeps working against a newer server.

DateTime? _date(dynamic v) =>
    v == null ? null : DateTime.tryParse(v.toString());

/// Postgres returns every BIGSERIAL id as a JSON *string* (node-postgres does
/// not narrow int8 to a JS number, since it does not always fit one), while
/// counts computed in JavaScript arrive as numbers. Parse both rather than
/// casting, so an id is an int on either side of that line.
int _int(dynamic v, [int fallback = 0]) {
  if (v is int) return v;
  if (v is num) return v.toInt();
  if (v is String) return int.tryParse(v) ?? fallback;
  return fallback;
}

int? _intOrNull(dynamic v) => v == null ? null : _int(v);

/// One protocol's ingest endpoint. `combined` is the single-field form for
/// encoders without a separate stream-key input; `streamId` and `latencyMs`
/// are the SRT-only fields.
class ViventIngestEndpoint {
  final String url;
  final String? streamKey;
  final String? combined;
  final String? streamId;
  final int? latencyMs;

  ViventIngestEndpoint({
    required this.url,
    this.streamKey,
    this.combined,
    this.streamId,
    this.latencyMs,
  });

  factory ViventIngestEndpoint.fromJson(Map<String, dynamic> json) =>
      ViventIngestEndpoint(
        url: json['url'] as String? ?? '',
        streamKey: json['streamKey'] as String?,
        combined: json['combined'] as String?,
        streamId: json['streamId'] as String?,
        latencyMs: _intOrNull(json['latencyMs']),
      );
}

/// Ingest endpoints for one camera feed, in every protocol the media server
/// accepts. Point an RTMP publisher at [rtmp] (or [rtmps] for TLS); hardware
/// encoders on flaky uplinks use [srt].
class ViventIngest {
  final ViventIngestEndpoint? rtmp;
  final ViventIngestEndpoint? rtmps;
  final ViventIngestEndpoint? srt;

  ViventIngest({this.rtmp, this.rtmps, this.srt});

  factory ViventIngest.fromJson(Map<String, dynamic> json) => ViventIngest(
        rtmp: json['rtmp'] != null
            ? ViventIngestEndpoint.fromJson(json['rtmp'])
            : null,
        rtmps: json['rtmps'] != null
            ? ViventIngestEndpoint.fromJson(json['rtmps'])
            : null,
        srt: json['srt'] != null
            ? ViventIngestEndpoint.fromJson(json['srt'])
            : null,
      );
}

/// Signed playback URLs. [hls] is the one a Flutter player consumes; its CDN
/// token expires at [hlsExpiresAt], after which the client must refresh via
/// `EventsService.playback` — `ViventPlayer` does this automatically.
class ViventPlayback {
  final String? hls;
  final DateTime? hlsExpiresAt;
  final String? flv;
  final String? webrtc;

  ViventPlayback({this.hls, this.hlsExpiresAt, this.flv, this.webrtc});

  factory ViventPlayback.fromJson(Map<String, dynamic> json) => ViventPlayback(
        hls: json['hls'] as String?,
        hlsExpiresAt: _date(json['hlsExpiresAt']),
        flv: json['flv'] as String?,
        webrtc: json['webrtc'] as String?,
      );
}

/// One camera feed on an event. Every event has exactly one [isPrimary] feed
/// whose `ingestName` is the Event ID — that is the feed guests watch.
class ViventSource {
  final int id;
  final String label;
  final String ingestName;
  final bool isPrimary;
  final bool live;
  final DateTime? createdAt;
  final DateTime? lastLiveAt;
  final String? streamKey;
  final ViventIngest? ingest;

  ViventSource({
    required this.id,
    required this.label,
    required this.ingestName,
    required this.isPrimary,
    required this.live,
    this.createdAt,
    this.lastLiveAt,
    this.streamKey,
    this.ingest,
  });

  factory ViventSource.fromJson(Map<String, dynamic> json) => ViventSource(
        id: _int(json['id']),
        label: json['label'] as String? ?? '',
        ingestName: json['ingestName'] as String? ?? '',
        isPrimary: json['isPrimary'] as bool? ?? false,
        live: json['live'] as bool? ?? false,
        createdAt: _date(json['createdAt']),
        lastLiveAt: _date(json['lastLiveAt']),
        streamKey: json['streamKey'] as String?,
        ingest: json['ingest'] != null
            ? ViventIngest.fromJson(json['ingest'])
            : null,
      );
}

/// The feed list a switcher UI polls.
class ViventSourceList {
  final List<ViventSource> sources;
  final int liveCount;

  ViventSourceList({required this.sources, required this.liveCount});

  factory ViventSourceList.fromJson(Map<String, dynamic> json) =>
      ViventSourceList(
        sources: (json['sources'] as List? ?? [])
            .map((e) => ViventSource.fromJson(e))
            .toList(),
        liveCount: _int(json['liveCount']),
      );
}

class ViventProgramViews {
  final int? programSourceId;
  final ViventPlayback? playback;

  ViventProgramViews({required this.programSourceId, required this.playback});

  factory ViventProgramViews.fromJson(Map<String, dynamic> json) {
    final id = json['programSourceId'];
    final views = json['views'] as List? ?? [];
    final selected = views.cast<Map<String, dynamic>>().where((view) =>
        id != null && _int(view['id']) == _int(id) && view['live'] == true);
    final source = selected.isEmpty ? null : selected.first;
    return ViventProgramViews(
      programSourceId: id == null ? null : _int(id),
      playback: source?['playback'] == null
          ? null
          : ViventPlayback.fromJson(
              source!['playback'] as Map<String, dynamic>),
    );
  }
}

/// `scheduled → starting → live → ended`. `starting` means armed but not yet
/// receiving frames — an encoder dropout returns a live event to `starting`
/// so a reconnect resumes it.
enum ViventEventState {
  scheduled,
  starting,
  live,
  ended;

  static ViventEventState parse(String? s) => switch (s) {
        'starting' => ViventEventState.starting,
        'live' => ViventEventState.live,
        'ended' => ViventEventState.ended,
        _ => ViventEventState.scheduled,
      };

  bool get isLive => this == ViventEventState.live;
  bool get isOver => this == ViventEventState.ended;
}

/// An event. [streamKey] and [ingest] are populated only by `create`,
/// `start`, and `credentials`; the public routes never disclose them.
class ViventEvent {
  final String eventId;
  final String? eventUuid;
  final String title;
  final String hostName;
  final String? description;
  final DateTime? scheduledFor;
  final ViventEventState state;
  final DateTime? createdAt;
  final DateTime? startedAt;
  final DateTime? endedAt;
  final bool recordingEnabled;
  final int? retentionDays;

  /// Present on public reads (`get`, `join`) — current concurrent viewers.
  final int? viewers;

  final String? streamKey;
  final ViventIngest? ingest;
  final ViventPlayback? playback;

  /// Only on `credentials` — every camera feed with its own endpoints.
  final List<ViventSource>? sources;

  final Map<String, dynamic> raw;

  ViventEvent({
    required this.eventId,
    this.eventUuid,
    required this.title,
    required this.hostName,
    this.description,
    this.scheduledFor,
    required this.state,
    this.createdAt,
    this.startedAt,
    this.endedAt,
    this.recordingEnabled = false,
    this.retentionDays,
    this.viewers,
    this.streamKey,
    this.ingest,
    this.playback,
    this.sources,
    this.raw = const {},
  });

  factory ViventEvent.fromJson(Map<String, dynamic> json) => ViventEvent(
        eventId: json['eventId'] as String,
        eventUuid: json['eventUuid'] as String?,
        title: json['title'] as String? ?? '',
        hostName: json['hostName'] as String? ?? '',
        description: json['description'] as String?,
        scheduledFor: _date(json['scheduledFor']),
        state: ViventEventState.parse(json['state'] as String?),
        createdAt: _date(json['createdAt']),
        startedAt: _date(json['startedAt']),
        endedAt: _date(json['endedAt']),
        recordingEnabled: json['recordingEnabled'] as bool? ?? false,
        retentionDays: _intOrNull(json['retentionDays']),
        viewers: _intOrNull(json['viewers']),
        streamKey: json['streamKey'] as String?,
        ingest: json['ingest'] != null
            ? ViventIngest.fromJson(json['ingest'])
            : null,
        playback: json['playback'] != null
            ? ViventPlayback.fromJson(json['playback'])
            : null,
        sources: (json['sources'] as List?)
            ?.map((e) => ViventSource.fromJson(e))
            .toList(),
        raw: json,
      );
}

/// `POST /events/:id/join`. [playback] is null until the host starts the
/// stream — guests routinely open the invitation early.
class ViventJoinResult {
  final ViventEvent event;
  final String viewerId;
  final ViventPlayback? playback;
  final int? viewers;

  ViventJoinResult({
    required this.event,
    required this.viewerId,
    this.playback,
    this.viewers,
  });

  factory ViventJoinResult.fromJson(Map<String, dynamic> json) =>
      ViventJoinResult(
        event: ViventEvent.fromJson(json),
        viewerId: json['viewerId'] as String,
        playback: json['playback'] != null
            ? ViventPlayback.fromJson(json['playback'])
            : null,
        viewers: _intOrNull(json['viewers']),
      );
}

/// `GET /events/:id/playback` — refreshed signed URLs for a live event.
class ViventPlaybackRefresh {
  final String eventId;
  final ViventEventState state;
  final ViventPlayback playback;
  final int? viewers;

  ViventPlaybackRefresh({
    required this.eventId,
    required this.state,
    required this.playback,
    this.viewers,
  });

  factory ViventPlaybackRefresh.fromJson(Map<String, dynamic> json) =>
      ViventPlaybackRefresh(
        eventId: json['eventId'] as String,
        state: ViventEventState.parse(json['state'] as String?),
        playback:
            ViventPlayback.fromJson(json['playback'] as Map<String, dynamic>),
        viewers: _intOrNull(json['viewers']),
      );
}

/// The event roles a host can delegate. `manage_access` is host-only and
/// belongs to no role, so a delegate can never widen access.
enum ViventRole {
  coHost('co_host'),
  operator('operator'),
  moderator('moderator'),
  photographer('photographer');

  final String wire;
  const ViventRole(this.wire);

  static ViventRole? parse(String? s) =>
      ViventRole.values.where((r) => r.wire == s).firstOrNull;
}

extension _FirstOrNull<T> on Iterable<T> {
  T? get firstOrNull => isEmpty ? null : first;
}

/// A delegated-access grant. [accessToken] is disclosed exactly once, by
/// `EventsService.grantAccess` — only its hash is stored server-side.
class ViventAccessGrant {
  final int id;
  final ViventRole? role;
  final String label;
  final List<String> permissions;
  final bool revoked;
  final String? revokedReason;
  final DateTime? createdAt;
  final DateTime? lastUsedAt;
  final String? accessToken;

  ViventAccessGrant({
    required this.id,
    this.role,
    required this.label,
    this.permissions = const [],
    this.revoked = false,
    this.revokedReason,
    this.createdAt,
    this.lastUsedAt,
    this.accessToken,
  });

  factory ViventAccessGrant.fromJson(Map<String, dynamic> json) =>
      ViventAccessGrant(
        id: _int(json['id']),
        role: ViventRole.parse(json['role'] as String?),
        label: json['label'] as String? ?? '',
        permissions: (json['permissions'] as List? ?? []).cast<String>(),
        revoked: json['revoked'] as bool? ?? false,
        revokedReason: json['revokedReason'] as String?,
        createdAt: _date(json['createdAt']),
        lastUsedAt: _date(json['lastUsedAt']),
        accessToken: json['accessToken'] as String?,
      );
}

/// The JWT a delegate gets back from `POST /auth/event-token`, scoped to one
/// event and one role.
class ViventEventSession {
  final String token;
  final String eventId;
  final ViventRole? role;
  final String label;
  final List<String> permissions;

  ViventEventSession({
    required this.token,
    required this.eventId,
    this.role,
    required this.label,
    this.permissions = const [],
  });

  factory ViventEventSession.fromJson(Map<String, dynamic> json) =>
      ViventEventSession(
        token: json['token'] as String,
        eventId: json['eventId'] as String,
        role: ViventRole.parse(json['role'] as String?),
        label: json['label'] as String? ?? '',
        permissions: (json['permissions'] as List? ?? []).cast<String>(),
      );

  bool can(String permission) => permissions.contains(permission);
}

/// `POST /auth/token` — the host's publisher session.
class ViventPublisherSession {
  final String token;
  final int publisherId;
  final String publisherName;

  ViventPublisherSession({
    required this.token,
    required this.publisherId,
    required this.publisherName,
  });

  factory ViventPublisherSession.fromJson(Map<String, dynamic> json) =>
      ViventPublisherSession(
        token: json['token'] as String,
        publisherId: _int(json['publisher']?['id']),
        publisherName: json['publisher']?['name'] as String? ?? '',
      );
}

/// A named invitee, distinct from the anonymous `viewerId` used for watch
/// telemetry. [inviteToken] is the guest's whole credential — build the
/// WhatsApp/SMS/email share link from it client-side.
class ViventGuest {
  final int id;
  final String name;
  final String? contact;
  final int partySize;
  final String rsvpStatus;
  final String? rsvpNote;
  final DateTime? invitedAt;
  final DateTime? respondedAt;
  final String? inviteToken;

  ViventGuest({
    required this.id,
    required this.name,
    this.contact,
    this.partySize = 1,
    this.rsvpStatus = 'pending',
    this.rsvpNote,
    this.invitedAt,
    this.respondedAt,
    this.inviteToken,
  });

  factory ViventGuest.fromJson(Map<String, dynamic> json) => ViventGuest(
        id: _int(json['id']),
        name: json['name'] as String? ?? '',
        contact: json['contact'] as String?,
        partySize: _int(json['partySize'], 1),
        rsvpStatus: json['rsvpStatus'] as String? ?? 'pending',
        rsvpNote: json['rsvpNote'] as String?,
        invitedAt: _date(json['invitedAt']),
        respondedAt: _date(json['respondedAt']),
        inviteToken: json['inviteToken'] as String?,
      );
}

/// The roster plus both tallies, each keyed `pending`/`yes`/`no`/`maybe`.
/// [summary] counts responses; [attendeeSummary] counts heads (party sizes).
class ViventGuestRoster {
  final List<ViventGuest> guests;
  final Map<String, int> summary;
  final Map<String, int> attendeeSummary;

  ViventGuestRoster({
    required this.guests,
    required this.summary,
    required this.attendeeSummary,
  });

  factory ViventGuestRoster.fromJson(Map<String, dynamic> json) =>
      ViventGuestRoster(
        guests: (json['guests'] as List? ?? [])
            .map((e) => ViventGuest.fromJson(e))
            .toList(),
        summary: _counts(json['summary']),
        attendeeSummary: _counts(json['attendeeSummary']),
      );

  static Map<String, int> _counts(dynamic v) => {
        for (final e in (v as Map<String, dynamic>? ?? {}).entries)
          e.key: int.tryParse(e.value.toString()) ?? 0,
      };

  int get expectedAttendees => attendeeSummary['yes'] ?? 0;
}

/// What a guest sees at `GET /rsvp/:token` — their status plus enough event
/// detail to decide, without disclosing the Event ID's credentials.
class ViventInvite {
  final String guestName;
  final int partySize;
  final String rsvpStatus;
  final String? rsvpNote;
  final DateTime? respondedAt;
  final String eventTitle;
  final String eventHostName;
  final String? eventDescription;
  final DateTime? eventScheduledFor;
  final ViventEventState eventState;

  ViventInvite({
    required this.guestName,
    required this.partySize,
    required this.rsvpStatus,
    this.rsvpNote,
    this.respondedAt,
    required this.eventTitle,
    required this.eventHostName,
    this.eventDescription,
    this.eventScheduledFor,
    required this.eventState,
  });

  factory ViventInvite.fromJson(Map<String, dynamic> json) {
    final event = json['event'] as Map<String, dynamic>? ?? {};
    return ViventInvite(
      guestName: json['guestName'] as String? ?? '',
      partySize: _int(json['partySize'], 1),
      rsvpStatus: json['rsvpStatus'] as String? ?? 'pending',
      rsvpNote: json['rsvpNote'] as String?,
      respondedAt: _date(json['respondedAt']),
      eventTitle: event['title'] as String? ?? '',
      eventHostName: event['hostName'] as String? ?? '',
      eventDescription: event['description'] as String?,
      eventScheduledFor: _date(event['scheduledFor']),
      eventState: ViventEventState.parse(event['state'] as String?),
    );
  }
}

/// A chat participant's identity. `viewerId` is the same handle the viewer
/// got from joining the stream — one identity across watching and chatting.
class ViventChatParticipant {
  final int id;
  final String viewerId;
  final String displayName;
  final String role;
  final bool muted;
  final bool removed;
  final DateTime? joinedAt;

  ViventChatParticipant({
    required this.id,
    required this.viewerId,
    required this.displayName,
    required this.role,
    this.muted = false,
    this.removed = false,
    this.joinedAt,
  });

  factory ViventChatParticipant.fromJson(Map<String, dynamic> json) =>
      ViventChatParticipant(
        id: _int(json['id']),
        viewerId: json['viewerId'] as String? ?? '',
        displayName: json['displayName'] as String? ?? '',
        role: json['role'] as String? ?? 'guest',
        muted: json['muted'] as bool? ?? false,
        removed: json['removed'] as bool? ?? false,
        joinedAt: _date(json['joinedAt']),
      );

  bool get isHost => role == 'host';
}

/// One chat message. Soft-deleted messages are never returned.
class ViventChatMessage {
  final int id;
  final String body;
  final bool pinned;
  final DateTime? createdAt;
  final String authorViewerId;
  final String authorDisplayName;
  final String authorRole;

  ViventChatMessage({
    required this.id,
    required this.body,
    this.pinned = false,
    this.createdAt,
    required this.authorViewerId,
    required this.authorDisplayName,
    required this.authorRole,
  });

  factory ViventChatMessage.fromJson(Map<String, dynamic> json) {
    final author = json['author'] as Map<String, dynamic>? ?? {};
    return ViventChatMessage(
      id: _int(json['id']),
      body: json['body'] as String? ?? '',
      pinned: json['pinned'] as bool? ?? false,
      createdAt: _date(json['createdAt']),
      authorViewerId: author['viewerId'] as String? ?? '',
      authorDisplayName: author['displayName'] as String? ?? '',
      authorRole: author['role'] as String? ?? 'guest',
    );
  }

  bool get fromHost => authorRole == 'host';
}
