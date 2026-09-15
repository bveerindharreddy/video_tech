# Vivent live-demo runbook

## Before the room opens

1. Start the stack with `docker compose up -d --build` and verify
   `curl -f http://localhost:3000/health`.
2. Open `/app.html`, connect with the publisher key, and create the event.
3. In **Cameras**, create one feed per device (`Main`, `Stage`, `Bride`, etc.).
4. Grant each operator a cameraman token in **Team**. Never share the host key.
5. Open the event on each phone, choose that phone's feed under **This device
   publishes as**, and tap **Start Event**. Each device must choose a different
   feed. Camera and microphone permissions and HTTPS are required.
6. Open `/watch.html?event=EVENT_ID` on a separate network/device and verify
   video, audio, viewer count, chat, and Picture-in-Picture.

## Expected multi-device behavior

- RTMP, SRT, and WebRTC devices may publish simultaneously.
- Every feed has a unique ingest name and stream key.
- Losing one device leaves the event live while any other feed is connected.
- A dropped phone can reconnect to the same feed without changing its setup.
- Guests currently watch the **primary** feed. The named secondary feeds are
  monitored independently; automatic/program switching is not implemented.

## Demo-day fallback

Keep OBS or an RTMP-capable phone encoder configured with the primary feed's
combined RTMP URL. If browser WebRTC is blocked by venue networking, publish
that primary backup over RTMPS/SRT and keep secondary cameras connected for
health demonstration. Do not end the event to recover a dropped camera; only
tap **End Event** after the demo because ending is permanent.

## Verification commands

```bash
npm test
cd sdk/flutter/vivent_sdk
flutter test --exclude-tags live
flutter test test/live_test.dart \
  --dart-define=VIVENT_BASE_URL=http://localhost:3100 \
  --dart-define=VIVENT_API_KEY=test-publisher-key
cd ../../../mobile/vivent_mobile
flutter analyze
flutter test
flutter build apk --release
```
