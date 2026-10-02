import '../http_client.dart';
import '../models/models.dart';

/// Publisher and delegate authentication. Both methods install the returned
/// JWT on the client, so every later call is authorized without the caller
/// juggling the token — read it back from `ViventClient.token` if you want
/// to persist it across app launches.
class AuthService {
  final ViventHttpClient _http;
  AuthService(this._http);

  Future<ViventPublisherSession> signIn(
      {required String email, required String password}) async {
    final response = await _http
        .post('/auth/login', body: {'email': email, 'password': password});
    final session =
        ViventPublisherSession.fromJson(Map<String, dynamic>.from(response));
    _http.setToken(session.token);
    return session;
  }

  Future<ViventPublisherSession> register(
      {required String name,
      required String email,
      required String password}) async {
    final response = await _http.post('/auth/register',
        body: {'name': name, 'email': email, 'password': password});
    final session =
        ViventPublisherSession.fromJson(Map<String, dynamic>.from(response));
    _http.setToken(session.token);
    return session;
  }

  /// `POST /auth/token` — the host's app key, issued out of band when the
  /// publisher account is provisioned. A banned publisher gets 403.
  Future<ViventPublisherSession> signInWithApiKey(String apiKey) async {
    final res = await _http.post('/auth/token', body: {'apiKey': apiKey});
    final session =
        ViventPublisherSession.fromJson(res as Map<String, dynamic>);
    _http.setToken(session.token);
    return session;
  }

  /// `POST /auth/event-token` — a cameraman/co-host/moderator/photographer
  /// trades the one-time access token the host shared for a JWT scoped to
  /// that single event and role. It cannot create events or reach another
  /// event, and it stops working the moment the host revokes the grant.
  Future<ViventEventSession> signInWithAccessToken(String accessToken) async {
    final res = await _http
        .post('/auth/event-token', body: {'accessToken': accessToken});
    final session = ViventEventSession.fromJson(res as Map<String, dynamic>);
    _http.setToken(session.token);
    return session;
  }

  /// Restore a token persisted from a previous launch. There is no refresh
  /// endpoint — on a 401, sign in again.
  void restore(String token) => _http.setToken(token);

  void signOut() => _http.setToken(null);
}
