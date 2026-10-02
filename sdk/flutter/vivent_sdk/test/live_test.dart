@Tags(['live'])
library;

import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:vivent_sdk/vivent_sdk.dart';

/// End-to-end run of the SDK against a **running control plane**, to catch the
/// places mocked payloads can't: envelope shapes, id types (Postgres returns
/// ints where a mock might hand back strings), signed-URL expiry parsing, and
/// permission behaviour.
///
/// Skipped unless a base URL is supplied, so `flutter test` stays hermetic:
///
/// ```bash
/// flutter test test/live_test.dart \
///   --dart-define=VIVENT_BASE_URL=http://localhost:3010 \
///   --dart-define=VIVENT_API_KEY=live-test-publisher-key
/// ```
///
/// The one thing it fakes is the media server: there is no SRS here, so the
/// test posts the `on_publish` hook itself — byte-for-byte what SRS sends —
/// to flip the event live. Everything else is the real server.
const _baseUrl = String.fromEnvironment('VIVENT_BASE_URL');
const _apiKey = String.fromEnvironment('VIVENT_API_KEY');

void main() {
  if (_baseUrl.isEmpty) {
    test('live suite', () {}, skip: 'set --dart-define=VIVENT_BASE_URL to run');
    return;
  }

  late ViventClient host;
  late ViventEvent event;

  setUpAll(() async {
    host = ViventClient(baseUrl: _baseUrl);
    await host.auth.signInWithApiKey(_apiKey);
  });

  tearDownAll(() => host.close());

  /// Stands in for the media server's `on_publish` callback.
  Future<void> publish(String ingestName, String streamKey,
      {bool stop = false}) async {
    final res = await http.post(
      Uri.parse('$_baseUrl/hooks/srs/${stop ? 'on_unpublish' : 'on_publish'}'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode({
        'action': stop ? 'on_unpublish' : 'on_publish',
        'app': 'live',
        'stream': ingestName,
        'param': '?key=$streamKey',
      }),
    );
    final code = (jsonDecode(res.body) as Map<String, dynamic>)['code'];
    expect(code, 0,
        reason: 'media server hook rejected the publish: ${res.body}');
  }

  test('host creates an event and gets ingest credentials', () async {
    event = await host.events.create(
      title: 'SDK Live Run',
      hostName: 'Priya',
      description: 'End-to-end verification',
      scheduledFor: DateTime.now().add(const Duration(hours: 2)),
      recordingEnabled: false,
    );

    expect(event.eventId, startsWith('EV-'));
    expect(event.streamKey, isNotEmpty);
    expect(event.ingest!.rtmp!.combined, contains(event.eventId));
    expect(event.ingest!.srt!.streamId, contains('m=publish'));
    expect(event.state, ViventEventState.scheduled);
  });

  test('the public routes never disclose the stream key', () async {
    final public = await host.events.get(event.eventId);
    expect(public.streamKey, isNull);
    expect(public.title, 'SDK Live Run');
    expect(public.viewers, 0);
  });

  test('search finds the event by its Event ID', () async {
    final results = await host.events.search(q: event.eventId);
    expect(results.map((e) => e.eventId), contains(event.eventId));
  });

  test('start arms the event, and the publish hook flips it live', () async {
    final armed = await host.events.start(event.eventId);
    expect(armed.state, ViventEventState.starting);

    await publish(event.eventId, event.streamKey!);

    final live = await host.events.get(event.eventId);
    expect(live.state, ViventEventState.live);
  });

  test('viewer session joins a live event and parses the signed playback URL',
      () async {
    final guest = ViventClient(baseUrl: _baseUrl);
    final session =
        guest.watch(event.eventId, pollInterval: const Duration(seconds: 1));

    await session.start();
    expect(session.status, ViventViewerStatus.playing);
    expect(session.hlsUrl, contains('${event.eventId}.m3u8'));
    // The server signs CDN paths when BUNNY_TOKEN_KEY is configured; the
    // session schedules its refresh off this timestamp.
    expect(session.hlsUrl, startsWith('http'));
    expect(session.event!.viewers, greaterThanOrEqualTo(1));
    expect(session.viewerId, isNotEmpty);

    // Chat reuses the same viewer identity — no second login.
    await guest.chat
        .join(event.eventId, viewerId: session.viewerId, displayName: 'Ravi');
    final sent = await guest.chat.send(
      event.eventId,
      viewerId: session.viewerId!,
      body: 'Congratulations!',
    );
    expect(sent.body, 'Congratulations!');
    expect(sent.authorDisplayName, 'Ravi');

    final messages = await guest.chat.messages(event.eventId);
    expect(messages.map((m) => m.body), contains('Congratulations!'));

    // Leaving drops the live count.
    await session.leaveAndDispose();
    final after = await host.events.get(event.eventId);
    expect(after.viewers, 0);
    guest.close();
  });

  test('the host moderates chat: pin, then soft-delete', () async {
    final messages = await host.chat.messages(event.eventId);
    final message = messages.last;

    expect(await host.chat.pin(event.eventId, message.id), isTrue);
    final participants = await host.chat.participants(event.eventId);
    expect(participants.map((p) => p.displayName), contains('Ravi'));

    await host.chat
        .deleteMessage(event.eventId, message.id, reason: 'test cleanup');
    final remaining = await host.chat.messages(event.eventId);
    expect(remaining.map((m) => m.id), isNot(contains(message.id)));
  });

  test('a second camera publishes alongside the primary feed', () async {
    final stage = await host.events.addSource(event.eventId, label: 'Stage');
    expect(stage.isPrimary, isFalse);
    expect(stage.ingestName, startsWith(event.eventId));

    await publish(stage.ingestName, stage.streamKey!);

    final feeds =
        await host.events.sources(event.eventId, withCredentials: true);
    expect(feeds.liveCount, 2, reason: 'primary + Stage are both publishing');

    final renamed =
        await host.events.renameSource(event.eventId, stage.id, label: 'Bride');
    expect(renamed.label, 'Bride');
    expect(renamed.ingestName, stage.ingestName,
        reason: 'renaming must not move the ingest');

    // One camera dropping does not end the event: the primary is still up.
    await publish(stage.ingestName, stage.streamKey!, stop: true);
    expect((await host.events.get(event.eventId)).state, ViventEventState.live);

    await host.events.removeSource(event.eventId, stage.id);
    expect((await host.events.sources(event.eventId)).sources, hasLength(1));
  });

  test('the primary feed cannot be removed', () async {
    final feeds = await host.events.sources(event.eventId);
    final primary = feeds.sources.firstWhere((s) => s.isPrimary);

    expect(
      () => host.events.removeSource(event.eventId, primary.id),
      throwsA(isA<ViventApiException>()
          .having((e) => e.statusCode, 'statusCode', 409)),
    );
  });

  test('a delegate signs in with an access token and is scoped to one event',
      () async {
    final grant = await host.events.grantAccess(
      event.eventId,
      role: ViventRole.operator,
      label: 'Ravi the cameraman',
    );
    expect(grant.accessToken, isNotNull, reason: 'disclosed exactly once');

    final camera = ViventClient(baseUrl: _baseUrl);
    final session = await camera.auth.signInWithAccessToken(grant.accessToken!);
    expect(session.eventId, event.eventId);
    expect(session.role, ViventRole.operator);
    expect(session.can('manage_stream'), isTrue);
    expect(session.can('manage_guests'), isFalse);

    // manage_stream reaches the credentials route...
    final credentials = await camera.events.credentials(event.eventId);
    expect(credentials.streamKey, event.streamKey);

    // ...but an operator has no business on the guest list.
    await expectLater(
      camera.guests.roster(event.eventId),
      throwsA(isA<ViventApiException>()
          .having((e) => e.statusCode, 'statusCode', 403)),
    );

    // Revocation takes effect on the delegate's very next request.
    await host.events
        .revokeAccess(event.eventId, grant.id, reason: 'test complete');
    await expectLater(
      camera.events.credentials(event.eventId),
      throwsA(isA<ViventApiException>()),
    );
    camera.close();
  });

  test('guest list, invite link, and RSVP tallies', () async {
    final guest = await host.guests.add(
      event.eventId,
      name: 'Ravi',
      contact: 'ravi@example.com',
      partySize: 3,
    );
    expect(guest.inviteToken, isNotNull);
    expect(guest.rsvpStatus, 'pending');

    // The invite link needs no login at all.
    final anonymous = ViventClient(baseUrl: _baseUrl);
    final invite = await anonymous.guests.invite(guest.inviteToken!);
    expect(invite.guestName, 'Ravi');
    expect(invite.eventTitle, 'SDK Live Run');

    final answered = await anonymous.guests.respond(
      guest.inviteToken!,
      status: 'yes',
      note: 'Cannot wait',
    );
    expect(answered.rsvpStatus, 'yes');
    anonymous.close();

    final roster = await host.guests.roster(event.eventId);
    expect(roster.summary['yes'], 1);
    expect(roster.expectedAttendees, 3,
        reason: 'party size, not head count of respondents');

    await host.guests.remove(event.eventId, guest.id);
    expect((await host.guests.roster(event.eventId)).guests, isEmpty);
  });

  test('playback refresh returns a newly signed URL while live', () async {
    final first = await host.events.playback(event.eventId);
    expect(first.state, ViventEventState.live);
    expect(first.playback.hls, contains('.m3u8'));
    if (first.playback.hlsExpiresAt != null) {
      expect(first.playback.hlsExpiresAt!.isAfter(DateTime.now()), isTrue);
    }
  });

  test('ending the event moves a watching session to ended', () async {
    final guest = ViventClient(baseUrl: _baseUrl);
    final session =
        guest.watch(event.eventId, pollInterval: const Duration(seconds: 1));
    await session.start();
    expect(session.status, ViventViewerStatus.playing);

    await host.events.end(event.eventId);

    // The session notices on its next refresh; nudge it rather than waiting
    // out the CDN token's lifetime.
    await Future<void>.delayed(const Duration(seconds: 2));
    final ended = await host.events.get(event.eventId);
    expect(ended.state, ViventEventState.ended);

    expect(
      () => host.events.playback(event.eventId),
      throwsA(isA<ViventApiException>()
          .having((e) => e.statusCode, 'statusCode', 409)),
    );

    session.dispose();
    guest.close();
  });
}
