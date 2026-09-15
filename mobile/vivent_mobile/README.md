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
