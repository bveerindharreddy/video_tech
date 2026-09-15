import 'dart:async';

import '../http_client.dart';
import '../models/models.dart';

/// Event chat: join, poll, post, and (for `manage_chat` holders) moderate.
///
/// The transport is polling, not sockets — `GET .../chat/messages?after=`
/// returns only what is new, which is why [ChatService.watch] is cheap enough
/// to run for the length of a celebration.
class ChatService {
  final ViventHttpClient _http;
  ChatService(this._http);

  /// `POST /events/:eventId/chat/join` — public; the host is recognized
  /// automatically from their bearer token. Reuse the [viewerId] from
  /// `EventsService.join` so a guest has one identity across watching and
  /// chatting; omit it to mint one. Re-joining with the same viewerId just
  /// refreshes the display name.
  Future<ViventChatParticipant> join(
    String eventId, {
    String? viewerId,
    String? displayName,
  }) async {
    final res = await _http.post('/events/$eventId/chat/join', body: {
      if (viewerId != null) 'viewerId': viewerId,
      if (displayName != null) 'displayName': displayName,
    });
    return ViventChatParticipant.fromJson(res as Map<String, dynamic>);
  }

  /// `GET /events/:eventId/chat/messages` — oldest-first, deleted excluded.
  /// Pass [after] (the last message id you hold) to fetch only newer ones.
  Future<List<ViventChatMessage>> messages(
    String eventId, {
    int? after,
    int? limit,
  }) async {
    final res = await _http.get('/events/$eventId/chat/messages', query: {
      'after': after,
      'limit': limit,
    });
    return ((res as Map<String, dynamic>)['messages'] as List)
        .map((e) => ViventChatMessage.fromJson(e))
        .toList();
  }

  /// `POST /events/:eventId/chat/messages` — requires having joined; 403 if
  /// muted or removed.
  Future<ViventChatMessage> send(
    String eventId, {
    required String viewerId,
    required String body,
  }) async {
    final res = await _http.post('/events/$eventId/chat/messages', body: {
      'viewerId': viewerId,
      'body': body,
    });
    return ViventChatMessage.fromJson(res as Map<String, dynamic>);
  }

  /// Polls for new messages and emits each batch. Cancel the subscription
  /// (or `dispose()` the widget) to stop; the poll also pauses itself while
  /// a request is in flight, so a slow network cannot stack up requests.
  ///
  /// ```dart
  /// _sub = client.chat.watch(eventId).listen((batch) {
  ///   setState(() => _messages.addAll(batch));
  /// });
  /// ```
  Stream<List<ViventChatMessage>> watch(
    String eventId, {
    Duration interval = const Duration(seconds: 3),
    int? after,
  }) {
    var cursor = after;
    Timer? timer;
    var inFlight = false;
    late StreamController<List<ViventChatMessage>> controller;

    Future<void> poll() async {
      if (inFlight) return;
      inFlight = true;
      try {
        final batch = await messages(eventId, after: cursor);
        if (batch.isNotEmpty) {
          cursor = batch.last.id;
          if (!controller.isClosed) controller.add(batch);
        }
      } catch (error, stack) {
        // Surface the failure but keep polling — a celebration's chat should
        // survive a tunnel, not end at the first timeout.
        if (!controller.isClosed) controller.addError(error, stack);
      } finally {
        inFlight = false;
      }
    }

    controller = StreamController<List<ViventChatMessage>>(
      onListen: () {
        poll();
        timer = Timer.periodic(interval, (_) => poll());
      },
      onCancel: () => timer?.cancel(),
    );

    return controller.stream;
  }

  // ---- Moderation (requires `manage_chat`) --------------------------------

  /// `GET /events/:eventId/chat/participants`
  Future<List<ViventChatParticipant>> participants(String eventId) async {
    final res = await _http.get('/events/$eventId/chat/participants');
    return ((res as Map<String, dynamic>)['participants'] as List)
        .map((e) => ViventChatParticipant.fromJson(e))
        .toList();
  }

  /// `POST /events/:eventId/chat/messages/:messageId/pin` — the
  /// announcement affordance: pin the message the whole room should see.
  Future<bool> pin(String eventId, int messageId, {bool pinned = true}) async {
    final res = await _http
        .post('/events/$eventId/chat/messages/$messageId/pin', body: {
      'pinned': pinned,
    });
    return (res as Map<String, dynamic>)['pinned'] as bool? ?? pinned;
  }

  /// `DELETE /events/:eventId/chat/messages/:messageId` — soft delete.
  Future<void> deleteMessage(String eventId, int messageId, {String? reason}) =>
      _http.delete('/events/$eventId/chat/messages/$messageId', body: {
        if (reason != null) 'reason': reason,
      });

  /// `POST .../chat/participants/:participantId/mute` — blocks further
  /// posting without erasing history.
  Future<ViventChatParticipant> mute(String eventId, int participantId,
      {bool muted = true}) async {
    final res = await _http.post(
      '/events/$eventId/chat/participants/$participantId/mute',
      body: {'muted': muted},
    );
    return ViventChatParticipant.fromJson(res as Map<String, dynamic>);
  }

  /// `POST .../chat/participants/:participantId/remove`
  Future<ViventChatParticipant> removeParticipant(
      String eventId, int participantId) async {
    final res = await _http
        .post('/events/$eventId/chat/participants/$participantId/remove');
    return ViventChatParticipant.fromJson(res as Map<String, dynamic>);
  }
}
