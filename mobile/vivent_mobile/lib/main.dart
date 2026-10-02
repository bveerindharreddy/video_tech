import 'host_devices_panel.dart';
import 'device_camera_page.dart';

import 'package:flutter/material.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:share_plus/share_plus.dart';
import 'package:video_player/video_player.dart';
import 'package:vivent_sdk/vivent_sdk.dart';

void main() => runApp(const ViventApp());

const defaultBaseUrl = String.fromEnvironment(
  'VIVENT_BASE_URL',
  defaultValue: 'http://192.168.31.155:3000',
);

String friendlyError(Object error) {
  final message = error.toString();
  if (message.contains('SocketException') ||
      message.contains('Connection timed out')) {
    return 'Cannot reach the Vivent server. Use the server address or camera invitation supplied by the host. For local events, keep both devices on the same Wi-Fi and make sure the server is running.';
  }
  return message;
}

class ViventApp extends StatelessWidget {
  const ViventApp({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Vivent',
    theme: ThemeData(
      colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xff8b1e3f)),
      useMaterial3: true,
    ),
    home: const ViventDashboard(),
  );
}

class ViventDashboard extends StatefulWidget {
  const ViventDashboard({super.key});

  @override
  State<ViventDashboard> createState() => _ViventDashboardState();
}

class _ViventDashboardState extends State<ViventDashboard> {
  int index = 0;
  String baseUrl = defaultBaseUrl;

  Future<void> joinCelebration() async {
    final controller = TextEditingController();
    final id = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Join a celebration'),
        content: TextField(
          controller: controller,
          autofocus: true,
          decoration: const InputDecoration(
            labelText: 'Invitation / event ID',
            prefixIcon: Icon(Icons.card_giftcard),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, controller.text.trim()),
            child: const Text('Join'),
          ),
        ],
      ),
    );
    if (!mounted || id == null || id.isEmpty) return;
    Navigator.push(
      context,
      MaterialPageRoute(
        builder: (_) => WatchPage(ViventClient(baseUrl: baseUrl), id),
      ),
    );
  }

  Future<void> editServer() async {
    final controller = TextEditingController(text: baseUrl);
    final value = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Video server'),
        content: TextField(
          controller: controller,
          decoration: const InputDecoration(labelText: 'Server URL'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, controller.text.trim()),
            child: const Text('Save'),
          ),
        ],
      ),
    );
    if (value != null && value.isNotEmpty) setState(() => baseUrl = value);
  }

  Future<void> connectCamera() async {
    final link = TextEditingController();
    final label = TextEditingController(text: 'Mobile camera');
    final values = await showDialog<List<String>>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Connect a camera'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: link,
              decoration: const InputDecoration(
                labelText: 'Camera invitation link',
                hintText: 'Paste the link from your host',
              ),
            ),
            TextField(
              controller: label,
              decoration: const InputDecoration(
                labelText: 'This device’s name',
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () =>
                Navigator.pop(context, [link.text.trim(), label.text.trim()]),
            child: const Text('Connect'),
          ),
        ],
      ),
    );
    if (!mounted || values == null) return;
    ViventClient? client;
    try {
      final uri = Uri.parse(values[0]);
      final token = Uri.splitQueryString(uri.fragment)['invite'];
      if (!['http', 'https'].contains(uri.scheme) ||
          uri.host.isEmpty ||
          token == null) {
        throw const FormatException(
          'Paste the full camera invitation link from the host.',
        );
      }
      client = ViventClient(baseUrl: uri.origin);
      final session = await client.devices.connect(
        inviteToken: token,
        deviceName: values[1],
      );
      if (!mounted) {
        client.close();
        return;
      }
      await Navigator.push(
        context,
        MaterialPageRoute(
          builder: (_) => DeviceCameraPage(client: client!, session: session),
        ),
      );
    } catch (error) {
      client?.close();
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(friendlyError(error))));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final pages = <Widget>[
      _HomeTab(
        onHost: () => Navigator.push(
          context,
          MaterialPageRoute(
            builder: (_) => HostPage(ViventClient(baseUrl: baseUrl)),
          ),
        ),
        onJoin: joinCelebration,
        onConnectCamera: connectCamera,
      ),
      _CelebrationsTab(
        onHost: () => Navigator.push(
          context,
          MaterialPageRoute(
            builder: (_) => HostPage(ViventClient(baseUrl: baseUrl)),
          ),
        ),
        onJoin: joinCelebration,
      ),
      const _ComingSoonTab(
        icon: Icons.card_giftcard,
        title: 'Gifts',
        message: 'Send a gift during a live celebration.',
      ),
      _AccountTab(baseUrl: baseUrl, onEditServer: editServer),
    ];
    return Scaffold(
      body: SafeArea(
        child: IndexedStack(index: index, children: pages),
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: index,
        onDestinationSelected: (value) => setState(() => index = value),
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.home_outlined),
            selectedIcon: Icon(Icons.home),
            label: 'Home',
          ),
          NavigationDestination(
            icon: Icon(Icons.celebration_outlined),
            selectedIcon: Icon(Icons.celebration),
            label: 'Celebrations',
          ),
          NavigationDestination(
            icon: Icon(Icons.card_giftcard_outlined),
            selectedIcon: Icon(Icons.card_giftcard),
            label: 'Gifts',
          ),
          NavigationDestination(
            icon: Icon(Icons.person_outline),
            selectedIcon: Icon(Icons.person),
            label: 'Account',
          ),
        ],
      ),
    );
  }
}

class _HomeTab extends StatelessWidget {
  final VoidCallback onHost;
  final VoidCallback onJoin;
  final VoidCallback onConnectCamera;
  const _HomeTab({
    required this.onHost,
    required this.onJoin,
    required this.onConnectCamera,
  });

  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.all(20),
    children: [
      Row(
        children: [
          const CircleAvatar(child: Icon(Icons.celebration)),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Good evening',
                  style: Theme.of(context).textTheme.bodyMedium,
                ),
                Text(
                  'Celebrate together',
                  style: Theme.of(context).textTheme.titleLarge,
                ),
              ],
            ),
          ),
          IconButton(
            onPressed: () {},
            icon: const Icon(Icons.notifications_outlined),
          ),
        ],
      ),
      const SizedBox(height: 28),
      Container(
        padding: const EdgeInsets.all(24),
        decoration: BoxDecoration(
          gradient: const LinearGradient(
            colors: [Color(0xff8b1e3f), Color(0xffc65a78)],
          ),
          borderRadius: BorderRadius.circular(24),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Icon(Icons.video_camera_front, color: Colors.white, size: 42),
            const SizedBox(height: 18),
            Text(
              'Bring everyone into the moment',
              style: Theme.of(context).textTheme.headlineSmall
                  ?.copyWith(color: Colors.white, fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 8),
            const Text(
              'Host a live celebration from this phone or connect multiple cameras.',
              style: TextStyle(color: Colors.white70),
            ),
            const SizedBox(height: 20),
            FilledButton.tonalIcon(
              onPressed: onHost,
              icon: const Icon(Icons.add),
              label: const Text('Create celebration'),
            ),
          ],
        ),
      ),
      const SizedBox(height: 16),
      OutlinedButton.icon(
        onPressed: onJoin,
        icon: const Icon(Icons.link),
        label: const Text('Join with invitation ID'),
      ),
      const SizedBox(height: 8),
      OutlinedButton.icon(
        onPressed: onConnectCamera,
        icon: const Icon(Icons.add_a_photo_outlined),
        label: const Text('Connect another camera'),
      ),
      const SizedBox(height: 28),
      Text('Your celebrations', style: Theme.of(context).textTheme.titleLarge),
      const SizedBox(height: 12),
      Card(
        child: ListTile(
          onTap: onHost,
          leading: const Icon(Icons.event_available),
          title: const Text('Open your events'),
          subtitle: const Text('Sign in to view and manage your events.'),
        ),
      ),
    ],
  );
}

class _CelebrationsTab extends StatelessWidget {
  final VoidCallback onHost;
  final VoidCallback onJoin;
  const _CelebrationsTab({required this.onHost, required this.onJoin});
  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.all(20),
    children: [
      Text('Celebrations', style: Theme.of(context).textTheme.headlineMedium),
      const SizedBox(height: 8),
      const Text(
        'Create a live event or enter an invitation shared by a host.',
      ),
      const SizedBox(height: 24),
      FilledButton.icon(
        onPressed: onHost,
        icon: const Icon(Icons.video_call),
        label: const Text('Host an event'),
      ),
      OutlinedButton.icon(
        onPressed: onJoin,
        icon: const Icon(Icons.play_circle_outline),
        label: const Text('Watch an event'),
      ),
    ],
  );
}

class _ComingSoonTab extends StatelessWidget {
  final IconData icon;
  final String title;
  final String message;
  const _ComingSoonTab({
    required this.icon,
    required this.title,
    required this.message,
  });
  @override
  Widget build(BuildContext context) => Center(
    child: Padding(
      padding: const EdgeInsets.all(32),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 72),
          const SizedBox(height: 16),
          Text(title, style: Theme.of(context).textTheme.headlineMedium),
          const SizedBox(height: 8),
          Text(message, textAlign: TextAlign.center),
        ],
      ),
    ),
  );
}

class _AccountTab extends StatelessWidget {
  final String baseUrl;
  final VoidCallback onEditServer;
  const _AccountTab({required this.baseUrl, required this.onEditServer});
  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.all(20),
    children: [
      Text('Account', style: Theme.of(context).textTheme.headlineMedium),
      const SizedBox(height: 20),
      const CircleAvatar(radius: 42, child: Icon(Icons.person, size: 44)),
      const SizedBox(height: 20),
      ListTile(
        leading: const Icon(Icons.dns_outlined),
        title: const Text('Video server'),
        subtitle: Text(baseUrl),
        trailing: const Icon(Icons.edit),
        onTap: onEditServer,
      ),
      const ListTile(
        leading: Icon(Icons.help_outline),
        title: Text('Help center'),
      ),
      const ListTile(
        leading: Icon(Icons.privacy_tip_outlined),
        title: Text('Privacy policy'),
      ),
    ],
  );
}

class ConnectPage extends StatefulWidget {
  const ConnectPage({super.key});
  @override
  State<ConnectPage> createState() => _ConnectPageState();
}

class _ConnectPageState extends State<ConnectPage> {
  final url = TextEditingController(text: 'http://192.168.31.155:3000');
  final event = TextEditingController();
  @override
  Widget build(BuildContext c) => Scaffold(
    body: Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.live_tv, size: 72),
            Text('Vivent', style: Theme.of(c).textTheme.displaySmall),
            const SizedBox(height: 24),
            TextField(
              controller: url,
              decoration: const InputDecoration(
                labelText: 'Control-plane URL',
                helperText:
                    'Physical phone: computer Wi-Fi IP · Emulator: 10.0.2.2',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: event,
              decoration: const InputDecoration(
                labelText: 'Event ID to watch (optional)',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 16),
            FilledButton(
              onPressed: () => Navigator.push(
                c,
                MaterialPageRoute(
                  builder: (_) => HomePage(
                    ViventClient(baseUrl: url.text.trim()),
                    event.text.trim(),
                  ),
                ),
              ),
              child: const Text('Continue'),
            ),
          ],
        ),
      ),
    ),
  );
}

class HomePage extends StatelessWidget {
  final ViventClient client;
  final String eventId;
  const HomePage(this.client, this.eventId, {super.key});
  @override
  Widget build(BuildContext c) => Scaffold(
    appBar: AppBar(title: const Text('Vivent')),
    body: Padding(
      padding: const EdgeInsets.all(20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (eventId.isNotEmpty)
            FilledButton.icon(
              onPressed: () => Navigator.push(
                c,
                MaterialPageRoute(builder: (_) => WatchPage(client, eventId)),
              ),
              icon: const Icon(Icons.play_arrow),
              label: Text('Watch $eventId'),
            ),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            onPressed: () => Navigator.push(
              c,
              MaterialPageRoute(builder: (_) => HostPage(client)),
            ),
            icon: const Icon(Icons.video_call),
            label: const Text('Host an event'),
          ),
        ],
      ),
    ),
  );
}

class HostPage extends StatefulWidget {
  final ViventClient client;
  const HostPage(this.client, {super.key});
  @override
  State<HostPage> createState() => _HostPageState();
}

class _HostPageState extends State<HostPage> {
  final title = TextEditingController(), host = TextEditingController();
  ViventEvent? event;
  List<ViventEvent> myEvents = [];
  final cameraTokens = <String, String>{};
  final email = TextEditingController(),
      password = TextEditingController(),
      accountName = TextEditingController();
  bool signedIn = false, registering = false, busy = false;
  bool registrationEnabled = false;
  @override
  void initState() {
    super.initState();
    widget.client
        .registrationEnabled()
        .then((enabled) {
          if (mounted) setState(() => registrationEnabled = enabled);
        })
        .catchError((Object _) {});
  }

  String? error;
  Future<void> login() async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      if (registering) {
        await widget.client.auth.register(
          name: accountName.text.trim(),
          email: email.text.trim(),
          password: password.text,
        );
      } else {
        await widget.client.auth.signIn(
          email: email.text.trim(),
          password: password.text,
        );
      }
      final existing = await widget.client.events.mine();
      if (mounted) {
        setState(() {
          myEvents = existing;
          signedIn = true;
          password.clear();
        });
      }
    } catch (e) {
      if (mounted) setState(() => error = friendlyError(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> create() async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final created = await widget.client.events.create(
        title: title.text.trim(),
        hostName: host.text.trim(),
      );
      if (mounted) setState(() => event = created);
    } catch (e) {
      if (mounted) setState(() => error = friendlyError(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> action(bool end) async {
    try {
      setState(() => error = null);
      event = end
          ? await widget.client.events.end(event!.eventId)
          : await widget.client.events.start(event!.eventId);
      setState(() => error = null);
    } catch (e) {
      setState(() => error = friendlyError(e));
    }
  }

  Future<void> openBroadcast() async {
    await action(false);
    if (!mounted || error != null || event == null || event!.state.isOver) {
      return;
    }
    final camera = ViventClient(baseUrl: widget.client.baseUrl);
    try {
      ViventDeviceSession session;
      final saved = cameraTokens[event!.eventId];
      if (saved != null) {
        camera.auth.restore(saved);
        session = await camera.devices.session();
      } else {
        final invitation = await widget.client.devices.invite(
          event!.eventId,
          'Host phone',
        );
        session = await camera.devices.connect(
          inviteToken: invitation['inviteToken'] as String,
          deviceName: 'Host phone',
        );
        cameraTokens[event!.eventId] = camera.token!;
      }
      if (!mounted) {
        camera.close();
        return;
      }
      await Navigator.push(
        context,
        MaterialPageRoute(
          builder: (_) => DeviceCameraPage(client: camera, session: session),
        ),
      );
    } catch (e) {
      cameraTokens.remove(event!.eventId);
      camera.close();
      if (mounted) setState(() => error = friendlyError(e));
    }
  }

  Future<void> shareInvitation() async {
    final current = event;
    if (current == null) return;
    final link =
        '${widget.client.baseUrl}/watch.html?event=${Uri.encodeComponent(current.eventId)}';
    await SharePlus.instance.share(
      ShareParams(
        subject: current.title,
        text: 'Join "${current.title}" hosted by ${current.hostName}.\n$link',
      ),
    );
  }

  @override
  Widget build(BuildContext c) => Scaffold(
    appBar: AppBar(title: const Text('Host event')),
    body: ListView(
      padding: const EdgeInsets.all(20),
      children: [
        if (!signedIn) ...[
          Text(
            registering ? 'Create your host account' : 'Sign in to host',
            style: Theme.of(c).textTheme.headlineSmall,
          ),
          if (registering)
            TextField(
              controller: accountName,
              decoration: const InputDecoration(labelText: 'Your name'),
            ),
          TextField(
            controller: email,
            keyboardType: TextInputType.emailAddress,
            decoration: const InputDecoration(labelText: 'Email'),
          ),
          TextField(
            controller: password,
            obscureText: true,
            decoration: const InputDecoration(
              labelText: 'Password',
              helperText: 'At least 12 characters for a new account',
            ),
          ),
          FilledButton(
            onPressed: busy ? null : login,
            child: Text(registering ? 'Create account' : 'Sign in'),
          ),
          if (registrationEnabled)
            TextButton(
              onPressed: busy
                  ? null
                  : () => setState(() => registering = !registering),
              child: Text(
                registering
                    ? 'Already registered? Sign in'
                    : 'Create an account',
              ),
            ),
          if (!registrationEnabled)
            const Text('Contact your administrator to create an account.'),
        ] else if (event == null) ...[
          if (myEvents.isNotEmpty) ...[
            Text('Your events', style: Theme.of(c).textTheme.titleLarge),
            for (final item in myEvents)
              ListTile(
                title: Text(item.title),
                subtitle: Text(item.state.name),
                trailing: const Icon(Icons.arrow_forward),
                onTap: () => setState(() => event = item),
              ),
            const Divider(),
          ],
          Text('Create an event', style: Theme.of(c).textTheme.titleLarge),
          TextField(
            controller: title,
            decoration: const InputDecoration(labelText: 'Celebration title'),
          ),
          TextField(
            controller: host,
            decoration: const InputDecoration(labelText: 'Host name'),
          ),
          FilledButton(
            onPressed: busy ? null : create,
            child: Text(busy ? 'Creating…' : 'Create event'),
          ),
        ] else ...[
          Text(event!.title, style: Theme.of(c).textTheme.headlineSmall),
          SelectableText('Event ID: ${event!.eventId}'),
          const SizedBox(height: 8),
          OutlinedButton.icon(
            onPressed: shareInvitation,
            icon: const Icon(Icons.share),
            label: const Text('Share live link'),
          ),
          Text('Status: ${event!.state.name}'),
          OutlinedButton(
            onPressed: event!.state.isOver ? null : () => action(false),
            child: const Text('Start event for connected cameras'),
          ),
          HostDevicesPanel(
            key: ValueKey(event!.eventId),
            client: widget.client,
            eventId: event!.eventId,
            ended: event!.state.isOver,
          ),
          const SizedBox(height: 12),
          if (event!.ingest?.rtmp?.combined != null)
            SelectableText('RTMP ingest:\n${event!.ingest!.rtmp!.combined}'),
          const SizedBox(height: 12),
          FilledButton.icon(
            onPressed: event!.state.isOver ? null : openBroadcast,
            icon: const Icon(Icons.videocam),
            label: const Text('Start broadcast'),
          ),
          OutlinedButton(
            onPressed: event!.state.isOver
                ? null
                : () async {
                    final confirmed = await showDialog<bool>(
                      context: context,
                      builder: (context) => AlertDialog(
                        title: const Text('End this event?'),
                        content: const Text(
                          'All cameras and viewers will be disconnected. This cannot be undone.',
                        ),
                        actions: [
                          TextButton(
                            onPressed: () => Navigator.pop(context, false),
                            child: const Text('Cancel'),
                          ),
                          FilledButton(
                            onPressed: () => Navigator.pop(context, true),
                            child: const Text('End event'),
                          ),
                        ],
                      ),
                    );
                    if (confirmed == true && mounted) action(true);
                  },
            child: const Text('End event'),
          ),
        ],
        if (error != null)
          Text(error!, style: const TextStyle(color: Colors.red)),
      ],
    ),
  );
}

class CameraPublishPage extends StatefulWidget {
  final ViventClient client;
  final String eventId;
  final int? preferredSourceId;
  const CameraPublishPage(
    this.client,
    this.eventId, {
    this.preferredSourceId,
    super.key,
  });
  @override
  State<CameraPublishPage> createState() => _CameraPublishPageState();
}

class _CameraPublishPageState extends State<CameraPublishPage> {
  final preview = RTCVideoRenderer();
  List<ViventSource> sources = [];
  ViventSource? selected;
  MediaStream? stream;
  RTCPeerConnection? peer;
  String status = 'Choose a feed for this device';
  @override
  void initState() {
    super.initState();
    preview.initialize();
    load();
  }

  Future<void> load() async {
    try {
      final result = await widget.client.events.sources(
        widget.eventId,
        withCredentials: true,
      );
      if (mounted) {
        setState(() {
          sources = result.sources;
          selected = sources.isEmpty
              ? null
              : sources
                        .where((s) => s.id == widget.preferredSourceId)
                        .firstOrNull ??
                    sources.first;
        });
      }
    } catch (e) {
      if (mounted) setState(() => status = friendlyError(e));
    }
  }

  Future<void> start() async {
    try {
      setState(() => status = 'Opening camera…');
      await widget.client.events.start(widget.eventId);
      stream = await navigator.mediaDevices.getUserMedia({
        'audio': true,
        'video': {'facingMode': 'environment', 'width': 1280, 'height': 720},
      });
      preview.srcObject = stream;
      peer = await createPeerConnection({
        'iceServers': [
          {'urls': 'stun:stun.l.google.com:19302'},
        ],
      });
      for (final track in stream!.getTracks()) {
        await peer!.addTrack(track, stream!);
      }
      final offer = await peer!.createOffer();
      await peer!.setLocalDescription(offer);
      await Future<void>.delayed(const Duration(seconds: 2));
      final local = await peer!.getLocalDescription();
      final source = selected!;
      final answer = source.isPrimary
          ? await widget.client.events.webrtcOffer(widget.eventId, local!.sdp!)
          : await widget.client.events.sourceWebrtcOffer(
              widget.eventId,
              source.id,
              local!.sdp!,
            );
      await peer!.setRemoteDescription(
        RTCSessionDescription(answer.sdp, 'answer'),
      );
      if (mounted) setState(() => status = 'LIVE · ${source.label}');
    } catch (e) {
      await stop();
      if (mounted) setState(() => status = friendlyError(e));
    }
  }

  Future<void> stop() async {
    await peer?.close();
    peer = null;
    for (final track in stream?.getTracks() ?? <MediaStreamTrack>[]) {
      track.stop();
    }
    stream = null;
    preview.srcObject = null;
  }

  @override
  void dispose() {
    stop();
    preview.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext c) => Scaffold(
    appBar: AppBar(title: const Text('Phone camera')),
    body: Padding(
      padding: const EdgeInsets.all(16),
      child: Column(
        children: [
          Expanded(
            child: ClipRRect(
              borderRadius: BorderRadius.circular(18),
              child: Container(
                color: Colors.black,
                child: RTCVideoView(
                  preview,
                  mirror: false,
                  objectFit: RTCVideoViewObjectFit.RTCVideoViewObjectFitCover,
                ),
              ),
            ),
          ),
          const SizedBox(height: 12),
          DropdownButtonFormField<ViventSource>(
            initialValue: selected,
            decoration: const InputDecoration(
              labelText: 'This phone publishes as',
            ),
            items: sources
                .map(
                  (s) => DropdownMenuItem(
                    value: s,
                    child: Text('${s.label}${s.isPrimary ? ' · primary' : ''}'),
                  ),
                )
                .toList(),
            onChanged: peer == null
                ? (s) => setState(() => selected = s)
                : null,
          ),
          const SizedBox(height: 8),
          Text(status),
          const SizedBox(height: 8),
          FilledButton(
            onPressed: selected == null || peer != null ? null : start,
            child: const Text('Go live'),
          ),
          if (peer != null)
            OutlinedButton(
              onPressed: () async {
                await stop();
                if (mounted) setState(() => status = 'Stopped');
              },
              child: const Text('Stop camera'),
            ),
        ],
      ),
    ),
  );
}

class WatchPage extends StatefulWidget {
  final ViventClient client;
  final String eventId;
  const WatchPage(this.client, this.eventId, {super.key});
  @override
  State<WatchPage> createState() => _WatchPageState();
}

class _WatchPageState extends State<WatchPage> {
  late final ViventViewerSession session;
  VideoPlayerController? player;
  String? loaded;
  @override
  void initState() {
    super.initState();
    session = widget.client.watch(widget.eventId)..addListener(changed);
    session.start();
  }

  Future<void> changed() async {
    final url = session.hlsUrl;
    if (url == null && loaded != null) {
      loaded = null;
      await player?.dispose();
      player = null;
    }
    if (url != null && url != loaded) {
      loaded = url;
      await player?.dispose();
      final p = VideoPlayerController.networkUrl(Uri.parse(url));
      await p.initialize();
      if (mounted) {
        setState(() => player = p);
        p.play();
      }
    }
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    session.removeListener(changed);
    session.leaveAndDispose();
    player?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext c) => Scaffold(
    appBar: AppBar(title: Text(widget.eventId)),
    body: Center(
      child:
          session.status == ViventViewerStatus.playing &&
              player?.value.isInitialized == true
          ? AspectRatio(
              aspectRatio: player!.value.aspectRatio,
              child: VideoPlayer(player!),
            )
          : Text(
              session.status == ViventViewerStatus.ended
                  ? 'This celebration has ended.'
                  : 'Waiting for the host to go live…',
            ),
    ),
  );
}
