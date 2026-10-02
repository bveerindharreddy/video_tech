@Tags(['live'])
library;

import 'package:flutter_test/flutter_test.dart';
import 'package:vivent_sdk/vivent_sdk.dart';

const baseUrl = String.fromEnvironment('VIVENT_BASE_URL');
const hostEmail = String.fromEnvironment('VIVENT_HOST_EMAIL');
const hostPassword = String.fromEnvironment('VIVENT_HOST_PASSWORD');

void main() {
  test('SDK account and camera pairing work against the running server',
      () async {
    final host = ViventClient(baseUrl: baseUrl);
    final camera = ViventClient(baseUrl: baseUrl);
    ViventEvent? event;
    try {
      final email = hostEmail.isNotEmpty
          ? hostEmail
          : 'sdk-${DateTime.now().microsecondsSinceEpoch}@example.test';
      final password =
          hostEmail.isNotEmpty ? hostPassword : 'SDK acceptance long password!';
      if (hostEmail.isEmpty) {
        await host.auth
            .register(name: 'SDK host', email: email, password: password);
        host.auth.signOut();
      }
      await host.auth.signIn(email: email, password: password);
      event = await host.events
          .create(title: 'SDK device flow', hostName: 'SDK host');
      expect(
          (await host.events.mine())
              .any((item) => item.eventId == event!.eventId),
          isTrue);
      final invitation =
          await host.devices.invite(event.eventId, 'Mobile camera');
      final paired = await camera.devices.connect(
          inviteToken: invitation['inviteToken'] as String,
          deviceName: 'Native SDK');
      expect(paired.eventId, event.eventId);
      expect(paired.sourceId, greaterThan(0));
      expect(
          (await host.devices.list(event.eventId)).single['connected'], isTrue);
      await host.events.start(event.eventId);
      expect((await camera.devices.heartbeat()).state, 'starting');
      await host.devices
          .revoke(event.eventId, int.parse(invitation['id'].toString()));
      await expectLater(
          camera.devices.heartbeat(), throwsA(isA<ViventApiException>()));
    } finally {
      if (event != null) await host.events.end(event.eventId);
      host.close();
      camera.close();
    }
  },
      skip: baseUrl.isEmpty
          ? 'Set VIVENT_BASE_URL for live SDK validation'
          : false);
}
