import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:vivent_sdk/vivent_sdk.dart';
import 'package:livekit_client/livekit_client.dart' as lk;

class DeviceCameraPage extends StatefulWidget {
  final ViventClient client;
  final ViventDeviceSession session;
  const DeviceCameraPage({
    super.key,
    required this.client,
    required this.session,
  });
  @override
  State<DeviceCameraPage> createState() => _DeviceCameraPageState();
}

class _DeviceCameraPageState extends State<DeviceCameraPage> {
  final preview = RTCVideoRenderer();
  MediaStream? media;
  RTCPeerConnection? peer;
  lk.Room? cloud;
  lk.EventsListener<lk.RoomEvent>? cloudListener;
  Timer? timer;
  late ViventDeviceSession session;
  bool busy = false,
      live = false,
      ended = false,
      front = false,
      closing = false;
  int failures = 0, generation = 0;
  String status = 'Connected · ready', error = '';
  @override
  void initState() {
    super.initState();
    session = widget.session;
    preview.initialize();
    poll();
  }

  Future<void> poll() async {
    try {
      final next = await widget.client.devices.heartbeat();
      if (mounted && !closing) {
        setState(() {
          session = next;
          failures = 0;
        });
      }
    } catch (e) {
      if (mounted && !closing) {
        failures++;
        if (e is ViventApiException &&
            (e.statusCode == 401 || e.statusCode == 403)) {
          ended = true;
          await stopLocal();
        } else if (failures >= 3) {
          await stopLocal();
        }
        if (mounted) setState(() => error = e.toString());
      }
    }
    if (!closing && !ended) timer = Timer(const Duration(seconds: 10), poll);
  }

  Future<void> start() async {
    setState(() {
      busy = true;
      error = '';
      status = 'Opening camera…';
    });
    final version = generation;
    try {
      final freshSession = await widget.client.devices.session();
      if (closing || version != generation) return;
      if (freshSession.mediaProvider == 'livekit') {
        final grant = await widget.client.devices.mediaToken();
        if (closing || version != generation) return;
        final room = lk.Room();
        cloud = room;
        cloudListener = room.createListener()
          ..on<lk.RoomDisconnectedEvent>((event) {
            if (cloud == room && mounted && !closing) {
              stopLocal();
              setState(() => error = 'Camera disconnected. Check the event and start again.');
            }
          });
        await room.connect(grant['url'] as String, grant['token'] as String,
          connectOptions: const lk.ConnectOptions(autoSubscribe: false));
        if (closing || version != generation) { await room.dispose(); return; }
        final camera = await room.localParticipant!.setCameraEnabled(true,
          cameraCaptureOptions: lk.CameraCaptureOptions(cameraPosition: front ? lk.CameraPosition.front : lk.CameraPosition.back));
        await room.localParticipant!.setMicrophoneEnabled(true);
        if (closing || version != generation) { await room.dispose(); return; }
        preview.srcObject = camera?.track?.mediaStream;
        if (mounted) setState(() { live = true; status = 'Sending live video'; });
        return;
      }
      final stream = await navigator.mediaDevices.getUserMedia({
        'audio': true,
        'video': {
          'facingMode': front ? 'user' : 'environment',
          'width': 1280,
          'height': 720,
        },
      });
      if (closing || version != generation) {
        for (final track in stream.getTracks()) {
          await track.stop();
        }
        return;
      }
      media = stream;
      preview.srcObject = stream;
      final connection = await createPeerConnection({
        'iceServers': freshSession.iceServers,
      });
      peer = connection;
      connection.onConnectionState = (state) {
        if (!mounted || closing) return;
        if (state == RTCPeerConnectionState.RTCPeerConnectionStateConnected) {
          setState(() {
            live = true;
            status = 'Sending live video';
          });
        }
        if (state == RTCPeerConnectionState.RTCPeerConnectionStateFailed ||
            state ==
                RTCPeerConnectionState.RTCPeerConnectionStateDisconnected) {
          stopLocal();
          setState(
            () => error = 'Camera disconnected. Check your internet connection and start again.',
          );
        }
      };
      for (final track in stream.getTracks()) {
        await connection.addTrack(track, stream);
      }
      final gathered = Completer<void>();
      connection.onIceGatheringState = (state) {
        if (state == RTCIceGatheringState.RTCIceGatheringStateComplete &&
            !gathered.isCompleted) {
          gathered.complete();
        }
      };
      await connection.setLocalDescription(await connection.createOffer());
      await gathered.future.timeout(
        const Duration(seconds: 5),
        onTimeout: () {},
      );
      if (closing || version != generation) return;
      final offer = await connection.getLocalDescription();
      final answer = await widget.client.devices.offer(offer!.sdp!);
      if (closing || version != generation) return;
      await connection.setRemoteDescription(
        RTCSessionDescription(answer, 'answer'),
      );
      if (mounted) setState(() => status = 'Connecting video…');
    } catch (e) {
      await stopLocal();
      if (mounted && !closing) setState(() => error = e.toString());
    } finally {
      if (mounted && !closing) setState(() => busy = false);
    }
  }

  Future<void> stopLocal() async {
    generation++;
    final room = cloud; cloud = null;
    await cloudListener?.dispose(); cloudListener = null;
    await room?.disconnect(); await room?.dispose();
    final connection = peer;
    peer = null;
    if (connection != null) {
      connection.onConnectionState = null;
      await connection.close();
    }
    for (final track in media?.getTracks() ?? <MediaStreamTrack>[]) {
      await track.stop();
    }
    media = null;
    preview.srcObject = null;
    if (mounted && !closing) {
      setState(() {
        live = false;
        status = 'Connected · camera stopped';
      });
    }
  }

  Future<void> stop() async {
    await stopLocal();
    try {
      await widget.client.devices.stop();
    } catch (e) {
      if (mounted && !closing) setState(() => error = e.toString());
    }
  }

  @override
  void dispose() {
    closing = true;
    timer?.cancel();
    stopLocal().whenComplete(() => preview.dispose());
    widget.client.devices
        .disconnect()
        .catchError((_) {})
        .whenComplete(() => widget.client.close());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(session.label)),
    body: ListView(
      padding: const EdgeInsets.all(20),
      children: [
        Text(session.title, style: Theme.of(context).textTheme.headlineSmall),
        Text(session.eventId),
        const SizedBox(height: 20),
        AspectRatio(
          aspectRatio: 9 / 12,
          child: ClipRRect(
            borderRadius: BorderRadius.circular(16),
            child: Container(
              color: Colors.black,
              child: RTCVideoView(
                preview,
                mirror: front,
                objectFit: RTCVideoViewObjectFit.RTCVideoViewObjectFitCover,
              ),
            ),
          ),
        ),
        const SizedBox(height: 16),
        Text(live ? 'Sending live video' : status),
        if (session.state == 'scheduled')
          const Text('Waiting for the host to start the event.'),
        if (error.isNotEmpty)
          Text(error, style: const TextStyle(color: Colors.red)),
        SwitchListTile(
          title: const Text('Front camera'),
          value: front,
          onChanged: peer != null || cloud != null || busy
              ? null
              : (value) => setState(() => front = value),
        ),
        FilledButton(
          onPressed:
              ended || busy || peer != null || cloud != null || session.state == 'scheduled'
              ? null
              : start,
          child: Text(busy ? 'Connecting…' : 'Start camera'),
        ),
        OutlinedButton(
          onPressed: peer == null && cloud == null ? null : stop,
          child: const Text('Stop camera'),
        ),
        const Text(
          'Keep this screen open. The host chooses when viewers see your camera.',
        ),
      ],
    ),
  );
}
