import 'package:http/http.dart' as http;

import 'http_client.dart';
import 'services/auth_service.dart';
import 'services/devices_service.dart';
import 'services/chat_service.dart';
import 'services/events_service.dart';
import 'services/guests_service.dart';
import 'viewer_session.dart';

/// Entry point to the Vivent control plane.
///
/// One instance per app; hold it wherever the app keeps singletons. It owns
/// the bearer token, so signing in through [auth] authorizes every other
/// service on the same client.
///
/// ```dart
/// final client = ViventClient(baseUrl: 'https://stream.example.com');
///
/// // Host
/// await client.auth.signInWithApiKey(apiKey);
/// final event = await client.events.create(title: 'Priya & Arjun', hostName: 'Priya');
/// await client.events.start(event.eventId);   // -> event.ingest.rtmp
///
/// // Guest — no auth at all
/// final session = client.watch(eventId)..addListener(rebuild);
/// await session.start();
/// ```
class ViventClient {
  /// Normalized control-plane origin, useful for building guest web links.
  final String baseUrl;
  final ViventHttpClient _http;

  late final DevicesService devices = DevicesService(_http);
  late final AuthService auth = AuthService(_http);
  late final EventsService events = EventsService(_http);
  late final GuestsService guests = GuestsService(_http);
  late final ChatService chat = ChatService(_http);

  /// [baseUrl] is the control plane's origin without a trailing slash —
  /// `/api/v1` is appended for you.
  ViventClient({required String baseUrl, http.Client? httpClient})
      : baseUrl = baseUrl.endsWith('/')
            ? baseUrl.substring(0, baseUrl.length - 1)
            : baseUrl,
        _http = ViventHttpClient(
          baseUrl: baseUrl.endsWith('/')
              ? baseUrl.substring(0, baseUrl.length - 1)
              : baseUrl,
          client: httpClient,
        );

  /// Whether this server allows hosts to create their own accounts.
  Future<bool> registrationEnabled() async {
    final config = await _http.get('/config');
    return config is Map && config['registrationEnabled'] == true;
  }

  /// The current bearer token, if signed in. Persist it (secure storage) to
  /// survive an app restart and restore it with `auth.restore`.
  String? get token => _http.token;

  /// A managed guest watch session for [eventId]: join, wait for the host,
  /// keep the playback token fresh, leave on dispose. Call `start()` on it.
  ViventViewerSession watch(
    String eventId, {
    Duration pollInterval = const Duration(seconds: 5),
    Duration refreshMargin = const Duration(minutes: 2),
  }) =>
      ViventViewerSession(
        events: events,
        eventId: eventId,
        pollInterval: pollInterval,
        refreshMargin: refreshMargin,
      );

  void close() => _http.close();
}
