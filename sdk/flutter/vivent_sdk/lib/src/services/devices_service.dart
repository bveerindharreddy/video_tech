import '../http_client.dart';

class ViventDeviceSession {
  final String eventId, title, state, label, mediaProvider;
  final int sourceId;
  final List<Map<String, dynamic>> iceServers;
  ViventDeviceSession.fromJson(Map<String, dynamic> json)
      : mediaProvider = json['mediaProvider'] as String? ?? 'srs',
        eventId = json['eventId'] as String,
        title = json['title'] as String,
        state = json['state'] as String,
        label = json['label'] as String,
        sourceId = int.parse(json['source']['id'].toString()),
        iceServers = (json['iceServers'] as List? ?? [])
            .map((e) => Map<String, dynamic>.from(e as Map))
            .toList();
}

/// One device per invitation. This installs a camera-scoped token, not a host
/// credential. Use a separate ViventClient for a host and a camera session.
class DevicesService {
  final ViventHttpClient _http;
  DevicesService(this._http);
  Future<Map<String, dynamic>> invite(String eventId, String label) async =>
      Map<String, dynamic>.from(
          await _http.post('/events/$eventId/devices', body: {'label': label}));
  Future<List<Map<String, dynamic>>> list(String eventId) async {
    final result = await _http.get('/events/$eventId/devices');
    return (result['devices'] as List)
        .map((row) => Map<String, dynamic>.from(row))
        .toList();
  }

  Future<void> revoke(String eventId, int deviceId) async {
    await _http.delete('/events/$eventId/devices/$deviceId');
  }

  Future<ViventDeviceSession> connect(
      {required String inviteToken, required String deviceName}) async {
    final response = await _http.post('/device/connect',
        body: {'inviteToken': inviteToken, 'deviceName': deviceName});
    _http.setToken(response['token'] as String);
    return session();
  }

  Future<ViventDeviceSession> session() async => ViventDeviceSession.fromJson(
      Map<String, dynamic>.from(await _http.get('/device/session')));
  Future<ViventDeviceSession> heartbeat() async =>
      ViventDeviceSession.fromJson(Map<String, dynamic>.from(
          await _http.post('/device/heartbeat', body: {})));
  Future<Map<String, dynamic>> mediaToken() async => Map<String, dynamic>.from(
      await _http.post('/device/media-token', body: {}));
  Future<String> offer(String sdp) async =>
      (await _http.post('/device/offer', body: {'sdp': sdp}))['sdp'] as String;
  Future<void> stop() async {
    await _http.post('/device/stop', body: {});
  }

  Future<void> disconnect() async {
    await _http.post('/device/disconnect', body: {});
  }
}
