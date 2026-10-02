import 'dart:convert';
import 'package:http/http.dart' as http;

import 'exceptions.dart';

/// Thin JSON/REST wrapper around [http.Client] scoped to the control plane's
/// `/api/v1` base path. Holds the current bearer token (publisher, delegate,
/// or none for public routes) and re-sends it on every request — the server
/// re-reads publisher/grant state on every call, so there is nothing to
/// cache beyond the token string itself.
class ViventHttpClient {
  final String baseUrl;
  final http.Client _client;
  String? _token;

  ViventHttpClient({required this.baseUrl, http.Client? client})
      : _client = client ?? http.Client();

  /// Set after `POST /auth/token` or `POST /auth/event-token`. Pass `null`
  /// to clear it (e.g. on logout).
  void setToken(String? token) => _token = token;

  String? get token => _token;

  Uri _uri(String path, [Map<String, dynamic>? query]) {
    final clean = path.startsWith('/') ? path : '/$path';
    final q = query == null
        ? null
        : {
            for (final e in query.entries)
              if (e.value != null) e.key: e.value.toString(),
          };
    return Uri.parse('$baseUrl/api/v1$clean')
        .replace(queryParameters: q?.isEmpty == true ? null : q);
  }

  Map<String, String> get _headers => {
        'Content-Type': 'application/json',
        if (_token != null) 'Authorization': 'Bearer $_token',
      };

  Future<dynamic> get(String path, {Map<String, dynamic>? query}) =>
      _send('GET', _uri(path, query));

  Future<dynamic> post(String path, {Map<String, dynamic>? body}) =>
      _send('POST', _uri(path), body: body);

  Future<dynamic> patch(String path, {Map<String, dynamic>? body}) =>
      _send('PATCH', _uri(path), body: body);

  Future<dynamic> put(String path, {Map<String, dynamic>? body}) =>
      _send('PUT', _uri(path), body: body);

  Future<dynamic> delete(String path, {Map<String, dynamic>? body}) =>
      _send('DELETE', _uri(path), body: body);

  Future<dynamic> _send(String method, Uri uri,
      {Map<String, dynamic>? body}) async {
    final req = http.Request(method, uri)..headers.addAll(_headers);
    if (body != null) req.body = jsonEncode(body);

    final streamed = await _client.send(req).timeout(const Duration(seconds: 20));
    final res = await http.Response.fromStream(streamed);

    final decoded = res.body.isEmpty ? null : jsonDecode(res.body);

    if (res.statusCode < 200 || res.statusCode >= 300) {
      final map = decoded is Map<String, dynamic> ? decoded : null;
      throw ViventApiException(
        statusCode: res.statusCode,
        message: map?['error']?.toString() ??
            map?['message']?.toString() ??
            res.reasonPhrase ??
            'Request failed',
        code: map?['code']?.toString(),
        body: map,
      );
    }

    return decoded;
  }

  void close() => _client.close();
}
