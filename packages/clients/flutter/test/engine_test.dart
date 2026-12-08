import 'dart:async';
import 'dart:convert';

import 'package:ayumi/ayumi.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:webview_flutter/webview_flutter.dart';

import 'fakes.dart';

const int minute = 60 * 1000;

class CountingStore extends FakeStore {
  int loads = 0;
  int reads = 0;

  @override
  Future<void> load() async {
    loads += 1;
  }

  @override
  String? read(String key) {
    reads += 1;
    return super.read(key);
  }
}

const AyumiConfig screensOff = AyumiConfig(
  endpoint: 'https://ayumi.example.com',
  androidClientKey: 'ck_android_test',
  autoScreenTracking: false,
);

Future<Harness> startedOnScreen(
  String screen, {
  AyumiConfig config = Harness.config,
  FakeStore? store,
}) async {
  final h = Harness(store: store);
  await h.start(config);
  h.ayumi.screen(screen);
  await h.settle();
  return h;
}

void main() {
  group('start-up and the request envelope', () {
    test('a first launch starts a session and decides for the first screen',
        () async {
      final h = await startedOnScreen('Home');
      expect(h.transport.requests, hasLength(1));
      final request = h.last;
      expect(request.url.toString(), 'https://ayumi.example.com/v1/decide');
      expect(request.types, ['session_start', 'app_foreground', 'screen_view']);
      final body = request.body;
      expect(body['clientKey'], 'ck_android_test');
      expect(body['visitorId'], matches(RegExp(r'^[a-z0-9-]{16,64}$')));
      expect(body['platform'], 'android');
      expect(body['clientVersion'], '1.0.0');
      expect(body['clientTime'], AyumiRules.formatTimestamp(h.clock.now));
      expect(body['device'], {
        'locale': 'ja-JP',
        'timezone': 'Asia/Tokyo',
        'deviceType': 'mobile',
        'appVersion': '2.1.0',
      });
      expect(body['sessionId'], request.events.first['sessionId']);
      expect(body['location'], {
        'kind': 'screen',
        'screen': {'name': 'Home'},
      });
      expect(body.containsKey('previewCode'), isFalse);
      for (final event in request.events) {
        expect(event['id'], matches(RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4')));
        expect(event['timestamp'], AyumiRules.formatTimestamp(h.clock.now));
        expect(event['sessionId'], body['sessionId']);
      }
      expect(request.events.last['screen'], {'name': 'Home'});
    });

    test('device fields that do not fit their limits are omitted', () async {
      final h = await startedOnScreen(
        'Home',
        config: const AyumiConfig(
          endpoint: 'https://ayumi.example.com/base/',
          androidClientKey: 'ck_android_test',
          timezone: 'Not a zone!',
          appVersion: '123456789012345678901234567890123',
        ),
      );
      expect(h.last.url.toString(), 'https://ayumi.example.com/base/v1/decide');
      expect(
          h.last.body['device'], {'locale': 'ja-JP', 'deviceType': 'mobile'});
    });

    test('an endpoint that is not https or loopback keeps the client inactive',
        () async {
      for (final endpoint in [
        'http://ayumi.example.com',
        'ftp://ayumi.example.com',
        'https://user@ayumi.example.com',
        'https://ayumi.example.com/?k=1',
        'not a url',
      ]) {
        final h = Harness();
        await h.start(AyumiConfig(endpoint: endpoint, androidClientKey: 'ck'));
        h.ayumi.screen('Home');
        h.ayumi.record('signup');
        await h.settle();
        expect(h.transport.requests, isEmpty, reason: endpoint);
        expect(h.store.values, isEmpty, reason: endpoint);
      }
    });

    test('loopback endpoints may use http', () async {
      for (final endpoint in [
        'http://localhost:8787',
        'http://127.0.0.1:8787',
        'http://[::1]:8787',
      ]) {
        final h = Harness();
        await h.start(AyumiConfig(endpoint: endpoint, androidClientKey: 'ck'));
        h.ayumi.screen('Home');
        await h.settle();
        expect(h.transport.requests, hasLength(1), reason: endpoint);
      }
    });

    test('sends the platform it runs on with the client key of that platform',
        () async {
      for (final (platform, name) in [
        (TargetPlatform.iOS, 'ios'),
        (TargetPlatform.android, 'android'),
      ]) {
        final h = Harness(platform: platform);
        await h.start();
        h.ayumi.screen('Home');
        await h.settle();
        expect(h.last.body['platform'], name, reason: name);
        expect(h.last.body['clientKey'], 'ck_${name}_test', reason: name);
      }
    });

    test('stays inactive on a target that is not iOS or Android', () async {
      for (final platform in [
        TargetPlatform.macOS,
        TargetPlatform.windows,
        TargetPlatform.linux,
        TargetPlatform.fuchsia,
        null,
      ]) {
        final store = CountingStore();
        final h = Harness(store: store, platform: platform);
        h.ayumi.record('early');
        h.ayumi.optOut();
        await h.start(const AyumiConfig(
          endpoint: 'https://ayumi.example.com',
          iosClientKey: 'ck_ios_test',
          androidClientKey: 'ck_android_test',
          debug: true,
        ));
        h.ayumi.screen('Home');
        h.ayumi.record('signup');
        h.ayumi.optIn();
        h.ayumi.flush();
        await h.settle();
        expect(h.transport.requests, isEmpty, reason: '$platform');
        expect(store.loads, 0, reason: '$platform');
        expect(store.reads, 0, reason: '$platform');
        expect(store.values, isEmpty, reason: '$platform');
        expect(h.lifecycle, isNull, reason: '$platform');
        expect(h.logs, ['Ayumi: inactive, this target is not iOS or Android']);
      }
    });

    test('stays inactive without the client key of the running platform',
        () async {
      for (final (platform, config) in [
        (
          TargetPlatform.iOS,
          const AyumiConfig(
            endpoint: 'https://ayumi.example.com',
            androidClientKey: 'ck_android_test',
            debug: true,
          ),
        ),
        (
          TargetPlatform.android,
          const AyumiConfig(
            endpoint: 'https://ayumi.example.com',
            iosClientKey: 'ck_ios_test',
            debug: true,
          ),
        ),
      ]) {
        final store = CountingStore();
        final h = Harness(store: store, platform: platform);
        h.ayumi.record('early');
        await h.start(config);
        h.ayumi.screen('Home');
        await h.settle();
        expect(h.transport.requests, isEmpty, reason: '$platform');
        expect(store.reads, 0, reason: '$platform');
        expect(store.values, isEmpty, reason: '$platform');
        final name = platform == TargetPlatform.iOS ? 'ios' : 'android';
        expect(h.logs, ['Ayumi: inactive, no client key for $name']);
      }
    });

    test('an inactive client logs nothing without debug', () async {
      final h = Harness(platform: TargetPlatform.macOS);
      await h.start();
      h.ayumi.screen('Home');
      await h.settle();
      expect(h.transport.requests, isEmpty);
      expect(h.logs, isEmpty);
    });

    test('calls made before start are executed after it, in order', () async {
      final h = Harness();
      h.ayumi.record('early', properties: {'n': 1});
      h.ayumi.screen('Home');
      await h.start();
      expect(h.last.types,
          ['session_start', 'app_foreground', 'custom', 'screen_view']);
      expect(h.last.events[2]['name'], 'early');
    });

    test('a full start-up buffer never drops optOut', () async {
      final h = Harness();
      for (var i = 0; i < 200; i += 1) {
        h.ayumi.record('tap');
      }
      h.ayumi.optOut();
      await h.start();
      expect(h.store.values, {'ayumi.c': 'denied'});
      final sentBeforeOptOut = h.transport.requests.length;
      for (final request in List.of(h.transport.requests)) {
        request.accept();
      }
      h.timers.advance(6000);
      await h.settle();
      h.ayumi.record('after');
      h.ayumi.flush();
      h.timers.advance(6000);
      await h.settle();
      expect(h.store.values, {'ayumi.c': 'denied'});
      expect(h.transport.requests, hasLength(sentBeforeOptOut));
    });

    test('a full start-up buffer keeps reset and optIn in order', () async {
      final store = FakeStore()..values['ayumi.c'] = 'denied';
      final h = Harness(store: store);
      for (var i = 0; i < 200; i += 1) {
        h.ayumi.record('tap');
      }
      h.ayumi.optIn();
      h.ayumi.reset();
      h.ayumi.screen('Home');
      await h.start();
      expect(h.store.values['ayumi.c'], 'granted');
      expect(h.store.values['ayumi.v'], isNotNull);
    });

    test('nothing is read, written or sent until the state is readable',
        () async {
      final store = CountingStore();
      final h = Harness(store: store)..readable = Completer<void>();
      h.ayumi.record('early');
      final started = h.ayumi.start(Harness.config);
      await h.settle();
      h.ayumi.screen('Home');
      h.ayumi.flush();
      await h.settle();
      expect(store.loads, 0);
      expect(store.reads, 0);
      expect(store.values, isEmpty);
      expect(h.transport.requests, isEmpty);
      h.readable.complete();
      await started;
      await h.settle();
      expect(store.loads, 1);
      expect(h.last.types,
          ['session_start', 'app_foreground', 'custom', 'screen_view']);
    });

    test('an optOut made while waiting for readable state takes effect',
        () async {
      final h = Harness()..readable = Completer<void>();
      final started = h.ayumi.start(Harness.config);
      await h.settle();
      h.ayumi.optOut();
      h.ayumi.screen('Home');
      h.ayumi.record('later');
      h.readable.complete();
      await started;
      await h.settle();
      h.timers.advance(6000);
      await h.settle();
      expect(h.store.values, {'ayumi.c': 'denied'});
      expect(h.transport.requests, isEmpty);
    });

    Future<Harness> offlineRun() async {
      final previous = Harness();
      await previous.start();
      previous.ayumi.screen('Home');
      for (var i = 0; i < 16; i += 1) {
        previous.ayumi.record('offline_$i');
      }
      previous.background();
      await previous.settle();
      final stored = jsonDecode(previous.store.values['ayumi.q']!) as List;
      expect(stored, hasLength(20));
      expect(previous.store.values['ayumi.l'], isNotNull);
      return previous;
    }

    test('a kept optOut stops the queue the last run left before any send',
        () async {
      final previous = await offlineRun();
      final store = FakeStore()..values.addAll(previous.store.values);
      final h = Harness(store: store, startMs: previous.clock.now + 60000);
      h.ayumi.optOut();
      await h.start();
      expect(h.transport.requests, isEmpty);
      expect(h.store.values, {'ayumi.c': 'denied'});
      h.timers.advance(60000);
      await h.settle();
      expect(h.transport.requests, isEmpty);
    });

    test('delivery held during the replay starts once the kept calls ran',
        () async {
      final previous = await offlineRun();
      final store = FakeStore()..values.addAll(previous.store.values);
      final h = Harness(store: store, startMs: previous.clock.now + 60000);
      h.ayumi.record('kept');
      await h.start();
      expect(h.transport.requests, hasLength(1));
    });

    test('a second start is ignored', () async {
      final h = await startedOnScreen('Home');
      await h.ayumi.start(Harness.config);
      await h.settle();
      expect(h.transport.requests, hasLength(1));
    });
  });

  group('validation before queuing', () {
    test('invalid names, properties and user ids are dropped', () async {
      final h = await startedOnScreen('Home');
      h.last.accept();
      await h.settle();
      h.ayumi.record('ayumi_reserved');
      h.ayumi.record('1bad');
      h.ayumi.record('ok', properties: {'bad-key': 1});
      h.ayumi.record('ok', properties: {'when': DateTime(2026)});
      h.ayumi.record('ok', properties: {'n': double.nan});
      h.ayumi.record('ok', properties: {'n': 9007199254740992});
      h.ayumi.setUser('   ');
      h.ayumi.setUser('user-1', proof: 'has space');
      h.ayumi.setUser('user-1', profile: {'constructor': 'x'});
      h.ayumi.setProfile({'note': 'x' * 257});
      h.ayumi.screen('Bad\tname');
      h.timers.advance(5000);
      await h.settle();
      expect(h.transport.requests, hasLength(1));
      expect(h.store.queue, isEmpty);
    });

    test('valid calls are queued with their normalized values', () async {
      final h = await startedOnScreen('Home');
      h.last.accept();
      await h.settle();
      h.ayumi.record('purchase', properties: {'plan': 'pro', 'seats': 3});
      h.ayumi.recordEvent(_Signup());
      h.ayumi.setProfile({'tier': 'gold'});
      h.ayumi.setUser('  user-42  ',
          proof: 'v1.1800000000.abc_DEF-123', profile: {'band': 2});
      await h.settle();
      final request = h.last;
      expect(request.path, '/v1/events');
      expect(request.types, ['custom', 'custom', 'profile_set', 'user_link']);
      expect(request.events[0]['properties'], {'plan': 'pro', 'seats': 3});
      expect(request.events[1]['name'], 'signup');
      expect(request.events[1]['properties'], {'source': 'banner'});
      expect(request.events[2]['profile'], {'tier': 'gold'});
      expect(request.events[3]['userId'], 'user-42');
      expect(request.events[3]['proof'], 'v1.1800000000.abc_DEF-123');
      expect(request.events[3]['profile'], {'band': 2});
    });

    test('a custom event without properties carries no properties field',
        () async {
      final h = await startedOnScreen('Home');
      h.last.accept();
      await h.settle();
      h.ayumi.record('tap');
      h.ayumi.flush();
      await h.settle();
      expect(h.last.events.single.containsKey('properties'), isFalse);
    });
  });

  group('delivery state machine', () {
    test('2xx removes the batch and resets the failure count', () async {
      final h = await startedOnScreen('Home');
      h.last.reply(503);
      await h.settle();
      h.timers.advance(1200);
      await h.settle();
      expect(h.transport.requests, hasLength(2));
      h.last.accept();
      await h.settle();
      h.ayumi.record('a');
      h.ayumi.flush();
      await h.settle();
      expect(h.last.types, ['custom']);
      h.last.reply(500);
      await h.settle();
      final pending = h.timers.active.map((t) => t.due - h.clock.now).toList();
      expect(pending.any((d) => d >= 800 && d <= 1200), isTrue);
    });

    test('network errors, 408, 429 and 5xx keep the events and back off',
        () async {
      for (final status in [0, 408, 429, 500, 503, 599]) {
        final h = await startedOnScreen('Home');
        final first = h.last;
        if (status == 0) {
          first.fail();
        } else {
          first.reply(status);
        }
        await h.settle();
        h.ayumi.flush();
        await h.settle();
        expect(h.transport.requests, hasLength(1), reason: '$status');
        h.timers.advance(1200);
        await h.settle();
        expect(h.transport.requests, hasLength(2), reason: '$status');
        expect(h.last.types, first.types, reason: '$status');
      }
    });

    test('the back-off doubles and Retry-After replaces it', () async {
      final h = await startedOnScreen('Home');
      h.last.reply(503);
      await h.settle();
      h.timers.advance(1200);
      await h.settle();
      h.last.reply(503);
      await h.settle();
      h.timers.advance(1500);
      await h.settle();
      expect(h.transport.requests, hasLength(2));
      h.timers.advance(1000);
      await h.settle();
      expect(h.transport.requests, hasLength(3));
      h.last.reply(429, retryAfter: '30');
      await h.settle();
      h.timers.advance(29999);
      await h.settle();
      expect(h.transport.requests, hasLength(3));
      h.timers.advance(6001);
      await h.settle();
      expect(h.transport.requests, hasLength(4));
    });

    test('other statuses, redirects included, drop the batch', () async {
      for (final status in [301, 302, 307, 308, 400, 401, 403, 404, 413]) {
        final h = await startedOnScreen('Home');
        h.last.reply(status);
        await h.settle();
        expect(h.store.queue, isEmpty, reason: '$status');
        h.timers.advance(60000);
        await h.settle();
        expect(h.transport.requests, hasLength(1), reason: '$status');
      }
    });

    test('one request is in flight; a flush while sending is remembered',
        () async {
      final h = await startedOnScreen('Home');
      h.ayumi.record('a');
      h.ayumi.flush();
      await h.settle();
      expect(h.transport.requests, hasLength(1));
      h.last.accept();
      await h.settle();
      expect(h.transport.requests, hasLength(2));
      expect(h.last.types, ['custom']);
    });

    test('a flush is requested 5 seconds after an event is queued', () async {
      final h = await startedOnScreen('Home');
      h.last.accept();
      await h.settle();
      h.ayumi.record('a');
      await h.settle();
      expect(h.transport.requests, hasLength(1));
      h.timers.advance(4999);
      await h.settle();
      expect(h.transport.requests, hasLength(1));
      h.timers.advance(1);
      await h.settle();
      expect(h.transport.requests, hasLength(2));
    });

    test('twenty queued events and protected events flush at once', () async {
      final h = await startedOnScreen('Home');
      h.last.accept();
      await h.settle();
      for (var i = 0; i < 20; i += 1) {
        h.ayumi.record('e$i');
      }
      await h.settle();
      expect(h.transport.requests, hasLength(2));
      expect(h.last.events, hasLength(20));
      h.last.accept();
      await h.settle();
      h.ayumi.setUser('user-1');
      await h.settle();
      expect(h.last.types, ['user_link']);
    });

    test('batches hold at most 20 events of one visitor', () async {
      final h = await startedOnScreen('Home');
      h.last.reply(503);
      await h.settle();
      for (var i = 0; i < 25; i += 1) {
        h.ayumi.record('e$i');
      }
      h.timers.advance(1200);
      await h.settle();
      expect(h.last.path, '/v1/events');
      expect(h.last.events, hasLength(20));
      h.last.accept();
      await h.settle();
      expect(h.last.path, '/v1/decide');
      expect(h.last.events, hasLength(8));
    });

    test('events older than seven days are not sent', () async {
      final store = FakeStore();
      final old = Harness(store: store);
      await old.start();
      old.ayumi.record('stale');
      old.background();
      await old.settle();
      final h =
          Harness(store: store, startMs: old.clock.now + 8 * 24 * 60 * minute);
      await h.start();
      h.ayumi.flush();
      await h.settle();
      final sent = h.allSentEvents.map((e) => e['type']).toList();
      expect(sent, isNot(contains('custom')));
    });
  });

  group('queue bounds and persistence', () {
    test('the queue keeps at most 1000 events and protects campaign events',
        () async {
      final h = await startedOnScreen('Home');
      h.last.reply(400);
      await h.settle();
      h.ayumi.setUser('user-1');
      await h.settle();
      h.last.reply(503);
      await h.settle();
      for (var i = 0; i < 1100; i += 1) {
        h.ayumi.record('e$i');
      }
      h.background();
      await h.settle();
      final queue = h.store.queue;
      expect(queue, hasLength(1000));
      final types = queue.map((e) => (e['e']! as Map)['type']).toList();
      expect(types.first, 'user_link');
      final names = queue.map((e) => (e['e']! as Map)['name']).toList();
      expect(names.whereType<String>().last, 'e1099');
      expect(names, isNot(contains('e0')));
    });

    test('the queue is bounded by serialized size', () async {
      final h = await startedOnScreen('Home');
      h.last.reply(400);
      await h.settle();
      h.ayumi.setUser('user-1');
      await h.settle();
      h.last.reply(503);
      await h.settle();
      for (var i = 0; i < 600; i += 1) {
        h.ayumi.record('big', properties: {'note': 'x' * 1000});
      }
      h.background();
      await h.settle();
      final text = h.store.values['ayumi.q']!;
      expect(text.length, lessThanOrEqualTo(524288));
      expect(h.store.queue.length, lessThan(600));
    });

    test('the queue is written at most once per second', () async {
      final h = await startedOnScreen('Home');
      final before = h.store.queueWrites;
      h.ayumi.record('a');
      h.ayumi.record('b');
      h.ayumi.record('c');
      await h.settle();
      expect(h.store.queueWrites, before);
      h.timers.advance(1000);
      await h.settle();
      expect(h.store.queueWrites, before + 1);
    });

    test('a failed write evicts once and retries, then drops the new event',
        () async {
      final h = await startedOnScreen('Home');
      h.last.reply(503);
      await h.settle();
      h.ayumi.record('a');
      h.store.failingQueueWrites = 1;
      h.background();
      await h.settle();
      final once = h.store.queue.map((e) => (e['e']! as Map)['type']).toList();
      expect(
          once, ['app_foreground', 'screen_view', 'custom', 'app_background']);
      h.store.failingQueueWrites = 2;
      h.ayumi.record('newest');
      h.timers.advance(1000);
      await h.settle();
      h.ayumi.record('after');
      h.timers.advance(1000);
      await h.settle();
      final names = h.store.queue.map((e) => (e['e']! as Map)['name']).toList();
      expect(names, contains('after'));
      expect(names, isNot(contains('newest')));
      final types = h.store.queue.map((e) => (e['e']! as Map)['type']);
      expect(types, isNot(contains('app_foreground')));
    });

    test('visitor, session and queue survive a restart under ayumi. keys',
        () async {
      final store = FakeStore();
      final first = await startedOnScreen('Home', store: store);
      first.last.reply(503);
      await first.settle();
      first.background();
      await first.settle();
      expect(
        store.values.keys.toSet(),
        {'ayumi.v', 'ayumi.s', 'ayumi.q', 'ayumi.l'},
      );
      final visitor = store.values['ayumi.v'];
      final second = Harness(store: store, startMs: first.clock.now + minute);
      await second.start();
      second.ayumi.screen('Home');
      await second.settle();
      expect(second.last.body['visitorId'], visitor);
      final types = second.last.types;
      expect(types.where((t) => t == 'session_start'), hasLength(1));
      expect(
          types,
          containsAllInOrder([
            'app_background',
            'screen_leave',
            'app_foreground',
            'screen_view'
          ]));
    });

    test('corrupt stored state is ignored', () async {
      final store = FakeStore()
        ..values['ayumi.v'] = 'NOT VALID'
        ..values['ayumi.s'] = '{"id":1}'
        ..values['ayumi.q'] = '[{"v":"x"},42,{"v":"aaaaaaaaaaaaaaaa","t":1,'
            '"e":{"id":"bbbbbbbbbbbbbbbb","type":"evil","sessionId":"cccccccccccccccc","timestamp":"x"}}]'
        ..values['ayumi.l'] = 'not json';
      final h = await startedOnScreen('Home', store: store);
      expect(h.last.body['visitorId'], isNot('NOT VALID'));
      expect(h.last.types, ['session_start', 'app_foreground', 'screen_view']);
    });
  });

  group('consent and opt-out', () {
    test('requireConsent without consent sends and stores nothing', () async {
      final h = await startedOnScreen(
        'Home',
        config: const AyumiConfig(
          endpoint: 'https://ayumi.example.com',
          androidClientKey: 'ck_android_test',
          requireConsent: true,
        ),
      );
      h.ayumi.record('a');
      h.ayumi.setUser('user-1');
      h.background();
      h.foreground();
      h.ayumi.flush();
      h.timers.advance(60000);
      await h.settle();
      expect(h.transport.requests, isEmpty);
      expect(h.store.values, isEmpty);
    });

    test('optIn starts a session, emits the view and decides', () async {
      final h = await startedOnScreen(
        'Home',
        config: const AyumiConfig(
          endpoint: 'https://ayumi.example.com',
          androidClientKey: 'ck_android_test',
          requireConsent: true,
        ),
      );
      h.ayumi.optIn();
      await h.settle();
      expect(h.store.values['ayumi.c'], 'granted');
      expect(h.last.path, '/v1/decide');
      expect(h.last.types, ['session_start', 'screen_view']);
      h.last.accept();
      await h.settle();
      h.ayumi.optIn();
      await h.settle();
      expect(h.transport.requests, hasLength(1));
    });

    test('optOut deletes everything but consent and ignores in-flight answers',
        () async {
      final h = await startedOnScreen('Home');
      final inFlight = h.last;
      h.ayumi.optOut();
      await h.settle();
      expect(h.store.values, {'ayumi.c': 'denied'});
      inFlight.accept(messages: [variantMessage('cmp_a')]);
      await h.settle();
      expect(h.surfaces, isEmpty);
      h.ayumi.record('a');
      h.ayumi.screen('Other');
      h.timers.advance(60000);
      await h.settle();
      expect(h.transport.requests, hasLength(1));
      expect(h.store.values, {'ayumi.c': 'denied'});
    });

    test('a stored denial holds across restarts until optIn', () async {
      final store = FakeStore()..values['ayumi.c'] = 'denied';
      final h = await startedOnScreen('Home', store: store);
      expect(h.transport.requests, isEmpty);
      h.ayumi.optIn();
      await h.settle();
      expect(h.last.types, ['session_start', 'screen_view']);
    });

    test('data persisted before consent became required is removed', () async {
      final store = FakeStore()
        ..values['ayumi.v'] = 'aaaaaaaaaaaaaaaa'
        ..values['ayumi.q'] = '[]'
        ..values['ayumi.s'] = '{"id":"bbbbbbbbbbbbbbbb","last":1}';
      final h = Harness(store: store);
      await h.start(const AyumiConfig(
        endpoint: 'https://ayumi.example.com',
        androidClientKey: 'ck',
        requireConsent: true,
      ));
      expect(store.values, isEmpty);
    });

    test('optOut removes visible messages without events', () async {
      final h = await startedOnScreen('Home');
      h.last.accept(messages: [variantMessage('cmp_a')]);
      await h.settle();
      h.surfaces.single.ready();
      await h.settle();
      h.ayumi.optOut();
      expect(h.surfaces.single.disposed, isTrue);
      h.surfaces.single.dismiss();
      await h.settle();
      expect(h.store.values, {'ayumi.c': 'denied'});
    });
  });

  group('sessions and the app lifecycle', () {
    test('background emits app_background, persists a leave and flushes',
        () async {
      final h = await startedOnScreen('Home');
      h.last.accept();
      await h.settle();
      h.clock.now += 3000;
      h.background();
      await h.settle();
      expect(h.last.types, ['app_background']);
      final leave = jsonDecode(h.store.values['ayumi.l']!) as Map;
      final event = leave['e'] as Map;
      expect(event['type'], 'screen_leave');
      expect(event['dwellMs'], 3000);
      expect(event['screen'], {'name': 'Home'});
    });

    test('foreground within the timeout resumes without a view or decision',
        () async {
      final h = await startedOnScreen('Home');
      h.last.accept();
      await h.settle();
      h.background();
      await h.settle();
      h.last.accept();
      await h.settle();
      h.clock.now += 10 * minute;
      h.foreground();
      h.ayumi.flush();
      await h.settle();
      expect(h.last.types, ['app_foreground']);
      expect(h.last.path, '/v1/events');
      expect(h.store.values.containsKey('ayumi.l'), isFalse);
    });

    test('foreground after the timeout ends the screen and starts afresh',
        () async {
      final h = await startedOnScreen('Home');
      final first = h.last;
      first.accept(messages: [variantMessage('cmp_a')]);
      await h.settle();
      h.surfaces.single.ready();
      await h.settle();
      await h.drain();
      h.clock.now += 2000;
      h.background();
      await h.settle();
      await h.drain();
      final before = h.transport.requests.length;
      h.clock.now += 31 * minute;
      h.foreground();
      await h.settle();
      await h.drain();
      final later = h.transport.requests.sublist(before);
      expect(later.last.path, '/v1/decide');
      final events = later.expand((r) => r.events).toList();
      expect(events.map((e) => e['type']), [
        'screen_leave',
        'campaign_dismiss',
        'session_start',
        'app_foreground',
        'screen_view',
      ]);
      final oldSession = first.events.first['sessionId'];
      expect(events[0]['sessionId'], oldSession);
      expect(events[0]['dwellMs'], 2000);
      expect(events[1]['sessionId'], oldSession);
      expect(events[1]['reason'], 'navigation');
      expect(events[2]['sessionId'], isNot(oldSession));
      expect(later.last.body['sessionId'], events[2]['sessionId']);
      expect(h.surfaces.single.disposed, isTrue);
    });

    test('an activation without a background emits nothing', () async {
      final h = await startedOnScreen('Home');
      h.last.accept();
      await h.settle();
      h.lifecycle!.didChangeAppLifecycleState(AppLifecycleState.inactive);
      h.foreground();
      h.ayumi.flush();
      await h.settle();
      expect(h.transport.requests, hasLength(1));
    });

    test('a cold start enqueues the leave of the previous run', () async {
      final store = FakeStore();
      final first = await startedOnScreen('Home', store: store);
      first.last.reply(503);
      await first.settle();
      first.background();
      await first.settle();
      final leaveId =
          ((jsonDecode(store.values['ayumi.l']!) as Map)['e'] as Map)['id'];
      final second =
          Harness(store: store, startMs: first.clock.now + 45 * minute);
      await second.start();
      second.ayumi.screen('Home');
      await second.settle();
      final events = second.allSentEvents;
      final types = events.map((e) => e['type']).toList();
      expect(types.where((t) => t == 'screen_leave'), hasLength(1));
      expect(
          events.firstWhere((e) => e['type'] == 'screen_leave')['id'], leaveId);
      expect(types.sublist(types.length - 3),
          ['session_start', 'app_foreground', 'screen_view']);
    });

    test('autoLifecycle false suppresses lifecycle events only', () async {
      final h = await startedOnScreen(
        'Home',
        config: const AyumiConfig(
          endpoint: 'https://ayumi.example.com',
          androidClientKey: 'ck',
          autoLifecycle: false,
        ),
      );
      expect(h.last.types, ['session_start', 'screen_view']);
      h.last.accept();
      await h.settle();
      h.background();
      await h.settle();
      expect(h.transport.requests, hasLength(1));
      expect(h.store.values.containsKey('ayumi.l'), isTrue);
    });

    test('recording after the timeout restarts the location first', () async {
      final h = await startedOnScreen('Home');
      h.last.accept();
      await h.settle();
      h.clock.now += 40 * minute;
      h.ayumi.record('late');
      await h.settle();
      expect(h.last.path, '/v1/decide');
      expect(h.last.types, ['screen_leave', 'session_start', 'screen_view']);
      final session = h.last.body['sessionId'];
      await h.drain();
      h.ayumi.flush();
      await h.settle();
      final custom = h.allSentEvents.lastWhere((e) => e['type'] == 'custom');
      expect(custom['sessionId'], session);
    });

    test('starting in the background defers the first foreground', () async {
      final h = Harness()..startsInForeground = false;
      await h.start();
      h.ayumi.screen('Home');
      await h.settle();
      expect(h.transport.requests, isEmpty);
      h.foreground();
      await h.settle();
      expect(h.last.path, '/v1/decide');
      expect(h.allSentEvents.map((e) => e['type']),
          containsAllInOrder(['session_start', 'app_foreground']));
    });
  });

  group('screens', () {
    test('the same name is ignored; a new name leaves and views', () async {
      final h = await startedOnScreen('Home');
      h.last.accept();
      await h.settle();
      h.ayumi.screen('Home');
      await h.settle();
      expect(h.transport.requests, hasLength(1));
      h.clock.now += 4200;
      h.ayumi.screen('Detail');
      await h.settle();
      expect(h.last.path, '/v1/decide');
      expect(h.last.types, ['screen_leave', 'screen_view']);
      expect(h.last.events[0]['dwellMs'], 4200);
      expect(h.last.events[0]['screen'], {'name': 'Home'});
      expect(h.last.body['location'], {
        'kind': 'screen',
        'screen': {'name': 'Detail'},
      });
    });

    test('long names are truncated to 128 code units', () async {
      final h = await startedOnScreen('S' * 200);
      expect(h.last.events.last['screen'], {'name': 'S' * 128});
    });

    test('a screen change after the timeout starts a new session', () async {
      final h = await startedOnScreen('Home');
      h.last.accept();
      await h.settle();
      h.clock.now += 31 * minute;
      h.ayumi.screen('Detail');
      await h.settle();
      expect(h.last.types, ['screen_leave', 'session_start', 'screen_view']);
    });

    test('the navigator observer reports named top routes', () async {
      final h = Harness();
      await h.start();
      final observer = AyumiNavigatorObserver.forClient(h.ayumi);
      final home = PageRouteBuilder<void>(
        settings: const RouteSettings(name: 'Home'),
        pageBuilder: (_, __, ___) => const SizedBox(),
      );
      final unnamed = PageRouteBuilder<void>(
        pageBuilder: (_, __, ___) => const SizedBox(),
      );
      final detail = PageRouteBuilder<void>(
        settings: const RouteSettings(name: 'Detail'),
        pageBuilder: (_, __, ___) => const SizedBox(),
      );
      observer.didPush(home, null);
      await h.settle();
      expect(h.last.body['location'], {
        'kind': 'screen',
        'screen': {'name': 'Home'},
      });
      h.last.accept();
      await h.settle();
      observer.didPush(unnamed, home);
      await h.settle();
      expect(h.transport.requests, hasLength(1));
      observer.didPush(detail, home);
      await h.settle();
      h.last.accept();
      await h.settle();
      observer.didPop(detail, home);
      await h.settle();
      expect(h.last.body['location'], {
        'kind': 'screen',
        'screen': {'name': 'Home'},
      });
    });
  });

  group('autoScreenTracking', () {
    PageRouteBuilder<void> named(String name) => PageRouteBuilder<void>(
          settings: RouteSettings(name: name),
          pageBuilder: (_, __, ___) => const SizedBox(),
        );

    test('off: routes are not reported, screen() and messages still work',
        () async {
      final h = Harness();
      await h.start(screensOff);
      final observer = AyumiNavigatorObserver.forClient(h.ayumi);
      observer.didPush(named('Home'), null);
      observer.didPush(named('Detail'), named('Home'));
      observer.didPop(named('Detail'), named('Home'));
      await h.settle();
      expect(h.transport.requests, isEmpty);
      h.ayumi.screen('Cart');
      await h.settle();
      expect(h.last.types, ['session_start', 'app_foreground', 'screen_view']);
      expect(h.last.events.last['screen'], {'name': 'Cart'});
      h.last.accept(messages: [variantMessage('cmp_a')]);
      await h.settle();
      h.surfaces.single.ready();
      await h.settle();
      expect(h.surfaces.single.shown, hasLength(1));
    });

    test('off: routes reported before start are dropped too', () async {
      final h = Harness();
      AyumiNavigatorObserver.forClient(h.ayumi).didPush(named('Home'), null);
      await h.start(screensOff);
      h.ayumi.flush();
      h.timers.advance(6000);
      await h.settle();
      expect(h.allSentEvents.map((e) => e['type']),
          isNot(contains('screen_view')));
    });

    test('on by default', () {
      expect(Harness.config.autoScreenTracking, isTrue);
    });

    testWidgets('off: the observer still hosts the message overlay',
        (tester) async {
      final h = Harness();
      await tester.runAsync(() => h.start(screensOff));
      final observer = AyumiNavigatorObserver.forClient(h.ayumi);
      await tester.pumpWidget(
        WidgetsApp(
          color: const Color(0xFF000000),
          navigatorObservers: [observer],
          onGenerateRoute: (settings) => PageRouteBuilder<void>(
            settings: settings,
            pageBuilder: (_, __, ___) => const SizedBox(),
          ),
        ),
      );
      await tester.runAsync(h.settle);
      expect(h.ayumi.hostOverlay, isNotNull);
      expect(h.transport.requests, isEmpty);
    });
  });

  group('decisions', () {
    test('an answer for an older screen is ignored', () async {
      final h = await startedOnScreen('Home');
      final old = h.last;
      h.ayumi.screen('Detail');
      await h.settle();
      old.accept(messages: [variantMessage('cmp_a')]);
      await h.settle();
      expect(h.surfaces, isEmpty);
      expect(h.last.path, '/v1/decide');
      h.last.accept(messages: [variantMessage('cmp_b')]);
      await h.settle();
      expect(h.surfaces, hasLength(1));
    });

    test('a decision expires 30 seconds after it became pending', () async {
      final h = await startedOnScreen('Home');
      h.last.reply(503);
      await h.settle();
      h.timers.advance(31000);
      await h.settle();
      expect(h.last.path, '/v1/decide');
      h.last.reply(503);
      await h.settle();
      h.timers.advance(3000);
      await h.settle();
      expect(h.last.path, '/v1/events');
    });

    test('a dropped decision request clears the decision', () async {
      final h = await startedOnScreen('Home');
      h.last.reply(400);
      await h.settle();
      h.ayumi.record('a');
      h.ayumi.flush();
      await h.settle();
      expect(h.last.path, '/v1/events');
    });

    test('reset makes in-flight answers stale', () async {
      final h = await startedOnScreen('Home');
      final old = h.last;
      h.ayumi.reset();
      await h.settle();
      old.accept(messages: [variantMessage('cmp_a')]);
      await h.settle();
      expect(h.surfaces, isEmpty);
    });

    test('malformed messages and unknown triggers are ignored', () async {
      final h = await startedOnScreen('Home');
      h.last.accept(messages: [
        variantMessage('cmp_a', trigger: {'type': 'scroll', 'percent': 50}),
        variantMessage('cmp_b', trigger: {
          'type': 'event',
          'name': 'x',
          'conditions': [
            {'property': 'p', 'operator': 'matches', 'value': 'x'},
          ],
        }),
        {...variantMessage('cmp_c'), 'token': 'bad token'},
        {...variantMessage('cmp_d'), 'coexistence': 'other'},
        {
          ...variantMessage('cmp_e'),
          'content': {'document': 'x', 'links': 'nope'},
        },
        {
          ...variantMessage('cmp_f'),
          'layout': {'position': 'middle', 'backdrop': false},
        },
        {...variantMessage('cmp_g'), 'system': 'other'},
        variantMessage('cmp_ok'),
      ]);
      await h.settle();
      expect(h.surfaces, hasLength(1));
    });

    test('a 2xx answer that is not JSON shows nothing', () async {
      final h = await startedOnScreen('Home');
      h.last.reply(200, body: '<html>');
      await h.settle();
      expect(h.surfaces, isEmpty);
      expect(h.store.queue, isEmpty);
    });
  });

  group('triggers and the gate', () {
    test('a holdout emits campaign_exposure when it fires', () async {
      final h = await startedOnScreen('Home');
      h.last.accept(messages: [variantMessage('cmp_h', variantId: null)]);
      await h.settle();
      expect(h.surfaces, isEmpty);
      expect(h.last.types, ['campaign_exposure']);
      expect(h.last.events.single['token'], 'tok.cmp_h');
      expect(h.last.events.single.containsKey('renderError'), isFalse);
    });

    test('a dwell trigger counts visible time on the screen', () async {
      final h = await startedOnScreen('Home');
      h.last.accept(messages: [
        variantMessage('cmp_a', trigger: {'type': 'dwell', 'seconds': 10}),
      ]);
      await h.settle();
      h.timers.advance(4000);
      h.background();
      await h.settle();
      h.clock.now += 60000;
      h.foreground();
      h.timers.advance(5999);
      expect(h.surfaces, isEmpty);
      h.timers.advance(1);
      expect(h.surfaces, hasLength(1));
    });

    test('an elapsed dwell fires on arrival', () async {
      final h = await startedOnScreen('Home');
      final request = h.last;
      h.clock.now += 12000;
      request.accept(messages: [
        variantMessage('cmp_a', trigger: {'type': 'dwell', 'seconds': 10}),
      ]);
      await h.settle();
      expect(h.surfaces, hasLength(1));
    });

    test('event triggers use recent events and later matching records',
        () async {
      final h = await startedOnScreen('Home');
      final request = h.last;
      h.ayumi.record('add_to_cart', properties: {'value': 5});
      request.accept(messages: [
        variantMessage('cmp_a', trigger: {
          'type': 'event',
          'name': 'add_to_cart',
          'conditions': [
            {'property': 'value', 'operator': 'gte', 'value': 5},
          ],
        }),
        variantMessage('cmp_b',
            position: 'top',
            coexistence: 'parallel',
            trigger: {
              'type': 'event',
              'name': 'checkout',
              'conditions': [
                {'property': 'plan', 'operator': 'eq', 'value': 'pro'},
              ],
            }),
      ]);
      await h.settle();
      expect(h.surfaces, hasLength(1));
      h.ayumi.record('checkout', properties: {'plan': 'free'});
      expect(h.surfaces, hasLength(1));
      h.ayumi.record('checkout', properties: {'plan': 'pro'});
      expect(h.surfaces, hasLength(2));
      h.ayumi.record('ayumi_x');
      expect(h.surfaces, hasLength(2));
    });

    test('a second exclusive message is discarded without an event', () async {
      final h = await startedOnScreen('Home');
      h.last.accept(messages: [
        variantMessage('cmp_a'),
        variantMessage('cmp_b', position: 'bottom'),
      ]);
      await h.settle();
      expect(h.surfaces, hasLength(1));
      h.surfaces.single.ready();
      await h.settle();
      expect(h.last.types, ['campaign_impression']);
      expect(h.last.events.single['token'], 'tok.cmp_a');
    });

    test('an occupied position yields an exposure with renderError', () async {
      final h = await startedOnScreen('Home');
      h.last.accept(messages: [
        variantMessage('cmp_c', coexistence: 'parallel', position: 'top'),
        variantMessage('cmp_e', coexistence: 'parallel', position: 'top'),
      ]);
      await h.settle();
      expect(h.surfaces, hasLength(1));
      expect(h.last.types, ['campaign_exposure']);
      expect(h.last.events.single['renderError'], 'occupied');
      expect(h.last.events.single['token'], 'tok.cmp_e');
    });

    test('a new screen discards armed triggers', () async {
      final h = await startedOnScreen('Home');
      h.last.accept(messages: [
        variantMessage('cmp_a', trigger: {'type': 'dwell', 'seconds': 10}),
      ]);
      await h.settle();
      h.ayumi.screen('Detail');
      h.timers.advance(20000);
      await h.settle();
      expect(h.surfaces, isEmpty);
    });

    test('triggers do not fire while in the background', () async {
      final h = await startedOnScreen('Home');
      final request = h.last;
      h.background();
      await h.settle();
      request.accept(messages: [variantMessage('cmp_a')]);
      await h.settle();
      expect(h.surfaces, isEmpty);
      h.foreground();
      await h.settle();
      expect(h.surfaces, hasLength(1));
    });
  });

  group('rendering and the bridge', () {
    Future<Harness> shown(List<Map<String, Object?>> messages) async {
      final h = await startedOnScreen('Home');
      h.last.accept(messages: messages);
      await h.settle();
      return h;
    }

    test('ready shows the surface and emits one impression', () async {
      final h = await shown([variantMessage('cmp_a')]);
      final surface = h.surfaces.single;
      expect(surface.request.modal, isTrue);
      expect(surface.request.dismissOnBackdrop, isTrue);
      surface.ready();
      surface.ready();
      await h.settle();
      expect(surface.shown, hasLength(2));
      expect(h.allSentEvents.where((e) => e['type'] == 'campaign_impression'),
          hasLength(1));
    });

    test('no ready within 5 seconds removes it with renderError timeout',
        () async {
      final h = await shown([variantMessage('cmp_a')]);
      h.timers.advance(5000);
      await h.settle();
      expect(h.surfaces.single.disposed, isTrue);
      expect(h.last.types, ['campaign_exposure']);
      expect(h.last.events.single['renderError'], 'timeout');
    });

    test('a load failure and an unavailable surface are reported', () async {
      final h = await shown([variantMessage('cmp_a')]);
      h.surfaces.single.listener.onFailed('load_failed');
      await h.settle();
      expect(h.last.events.single['renderError'], 'load_failed');
      final h2 = Harness()..surfacesAvailable = false;
      await h2.start();
      h2.ayumi.screen('Home');
      await h2.settle();
      h2.last.accept(messages: [variantMessage('cmp_a')]);
      await h2.settle();
      expect(h2.last.events.single['renderError'], 'unsupported');
    });

    test('a failed variant frees its position', () async {
      final h = Harness()..surfacesAvailable = false;
      await h.start();
      h.ayumi.screen('Home');
      await h.settle();
      h.last.accept(messages: [variantMessage('cmp_a')]);
      await h.settle();
      expect(h.last.events.single['renderError'], 'unsupported');
    });

    test('a click without a link keeps the message open', () async {
      final h = await shown([variantMessage('cmp_a')]);
      final surface = h.surfaces.single..ready();
      surface.click(label: 'more');
      await h.settle();
      await h.drain();
      expect(surface.disposed, isFalse);
      final click =
          h.allSentEvents.lastWhere((e) => e['type'] == 'campaign_click');
      expect(click['label'], 'more');
    });

    test('a click on a link closes and offers the link to onLink', () async {
      final h = await shown([
        variantMessage('cmp_a', links: [
          'https://shop.example.com/sale',
          'javascript:alert(1)',
          'exampleapp://orders/1',
        ]),
      ]);
      final offered = <Uri>[];
      h.ayumi.onLink = (uri) {
        offered.add(uri);
        return true;
      };
      final surface = h.surfaces.single..ready();
      surface.click(label: 'cta', link: 0);
      await h.settle();
      await h.drain();
      expect(surface.disposed, isTrue);
      expect(offered, [Uri.parse('https://shop.example.com/sale')]);
      final types = h.allSentEvents.map((e) => e['type']).toList();
      expect(types.where((t) => t == 'campaign_click'), hasLength(1));
      expect(types, isNot(contains('campaign_dismiss')));
    });

    test('links that may not be followed are never offered', () async {
      final h = await shown([
        variantMessage('cmp_a', links: ['javascript:alert(1)']),
      ]);
      final offered = <Uri>[];
      h.ayumi.onLink = (uri) {
        offered.add(uri);
        return true;
      };
      h.surfaces.single
        ..ready()
        ..click(link: 0);
      expect(offered, isEmpty);
      expect(h.surfaces.single.disposed, isTrue);
    });

    test('an onLink handler that throws does not reach the application',
        () async {
      final h = await shown([
        variantMessage('cmp_a', links: ['exampleapp://orders/1']),
      ]);
      h.ayumi.onLink = (uri) => throw StateError('boom');
      h.surfaces.single
        ..ready()
        ..click(link: 0);
      expect(h.surfaces.single.disposed, isTrue);
    });

    test('dismiss closes with reason user; backdrop only when allowed',
        () async {
      final h = await shown([variantMessage('cmp_a')]);
      final surface = h.surfaces.single..ready();
      surface.dismiss();
      await h.settle();
      await h.drain();
      expect(surface.disposed, isTrue);
      final dismiss =
          h.allSentEvents.lastWhere((e) => e['type'] == 'campaign_dismiss');
      expect(dismiss['reason'], 'user');
      final h2 = await shown([
        variantMessage('cmp_a', dismissOnBackdrop: false),
      ]);
      final kept = h2.surfaces.single..ready();
      kept.listener.onBackdropTap();
      expect(kept.disposed, isFalse);
      final h3 = await shown([variantMessage('cmp_a')]);
      final tapped = h3.surfaces.single..ready();
      tapped.listener.onBackdropTap();
      expect(tapped.disposed, isTrue);
    });

    test('invalid bridge messages are ignored', () async {
      final h = await shown([variantMessage('cmp_a')]);
      final surface = h.surfaces.single;
      for (final json in [
        '{"type":"ready","x":-1,"y":0,"width":1,"height":1}',
        '{"type":"click","link":3}',
        '{"type":"close"}',
        'x' * 5000,
      ]) {
        surface.listener.onBridgeMessage(json);
      }
      await h.settle();
      expect(surface.shown, isEmpty);
      expect(h.allSentEvents.map((e) => e['type']),
          isNot(contains('campaign_click')));
    });

    test('a click before ready is ignored', () async {
      final h = await shown([variantMessage('cmp_a')]);
      h.surfaces.single.click(label: 'x');
      await h.settle();
      expect(h.allSentEvents.map((e) => e['type']),
          isNot(contains('campaign_click')));
    });

    test('a screen change before ready reports renderError timeout', () async {
      final h = await shown([variantMessage('cmp_a')]);
      h.ayumi.screen('Detail');
      await h.settle();
      await h.drain();
      expect(h.surfaces.single.disposed, isTrue);
      final events = h.allSentEvents;
      expect(events.map((e) => e['type']), isNot(contains('campaign_dismiss')));
      final exposure =
          events.lastWhere((e) => e['type'] == 'campaign_exposure');
      expect(exposure['renderError'], 'timeout');
    });

    test('a screen change closes visible messages with reason navigation',
        () async {
      final h = await shown([variantMessage('cmp_a')]);
      h.surfaces.single.ready();
      h.ayumi.screen('Detail');
      await h.settle();
      await h.drain();
      expect(h.surfaces.single.disposed, isTrue);
      final dismiss =
          h.allSentEvents.lastWhere((e) => e['type'] == 'campaign_dismiss');
      expect(dismiss['reason'], 'navigation');
    });
  });

  group('preview pairing', () {
    test('pairing sends the code and shows system messages without events',
        () async {
      final h = await startedOnScreen('Home');
      h.last.accept();
      await h.settle();
      h.ayumi.preview(true);
      await h.settle();
      final code = h.last.body['previewCode'];
      expect(code, matches(RegExp(r'^[ABCDEFGHJKMNPQRSTVWXYZ23456789]{10}$')));
      expect(h.last.path, '/v1/decide');
      h.last.accept(
          messages: [variantMessage('ayumi:pairing', system: 'pairing')]);
      await h.settle();
      final surface = h.surfaces.single..ready();
      await h.settle();
      expect(h.store.queue.map((e) => (e['e']! as Map)['type']),
          isNot(contains('campaign_impression')));
      surface.dismiss();
      await h.settle();
      expect(surface.disposed, isTrue);
      expect(h.last.path, '/v1/decide');
      expect(h.last.body.containsKey('previewCode'), isFalse);
      expect(h.last.events, isEmpty);
    });

    test('a screen change keeps pairing mode', () async {
      final h = await startedOnScreen('Home');
      h.ayumi.preview(true);
      h.last.accept();
      await h.settle();
      h.last.accept(
          messages: [variantMessage('ayumi:pairing', system: 'pairing')]);
      await h.settle();
      h.ayumi.screen('Detail');
      await h.settle();
      expect(h.surfaces.single.disposed, isTrue);
      expect(h.last.body['previewCode'], isNotNull);
    });

    test('entering preview without consent logs a warning even without debug',
        () async {
      final h = await startedOnScreen(
        'Home',
        config: const AyumiConfig(
          endpoint: 'https://ayumi.example.com',
          androidClientKey: 'ck',
          requireConsent: true,
        ),
      );
      h.ayumi.preview(true);
      expect(h.logs, hasLength(1));
      expect(h.transport.requests, isEmpty);
    });
  });

  group('reset', () {
    test('queued events keep their visitor and the screen is re-emitted',
        () async {
      final h = await startedOnScreen('Home');
      final first = h.last;
      final oldVisitor = first.body['visitorId'];
      first.reply(503);
      await h.settle();
      h.ayumi.record('before');
      h.ayumi.reset();
      final newVisitor = h.store.values['ayumi.v'];
      expect(newVisitor, isNot(oldVisitor));
      h.timers.advance(1200);
      await h.settle();
      expect(h.last.path, '/v1/events');
      expect(h.last.body['visitorId'], oldVisitor);
      expect(h.last.types, [
        'session_start',
        'app_foreground',
        'screen_view',
        'custom',
        'screen_leave',
      ]);
      h.last.accept();
      await h.settle();
      expect(h.last.path, '/v1/decide');
      expect(h.last.body['visitorId'], newVisitor);
      expect(h.last.types, ['session_start', 'screen_view']);
    });

    test('reset removes visible messages without events', () async {
      final h = await startedOnScreen('Home');
      h.last.accept(messages: [variantMessage('cmp_a')]);
      await h.settle();
      h.surfaces.single.ready();
      await h.settle();
      h.ayumi.reset();
      expect(h.surfaces.single.disposed, isTrue);
      final types = h.store.queue.map((e) => (e['e']! as Map)['type']);
      expect(types, isNot(contains('campaign_dismiss')));
    });
  });

  group('web-view navigation guard', () {
    const blank = NavigationRequest(url: 'about:blank', isMainFrame: true);

    test(
        'where the initial load is reported, only that first about:blank is allowed',
        () {
      final guard = AyumiNavigationGuard(initialLoadReported: true);
      expect(guard.decide(blank), NavigationDecision.navigate);
      expect(guard.decide(blank), NavigationDecision.prevent);
    });

    test('where the initial load is not reported, about:blank is never allowed',
        () {
      final guard = AyumiNavigationGuard(initialLoadReported: false);
      expect(guard.decide(blank), NavigationDecision.prevent);
      expect(guard.decide(blank), NavigationDecision.prevent);
    });

    test('only WebKit platforms report the initial load', () {
      for (final platform in TargetPlatform.values) {
        expect(
          AyumiNavigationGuard.reportsInitialLoad(platform),
          platform == TargetPlatform.iOS || platform == TargetPlatform.macOS,
          reason: platform.name,
        );
      }
    });

    test('everything else is prevented', () {
      for (final request in const [
        NavigationRequest(url: 'https://shop.example.com/', isMainFrame: true),
        NavigationRequest(url: 'about:blank', isMainFrame: false),
        NavigationRequest(url: 'javascript:alert(1)', isMainFrame: true),
        NavigationRequest(url: 'about:blank#x', isMainFrame: true),
      ]) {
        expect(AyumiNavigationGuard(initialLoadReported: true).decide(request),
            NavigationDecision.prevent,
            reason: request.url);
      }
      final closed = AyumiNavigationGuard(initialLoadReported: true)..close();
      expect(closed.decide(blank), NavigationDecision.prevent);
    });

    test('ready rectangles are clamped to the frame', () {
      final rect = AyumiRules.clampToFrame(
        const AyumiBridgeReady(10, 20, 5000, 5000),
        const Size(400, 800),
      );
      expect(rect, const Rect.fromLTRB(10, 20, 400, 800));
    });
  });
}

class _Signup implements AyumiEvent {
  @override
  String get name => 'signup';

  @override
  Map<String, Object> get properties => {'source': 'banner'};
}
