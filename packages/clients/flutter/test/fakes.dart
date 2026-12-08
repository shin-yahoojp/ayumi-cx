import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:ayumi/ayumi.dart';
import 'package:flutter/widgets.dart';

class FakeClock {
  FakeClock(this.now);

  int now;
}

class FakeTimer implements Timer {
  FakeTimer(this.due, this.callback, this.order);

  final int due;
  final void Function() callback;
  final int order;
  bool _active = true;

  @override
  void cancel() {
    _active = false;
  }

  @override
  bool get isActive => _active;

  @override
  int get tick => 0;
}

class FakeTimers {
  FakeTimers(this.clock);

  final FakeClock clock;
  final List<FakeTimer> _timers = [];
  int _order = 0;

  Timer create(Duration delay, void Function() callback) {
    _order += 1;
    final timer = FakeTimer(clock.now + delay.inMilliseconds, callback, _order);
    _timers.add(timer);
    return timer;
  }

  List<FakeTimer> get active => _timers.where((t) => t.isActive).toList();

  void advance(int ms) {
    final target = clock.now + ms;
    while (true) {
      final due = active.where((t) => t.due <= target).toList()
        ..sort((a, b) {
          final byDue = a.due.compareTo(b.due);
          return byDue != 0 ? byDue : a.order.compareTo(b.order);
        });
      if (due.isEmpty) break;
      final next = due.first;
      clock.now = max(clock.now, next.due);
      next.cancel();
      next.callback();
    }
    clock.now = target;
  }
}

class FakeStore implements AyumiStore {
  final Map<String, String> values = {};
  int failingQueueWrites = 0;
  int queueWrites = 0;

  @override
  Future<void> load() async {}

  @override
  String? read(String key) => values[key];

  @override
  Future<bool> write(String key, String value) async {
    if (key == 'ayumi.q') {
      queueWrites += 1;
      if (failingQueueWrites > 0) {
        failingQueueWrites -= 1;
        return false;
      }
    }
    values[key] = value;
    return true;
  }

  @override
  Future<bool> remove(String key) async {
    values.remove(key);
    return true;
  }

  List<Map<String, Object?>> get queue {
    final text = values['ayumi.q'];
    if (text == null) return const [];
    return (jsonDecode(text) as List<Object?>).cast<Map<String, Object?>>();
  }
}

class SentRequest {
  SentRequest(this.url, this.body, this.completer);

  final Uri url;
  final Map<String, Object?> body;
  final Completer<AyumiResponse> completer;

  String get path => url.path;
  List<Map<String, Object?>> get events =>
      (body['events']! as List<Object?>).cast<Map<String, Object?>>();
  List<String> get types => events.map((e) => e['type']! as String).toList();

  void reply(int status, {String? body, String? retryAfter}) {
    completer.complete(
      AyumiResponse(status, body: body, retryAfter: retryAfter),
    );
  }

  void accept({List<Map<String, Object?>> messages = const []}) {
    reply(
      200,
      body: jsonEncode({
        'accepted': events.length,
        'rejected': <Object?>[],
        'warnings': <Object?>[],
        'messages': messages,
      }),
    );
  }

  void fail() {
    completer.completeError(const SocketExceptionStub());
  }
}

class SocketExceptionStub implements Exception {
  const SocketExceptionStub();
}

class FakeTransport implements AyumiTransport {
  final List<SentRequest> requests = [];

  @override
  Future<AyumiResponse> post(Uri url, String body) {
    final completer = Completer<AyumiResponse>();
    requests.add(
      SentRequest(url, jsonDecode(body) as Map<String, Object?>, completer),
    );
    return completer.future;
  }

  List<SentRequest> get open =>
      requests.where((r) => !r.completer.isCompleted).toList();
}

class FakeSurface implements AyumiSurface {
  FakeSurface(this.request, this.listener);

  final AyumiSurfaceRequest request;
  final AyumiSurfaceListener listener;
  final List<AyumiBridgeReady> shown = [];
  bool disposed = false;

  @override
  void show(AyumiBridgeReady ready) {
    shown.add(ready);
  }

  @override
  void dispose() {
    disposed = true;
  }

  void ready() => listener.onBridgeMessage(
        '{"type":"ready","x":10,"y":20,"width":300,"height":200}',
      );

  void click({String? label, int? link}) => listener.onBridgeMessage(
        jsonEncode({'type': 'click', 'label': label, 'link': link}),
      );

  void dismiss() => listener.onBridgeMessage('{"type":"dismiss"}');
}

class Harness {
  Harness({
    FakeStore? store,
    int startMs = 1796203800000,
    TargetPlatform? platform = TargetPlatform.android,
  })  : store = store ?? FakeStore(),
        clock = FakeClock(startMs) {
    timers = FakeTimers(clock);
    ayumi = Ayumi.withEnvironment(
      AyumiEnvironment(
        store: this.store,
        transport: transport,
        timer: (delay, callback) => timers.create(delay, callback),
        now: () => clock.now,
        random: Random(7),
        surfaces: (request, listener) {
          if (!surfacesAvailable) return null;
          final surface = FakeSurface(request, listener);
          surfaces.add(surface);
          return surface;
        },
        device: () =>
            const AyumiDeviceInfo(locale: 'ja-JP', deviceType: 'mobile'),
        log: logs.add,
        foreground: () => startsInForeground,
        lifecycle: (observer) => lifecycle = observer,
        readable: () => readable.future,
        platform: platform,
      ),
    );
  }

  final FakeStore store;
  final FakeClock clock;
  late final FakeTimers timers;
  final FakeTransport transport = FakeTransport();
  final List<FakeSurface> surfaces = [];
  final List<String> logs = [];
  bool surfacesAvailable = true;
  bool startsInForeground = true;
  Completer<void> readable = Completer<void>()..complete();
  WidgetsBindingObserver? lifecycle;
  late final Ayumi ayumi;

  static const AyumiConfig config = AyumiConfig(
    endpoint: 'https://ayumi.example.com',
    iosClientKey: 'ck_ios_test',
    androidClientKey: 'ck_android_test',
    timezone: 'Asia/Tokyo',
    appVersion: '2.1.0',
    linkSchemes: ['exampleapp'],
  );

  Future<void> start([AyumiConfig configuration = config]) async {
    await ayumi.start(configuration);
    await settle();
  }

  Future<void> settle() async {
    for (var i = 0; i < 10; i += 1) {
      await Future<void>.delayed(Duration.zero);
    }
  }

  void background() =>
      lifecycle!.didChangeAppLifecycleState(AppLifecycleState.paused);

  void foreground() =>
      lifecycle!.didChangeAppLifecycleState(AppLifecycleState.resumed);

  Future<void> drain() async {
    for (var round = 0; round < 50; round += 1) {
      final open = transport.open;
      if (open.isEmpty) return;
      for (final request in open) {
        request.accept();
      }
      await settle();
    }
  }

  SentRequest get last => transport.requests.last;

  List<Map<String, Object?>> get allSentEvents =>
      transport.requests.expand((r) => r.events).toList();
}

Map<String, Object?> variantMessage(
  String campaignId, {
  String? variantId = 'var_1',
  String coexistence = 'exclusive',
  String position = 'center',
  Map<String, Object?> trigger = const {'type': 'immediate'},
  bool backdrop = true,
  bool dismissOnBackdrop = true,
  List<String> links = const [],
  String? system,
}) =>
    {
      'campaignId': campaignId,
      'variantId': system != null ? 'system' : variantId,
      'token': system != null ? '' : 'tok.$campaignId',
      'coexistence': system != null ? 'parallel' : coexistence,
      'trigger': trigger,
      'layout': variantId == null && system == null
          ? null
          : {
              'position': position,
              'backdrop': backdrop,
              'dismissOnBackdrop': dismissOnBackdrop,
              'closeButton': true,
            },
      'content': variantId == null && system == null
          ? null
          : {
              'document': '<!doctype html><html><body>hello</body></html>',
              'links': links,
            },
      if (system != null) 'system': system,
    };
