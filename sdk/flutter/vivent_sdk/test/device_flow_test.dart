import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:vivent_sdk/vivent_sdk.dart';

void main() {
  test(
      'email sign-in installs host token; camera pairing installs a scoped device token',
      () async {
    final requests = <String>[];
    final client = ViventClient(
        baseUrl: 'https://studio.example.test',
        httpClient: MockClient((req) async {
          requests.add(req.url.path);
          if (req.url.path.endsWith('/auth/login')) {
            expect(jsonDecode(req.body)['email'], 'host@example.test');
            return http.Response(
                jsonEncode({
                  'token': 'host-token',
                  'publisher': {'id': 1, 'name': 'Host'}
                }),
                200);
          }
          if (req.url.path.endsWith('/device/connect')) {
            expect(jsonDecode(req.body)['inviteToken'],
                'single-device-invitation');
            return http.Response(jsonEncode({'token': 'device-token'}), 201);
          }
          expect(req.headers['authorization'], 'Bearer device-token');
          if (req.url.path.endsWith('/device/offer')) {
            expect(jsonDecode(req.body)['sdp'], 'v=0');
            return http.Response(jsonEncode({'sdp': 'v=0 answer'}), 200);
          }
          return http.Response(
              jsonEncode({
                'eventId': 'EV-TEST',
                'title': 'Live event',
                'state': 'starting',
                'label': 'Stage phone',
                'source': {'id': '42'},
                'iceServers': [
                  {'urls': 'stun:example.test'}
                ]
              }),
              200);
        }));
    await client.auth
        .signIn(email: 'host@example.test', password: 'long-password');
    expect(client.token, 'host-token');
    final session = await client.devices
        .connect(inviteToken: 'single-device-invitation', deviceName: 'Phone');
    expect(client.token, 'device-token');
    expect(session.sourceId, 42);
    expect((await client.devices.heartbeat()).state, 'starting');
    expect(await client.devices.offer('v=0'), 'v=0 answer');
    expect(requests, contains('/api/v1/device/session'));
    client.close();
  });
}
