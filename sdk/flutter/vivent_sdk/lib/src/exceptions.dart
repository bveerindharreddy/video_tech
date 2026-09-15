/// Thrown for any non-2xx response from the control plane.
///
/// [statusCode] and [body] are preserved so callers can branch on specific
/// cases (e.g. 409 when starting an already-started event, 403 when a
/// delegate's grant was revoked mid-session).
class ViventApiException implements Exception {
  final int statusCode;
  final String? code;
  final String message;
  final Map<String, dynamic>? body;

  ViventApiException({
    required this.statusCode,
    required this.message,
    this.code,
    this.body,
  });

  @override
  String toString() =>
      'ViventApiException($statusCode${code != null ? ', $code' : ''}): $message';
}
