/// Dart/Flutter client for the Vivent self-hosted streaming control plane.
///
/// See docs/API.md in the server repo for the contract this implements, and
/// the package README for how to pair it with a player and an RTMP publisher.
library vivent_sdk;

export 'src/exceptions.dart';
export 'src/models/models.dart';
export 'src/services/auth_service.dart';
export 'src/services/chat_service.dart';
export 'src/services/events_service.dart';
export 'src/services/guests_service.dart';
export 'src/viewer_session.dart';
export 'src/vivent_client.dart';

export 'src/services/devices_service.dart';
