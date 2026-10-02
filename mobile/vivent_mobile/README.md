# Vivent mobile

Flutter Android client for the Vivent control plane. It contains a guest HLS
viewer (including signed-playback refresh and leave telemetry through
`ViventViewerSession`) and host controls to authenticate, create an invitation,
arm/end the event, and copy the RTMP publishing address to a phone-camera or
hardware encoder.

## Run

```bash
flutter pub get
flutter run --dart-define=unused=true
```

On an Android emulator use `http://10.0.2.2:3000`; on a physical device enter
the HTTPS control-plane URL. Release build:

```bash
flutter build apk --release
```

The APK is written to `build/app/outputs/flutter-apk/app-release.apk`.

## Current Wi-Fi flow

Hosts now register/sign in with email and password; a publisher API key is not
embedded in the app. The host screen lists owned events, creates events, issues
camera invitations, and shows connected devices and live feeds. Each camera
uses its own scoped session, including the host phone.

For a second phone, tap **Connect another camera** and paste the full invitation
link from the web studio or host phone. The link supplies the server address.
The host starts the event, then the camera operator taps **Start camera**.

See [the complete Wi-Fi guide](../../docs/START_HERE.md). Run `npm run wifi:up`
from the repository root to serve the built APK at `/downloads/app-release.apk`.
The APK still uses debug signing and is intended for local acceptance testing.
