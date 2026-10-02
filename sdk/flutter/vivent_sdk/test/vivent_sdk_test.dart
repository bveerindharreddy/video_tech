import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/testing.dart';
import 'package:http/http.dart' as http;
import 'package:vivent_sdk/vivent_sdk.dart';

/// Payloads copied from the control plane's own response builders
/// (src/routes/events.js, chat.js, guests.js) so a shape change on the
/// server breaks these tests rather than the app.
Map<String, dynamic> eventPayload(
        {String state = 'scheduled', bool credentials = false}) =>
    {
      'eventId': 'EV-MF25GG-SAZ8Y67M',
      'eventUuid': '11111111-2222-3333-4444-555555555555',
      'title': 'Priya & Arjun',
      'hostName': 'Priya',
      'description': null,
      'scheduledFor': null,
      'state': state,
      'createdAt': '2026-09-01T10:00:00.000Z',
      'startedAt': null,
      'endedAt': null,
      'recordingEnabled': false,
      'retentionDays': 30,
      if (credentials) ...{
        'streamKey': 'sk_test',
        'ingest': {
          'rtmp': {
            'url': 'rtmp://ingest.example.com:1935/live',
            'streamKey': 'EV-MF25GG-SAZ8Y67M?key=sk_test',
            'combined':
                'rtmp://ingest.example.com:1935/live/EV-MF25GG-SAZ8Y67M?key=sk_test',
          },
          'rtmps': {
            'url': 'rtmps://ingest.example.com/live',
            'streamKey': 'EV-MF25GG-SAZ8Y67M?key=sk_test'
          },
          'srt': {
            'url': 'srt://ingest.example.com:10080?streamid=x',
            'streamId': 'x',
            'latencyMs': 120
          },
        },
      },
    };

Map<String, dynamic> playbackPayload({String? expiresAt}) => {
      'hls':
          'https://cdn.example.com/live/EV-MF25GG-SAZ8Y67M.m3u8?token=t&expires=1',
      'hlsExpiresAt': expiresAt,
      'flv': 'https://origin.example.com/live/EV-MF25GG-SAZ8Y67M.flv',
      'webrtc': 'webrtc://rtc.example.com/live/EV-MF25GG-SAZ8Y67M',
    };

ViventClient clientFor(Future<http.Response> Function(http.Request) handler) =>
    ViventClient(
        baseUrl: 'https://stream.example.com', httpClient: MockClient(handler));

void main() {
  test('signInWithApiKey installs the bearer token for later calls', () async {
    String? seenAuth;
    final client = clientFor((req) async {
      if (req.url.path == '/api/v1/auth/token') {
        return http.Response(
            jsonEncode({
              'token': 'jwt-abc',
              'publisher': {'id': '1', 'name': 'Vivent Mobile App'}
            }),
            200);
      }
      seenAuth = req.headers['Authorization'];
      return http.Response(jsonEncode(eventPayload(credentials: true)), 201);
    });

    final session = await client.auth.signInWithApiKey('dev-key');
    expect(session.token, 'jwt-abc');
    expect(session.publisherName, 'Vivent Mobile App');

    await client.events.create(title: 'Priya & Arjun', hostName: 'Priya');
    expect(seenAuth, 'Bearer jwt-abc');
  });

  test('create parses ingest endpoints for every protocol', () async {
    final client = clientFor((_) async =>
        http.Response(jsonEncode(eventPayload(credentials: true)), 201));

    final event =
        await client.events.create(title: 'Priya & Arjun', hostName: 'Priya');
    expect(event.eventId, 'EV-MF25GG-SAZ8Y67M');
    expect(event.streamKey, 'sk_test');
    expect(event.ingest!.rtmp!.combined, contains('key=sk_test'));
    expect(event.ingest!.srt!.latencyMs, 120);
  });

  test('search unwraps the events envelope', () async {
    final client = clientFor((req) async {
      expect(req.url.queryParameters['q'], 'priya');
      return http.Response(
          jsonEncode({
            'events': [eventPayload()],
            'count': 1
          }),
          200);
    });

    final results = await client.events.search(q: 'priya');
    expect(results, hasLength(1));
    expect(results.first.title, 'Priya & Arjun');
  });

  test('a non-2xx response throws ViventApiException carrying the server error',
      () async {
    final client = clientFor((_) async =>
        http.Response(jsonEncode({'error': 'Event has already ended'}), 409));

    expect(
      () => client.events.start('EV-MF25GG-SAZ8Y67M'),
      throwsA(isA<ViventApiException>()
          .having((e) => e.statusCode, 'statusCode', 409)
          .having((e) => e.message, 'message', 'Event has already ended')),
    );
  });

  test('viewer session waits while the event is not live, then plays',
      () async {
    var joins = 0;
    final client = clientFor((req) async {
      if (req.url.path.endsWith('/views')) {
        final live = joins > 1;
        return http.Response(
            jsonEncode({
              'programSourceId': live ? 1 : null,
              'views': live
                  ? [
                      {
                        'id': 1,
                        'label': 'Main',
                        'live': true,
                        'playback': playbackPayload()
                      }
                    ]
                  : []
            }),
            200);
      }
      joins++;
      // First join: host has not started, so playback is null.
      final live = joins > 1;
      return http.Response(
        jsonEncode({
          ...eventPayload(state: live ? 'live' : 'starting'),
          'viewerId': 'vw_1',
          'playback': live ? playbackPayload() : null,
          'viewers': live ? 3 : 0,
        }),
        200,
      );
    });

    final session = client.watch('EV-MF25GG-SAZ8Y67M',
        pollInterval: const Duration(milliseconds: 20));
    await session.start();
    expect(session.status, ViventViewerStatus.waiting);
    expect(session.hlsUrl, isNull);
    expect(session.viewerId, 'vw_1');

    await Future<void>.delayed(const Duration(milliseconds: 60));
    expect(session.status, ViventViewerStatus.playing);
    expect(session.hlsUrl, contains('.m3u8'));
    expect(session.event!.viewers, 3);

    await session.leaveAndDispose();
  });

  test(
      'viewer session reuses its viewerId on reconnect so guests are not double-counted',
      () async {
    final seen = <String?>[];
    final client = clientFor((req) async {
      seen.add((jsonDecode(req.body) as Map<String, dynamic>)['viewerId']
          as String?);
      return http.Response(
        jsonEncode({
          ...eventPayload(state: 'starting'),
          'viewerId': 'vw_1',
          'playback': null
        }),
        200,
      );
    });

    final session = client.watch('EV-MF25GG-SAZ8Y67M',
        pollInterval: const Duration(milliseconds: 20));
    await session.start();
    await Future<void>.delayed(const Duration(milliseconds: 50));
    await session.leaveAndDispose();

    expect(seen.first, isNull, reason: 'first join mints a viewerId');
    expect(seen.skip(1), everyElement('vw_1'));
  });

  test('viewer session leaves on dispose so the live count drops', () async {
    var left = false;
    final client = clientFor((req) async {
      if (req.url.path.endsWith('/leave')) {
        left = true;
        return http.Response(
            jsonEncode({'eventId': 'EV-MF25GG-SAZ8Y67M', 'viewers': 0}), 200);
      }
      return http.Response(
        jsonEncode({
          ...eventPayload(state: 'live'),
          'viewerId': 'vw_1',
          'playback': playbackPayload(),
          'viewers': 1
        }),
        200,
      );
    });

    final session = client.watch('EV-MF25GG-SAZ8Y67M');
    await session.start();
    await session.leaveAndDispose();
    expect(left, isTrue);
  });

  test('viewer session reports ended when the host stops', () async {
    final client = clientFor((_) async => http.Response(
          jsonEncode({
            ...eventPayload(state: 'ended'),
            'viewerId': 'vw_1',
            'playback': null
          }),
          200,
        ));

    final session = client.watch('EV-MF25GG-SAZ8Y67M');
    await session.start();
    expect(session.status, ViventViewerStatus.ended);
    await session.leaveAndDispose();
  });

  test('chat watch polls forward from the last message id', () async {
    final afters = <String?>[];
    var batch = 0;
    final client = clientFor((req) async {
      afters.add(req.url.queryParameters['after']);
      batch++;
      return http.Response(
        jsonEncode({
          'messages': batch > 2
              ? []
              : [
                  {
                    'id': '$batch',
                    'body': 'message $batch',
                    'pinned': false,
                    'createdAt': '2026-09-01T10:00:00.000Z',
                    'author': {
                      'viewerId': 'vw_1',
                      'displayName': 'Ravi',
                      'role': 'guest'
                    },
                  }
                ],
          'count': 1,
        }),
        200,
      );
    });

    final received = <ViventChatMessage>[];
    final sub = client.chat
        .watch('EV-MF25GG-SAZ8Y67M', interval: const Duration(milliseconds: 20))
        .listen(received.addAll);

    await Future<void>.delayed(const Duration(milliseconds: 70));
    await sub.cancel();

    expect(received.map((m) => m.body), ['message 1', 'message 2']);
    expect(afters.first, isNull, reason: 'first poll has no cursor');
    expect(afters[1], '1', reason: 'later polls fetch only what is new');
  });

  test('guest roster parses both tallies', () async {
    final client = clientFor((_) async => http.Response(
          jsonEncode({
            'guests': [
              {
                'id': '1',
                'name': 'Ravi',
                'contact': null,
                'partySize': 2,
                'rsvpStatus': 'yes',
                'rsvpNote': null
              }
            ],
            'count': 1,
            'summary': {'pending': 0, 'yes': 1, 'no': 0, 'maybe': 0},
            'attendeeSummary': {'pending': 0, 'yes': 2, 'no': 0, 'maybe': 0},
          }),
          200,
        ));

    final roster = await client.guests.roster('EV-MF25GG-SAZ8Y67M');
    expect(roster.guests.single.partySize, 2);
    expect(roster.summary['yes'], 1);
    expect(roster.expectedAttendees, 2);
  });

  test('grantAccess sends the wire role name and returns the one-time token',
      () async {
    final client = clientFor((req) async {
      expect(jsonDecode(req.body)['role'], 'co_host');
      return http.Response(
        jsonEncode({
          'id': '7',
          'role': 'co_host',
          'label': 'Ravi',
          'permissions': [
            'manage_stream',
            'manage_chat',
            'manage_guests',
            'contribute_media'
          ],
          'revoked': false,
          'eventId': 'EV-MF25GG-SAZ8Y67M',
          'accessToken': 'ea_secret',
        }),
        201,
      );
    });

    final grant = await client.events.grantAccess(
      'EV-MF25GG-SAZ8Y67M',
      role: ViventRole.coHost,
      label: 'Ravi',
    );
    expect(grant.accessToken, 'ea_secret');
    expect(grant.role, ViventRole.coHost);
    expect(grant.permissions, contains('manage_chat'));
  });
}
