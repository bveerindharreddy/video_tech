import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:share_plus/share_plus.dart';
import 'package:vivent_sdk/vivent_sdk.dart';

class HostDevicesPanel extends StatefulWidget {
  final ViventClient client;
  final String eventId;
  final bool ended;
  const HostDevicesPanel({
    super.key,
    required this.client,
    required this.eventId,
    required this.ended,
  });
  @override
  State<HostDevicesPanel> createState() => _HostDevicesPanelState();
}

class _HostDevicesPanelState extends State<HostDevicesPanel> {
  final name = TextEditingController();
  List<Map<String, dynamic>> devices = [];
  String? link, error;
  Timer? timer;
  bool busy = false, disposed = false;
  @override
  void initState() {
    super.initState();
    poll();
  }

  Future<void> poll() async {
    try {
      final next = await widget.client.devices.list(widget.eventId);
      if (mounted && !disposed) setState(() => devices = next);
    } catch (e) {
      if (mounted && !disposed) setState(() => error = e.toString());
    }
    if (!disposed) timer = Timer(const Duration(seconds: 4), poll);
  }

  Future<void> act(Future<void> Function() operation) async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await operation();
      final next = await widget.client.devices.list(widget.eventId);
      if (mounted) setState(() => devices = next);
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  void dispose() {
    disposed = true;
    timer?.cancel();
    name.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      const Divider(height: 32),
      Text('Devices & cameras', style: Theme.of(context).textTheme.titleLarge),
      Text(
        '${devices.where((d) => d['connected'] == true && d['revoked'] != true).length} connected · ${devices.where((d) => d['live'] == true).length} sending video',
      ),
      TextField(
        controller: name,
        decoration: const InputDecoration(labelText: 'New camera name'),
      ),
      FilledButton.tonal(
        onPressed: busy || widget.ended
            ? null
            : () => act(() async {
                final invitation = await widget.client.devices.invite(
                  widget.eventId,
                  name.text.trim(),
                );
                if (mounted) {
                  setState(() {
                    link =
                        '${widget.client.baseUrl}/camera#invite=${invitation['inviteToken']}';
                    name.clear();
                  });
                }
              }),
        child: const Text('Create camera invitation'),
      ),
      if (link != null) ...[
        const Text('Use this link on one device. Expires in 24 hours.'),
        SelectableText(link!),
        Wrap(
          spacing: 8,
          children: [
            TextButton.icon(
              onPressed: () => Clipboard.setData(ClipboardData(text: link!)),
              icon: const Icon(Icons.copy),
              label: const Text('Copy'),
            ),
            TextButton.icon(
              onPressed: () =>
                  SharePlus.instance.share(ShareParams(text: link!)),
              icon: const Icon(Icons.share),
              label: const Text('Share camera link'),
            ),
          ],
        ),
      ],
      if (error != null)
        Text(error!, style: const TextStyle(color: Colors.red)),
      for (final device in devices.where((d) => d['revoked'] != true))
        Card(
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  device['label'] as String,
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                Text(
                  device['live'] == true
                      ? 'Sending video'
                      : device['connected'] == true
                      ? 'Connected · ready'
                      : device['claimed'] == true
                      ? 'Disconnected'
                      : 'Waiting for device',
                ),
                if (device['deviceName'] != null)
                  Text(device['deviceName'] as String),
                Wrap(
                  spacing: 8,
                  children: [
                    TextButton(
                      onPressed: busy || widget.ended || device['live'] != true
                          ? null
                          : () => act(
                              () => widget.client.events.selectProgram(
                                widget.eventId,
                                int.parse(device['sourceId'].toString()),
                              ),
                            ),
                      child: const Text('Put on air'),
                    ),
                    TextButton(
                      onPressed: busy
                          ? null
                          : () async {
                              final confirmed = await showDialog<bool>(
                                context: context,
                                builder: (context) => AlertDialog(
                                  title: Text('Revoke ${device['label']}?'),
                                  content: const Text(
                                    'This device will lose access to its camera feed.',
                                  ),
                                  actions: [
                                    TextButton(
                                      onPressed: () =>
                                          Navigator.pop(context, false),
                                      child: const Text('Cancel'),
                                    ),
                                    FilledButton(
                                      onPressed: () =>
                                          Navigator.pop(context, true),
                                      child: const Text('Revoke'),
                                    ),
                                  ],
                                ),
                              );
                              if (confirmed == true && mounted) {
                                act(
                                  () => widget.client.devices.revoke(
                                    widget.eventId,
                                    int.parse(device['id'].toString()),
                                  ),
                                );
                              }
                            },
                      child: const Text('Revoke'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
    ],
  );
}
