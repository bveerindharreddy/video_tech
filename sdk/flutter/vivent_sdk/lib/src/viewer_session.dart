import 'dart:async';

import 'package:flutter/foundation.dart';

import 'exceptions.dart';
import 'models/models.dart';
import 'services/events_service.dart';

/// What the guest-facing UI should be showing right now.
enum ViventViewerStatus {
  /// Joining, or polling because the host has not started yet.
  waiting,

  /// [ViventViewerSession.hlsUrl] is valid — hand it to the player.
  playing,

  /// The host ended the celebration (or an operator terminated it).
  ended,

  /// The last request failed; [ViventViewerSession.error] holds it. The
  /// session keeps retrying.
  error,
}

/// Drives the whole guest watch flow so the app only has to render it:
/// join → wait for the host to start → play → keep the CDN token fresh →
/// leave. It is a [ChangeNotifier], so a `ListenableBuilder` (or provider,
/// riverpod, bloc — anything that listens) rebuilds when the state moves.
///
/// It deliberately owns no player. Read [hlsUrl] and feed it to whichever
/// package the app uses (`video_player`, `better_player`, `media_kit`);
/// the SDK stays out of the platform-view business.
///
/// ```dart
/// final session = client.watch(eventId);
/// await session.start();          // safe to call before the host starts
/// // ... session.addListener(...) -> when status == playing, load session.hlsUrl
/// await session.dispose();        // leaves, so the live count drops
/// ```
class ViventViewerSession extends ChangeNotifier {
  final EventsService _events;
  final String eventId;

  /// How often to re-check a not-yet-live event. Guests routinely open the
  /// invitation early, so this runs for a while — 5s is a good balance
  /// against the join/leave rate limiter.
  final Duration pollInterval;

  /// How long before the CDN token expires to fetch a fresh URL.
  final Duration refreshMargin;

  ViventViewerSession({
    required EventsService events,
    required this.eventId,
    this.pollInterval = const Duration(seconds: 5),
    this.refreshMargin = const Duration(minutes: 2),
  }) : _events = events;

  ViventViewerStatus _status = ViventViewerStatus.waiting;
  ViventEvent? _event;
  ViventPlayback? _playback;
  String? _viewerId;
  Object? _error;
  Timer? _poll;
  Timer? _refresh;
  bool _started = false;
  bool _disposed = false;

  ViventViewerStatus get status => _status;

  /// Latest event snapshot — title, host, state, and [ViventEvent.viewers]
  /// for the "N watching" badge.
  ViventEvent? get event => _event;

  /// The signed HLS URL, or null while waiting. It changes when the token is
  /// refreshed, so re-read it on every notification rather than caching it.
  String? get hlsUrl => _playback?.hls;

  /// The anonymous viewer handle. Reuse it for `ChatService.join` so the
  /// guest has one identity across watching and chatting.
  String? get viewerId => _viewerId;

  Object? get error => _error;

  /// Joins and begins polling. Idempotent — calling it twice does not
  /// double-count the viewer, and does not stack a second poll timer on a
  /// session that has already gone live.
  Future<void> start() async {
    if (_started || _disposed) return;
    _started = true;
    await _tick();
    // The first join may already have gone live (or found the event over),
    // in which case _tick has taken over with the refresh timer and there is
    // nothing left to poll for.
    if (!_disposed &&
        (_status == ViventViewerStatus.waiting ||
            _status == ViventViewerStatus.error)) {
      _poll ??= Timer.periodic(pollInterval, (_) => _tick());
    }
  }

  Future<void> _tick() async {
    if (_disposed) return;
    try {
      // Rejoining with the same viewerId is how a reconnect avoids being
      // counted as a second guest.
      final result = await _events.join(eventId, viewerId: _viewerId);
      _viewerId = result.viewerId;
      _event = result.event;
      _error = null;

      if (result.event.state.isOver) {
        _stopTimers();
        _set(ViventViewerStatus.ended);
        return;
      }

      final program = await _events.views(eventId);
      if (program.playback?.hls != null) {
        _playback = program.playback;
        _scheduleRefresh();
        _poll?.cancel();
        _poll = null; // live now; the refresh timer takes over
        _set(ViventViewerStatus.playing);
        return;
      }

      _playback = null;
      _set(ViventViewerStatus.waiting);
    } on ViventApiException catch (e) {
      // 409 means the event ended between polls; 404 means terminated.
      if (e.statusCode == 409 || e.statusCode == 404) {
        _stopTimers();
        _set(ViventViewerStatus.ended);
        return;
      }
      _error = e;
      _set(ViventViewerStatus.error);
    } catch (e) {
      _error = e;
      _set(ViventViewerStatus.error);
    }
  }

  void _scheduleRefresh() {
    _refresh?.cancel();
    final expiry = _playback?.hlsExpiresAt;
    // No token configured (local origin) means no expiry to beat; still
    // re-check periodically so a stream that ends is noticed.
    final untilExpiry = expiry == null
        ? pollInterval
        : expiry.difference(DateTime.now()) - refreshMargin;
    final delay = untilExpiry < pollInterval ? untilExpiry : pollInterval;
    _refresh =
        Timer(delay.isNegative ? Duration.zero : delay, _refreshPlayback);
  }

  Future<void> _refreshPlayback() async {
    if (_disposed) return;
    try {
      final event = await _events.get(eventId);
      _event = event;
      if (event.state.isOver) {
        _playback = null;
        _stopTimers();
        _set(ViventViewerStatus.ended);
        return;
      }
      final program = await _events.views(eventId);
      _playback = program.playback;
      _scheduleRefresh();
      _set(_playback?.hls == null
          ? ViventViewerStatus.waiting
          : ViventViewerStatus.playing);
    } on ViventApiException catch (e) {
      if (e.statusCode == 409) {
        // Not live any more — an encoder dropout puts the event back in
        // `starting`, so resume polling instead of giving up on it.
        _playback = null;
        _set(ViventViewerStatus.waiting);
        _poll ??= Timer.periodic(pollInterval, (_) => _tick());
        return;
      }
      _error = e;
      _set(ViventViewerStatus.error);
    } catch (e) {
      // A refresh that fails on the network must not strand the session with
      // a token that is about to expire — retry on the poll cadence.
      _error = e;
      _set(ViventViewerStatus.error);
      _refresh = Timer(pollInterval, _refreshPlayback);
    }
  }

  void _set(ViventViewerStatus next) {
    _status = next;
    if (!_disposed) notifyListeners();
  }

  void _stopTimers() {
    _poll?.cancel();
    _poll = null;
    _refresh?.cancel();
    _refresh = null;
  }

  /// Stops polling and tells the server this viewer left, so the host's live
  /// count drops immediately rather than at the end of the event.
  ///
  /// The leave call is fire-and-forget: `dispose()` is synchronous by
  /// contract and the app is usually tearing down anyway. Await
  /// [leaveAndDispose] instead when you need the count to have dropped
  /// before continuing (a test, or a "stop watching" button).
  @override
  void dispose() {
    _disposed = true;
    _stopTimers();
    final id = _viewerId;
    _viewerId = null;
    super.dispose();
    if (id != null) {
      // An unreachable network here must not throw out of dispose().
      _events.leave(eventId, id).catchError((_) {});
    }
  }

  /// Leaves, waits for the server to acknowledge, then disposes.
  Future<void> leaveAndDispose() async {
    final id = _viewerId;
    _disposed = true;
    _stopTimers();
    _viewerId = null;
    super.dispose();
    if (id != null) {
      try {
        await _events.leave(eventId, id);
      } catch (_) {}
    }
  }
}
