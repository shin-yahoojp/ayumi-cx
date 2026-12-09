import 'dart:convert';

import 'package:ayumi/ayumi.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fakes.dart';

const int day = 24 * 60 * 60 * 1000;
final String token = 'device-example:${'A1b2_C3d4.' * 4}';
final String otherToken = 'device-example:${'Z9y8-X7w6.' * 4}';

AyumiConfig configWith({bool debug = false, bool requireConsent = false}) =>
    AyumiConfig(
      endpoint: 'https://ayumi.example.com',
      iosClientKey: 'ck_ios_test',
      androidClientKey: 'ck_android_test',
      linkSchemes: const ['exampleapp'],
      debug: debug,
      requireConsent: requireConsent,
    );

Future<Harness> acknowledged({
  bool debug = false,
  FakeStore? store,
  int startMs = 1796203800000,
}) async {
  final h = Harness(store: store, startMs: startMs);
  await h.start(configWith(debug: debug));
  h.timers.advance(5000);
  await h.settle();
  h.last.accept();
  await h.settle();
  return h;
}

extension on Harness {
  List<SentRequest> get pushes => transport.requests
      .where((request) => request.path == '/v1/push/devices')
      .toList();

  String get visitor => transport.requests.first.body['visitorId']! as String;

  Map<String, Object?>? stored(String key) {
    final text = store.values[key];
    return text == null ? null : jsonDecode(text) as Map<String, Object?>;
  }

  Future<void> answerPush([int status = 204, String? retryAfter]) async {
    pushes.last.reply(status, retryAfter: retryAfter);
    await settle();
  }

  Future<void> wait(int ms) async {
    timers.advance(ms);
    await settle();
  }
}

String record(String digest, String visitor, int at) =>
    jsonEncode({'d': digest, 'v': visitor, 't': at});

void main() {
  group('registration (§14.4)', () {
    test('waits for an acknowledged batch and stores only the digest',
        () async {
      final h = Harness();
      await h.start(configWith());
      h.ayumi.setPushToken(token);
      await h.settle();
      expect(h.transport.requests, isEmpty);
      await h.wait(5000);
      expect(h.transport.requests, hasLength(1));
      expect(h.pushes, isEmpty);
      h.last.accept();
      await h.settle();
      expect(h.pushes, hasLength(1));
      expect(h.pushes.single.url.toString(),
          'https://ayumi.example.com/v1/push/devices');
      expect(h.pushes.single.body, {
        'clientKey': 'ck_android_test',
        'visitorId': h.visitor,
        'platform': 'android',
        'token': token,
      });
      await h.answerPush();
      final stored = h.stored('ayumi.push')!;
      expect(stored['d'], AyumiRules.pushTokenDigest(token));
      expect(stored['v'], h.visitor);
      expect(stored['t'], h.clock.now);
      expect(h.store.values['ayumi.push'], isNot(contains(token)));
      await h.wait(60000);
      expect(h.pushes, hasLength(1));
    });

    test('a token set after the acknowledgement is sent at once', () async {
      final h = await acknowledged();
      expect(h.pushes, isEmpty);
      h.ayumi.setPushToken(token);
      await h.settle();
      expect(h.pushes, hasLength(1));
    });

    test('waits while the transport is sending', () async {
      final h = await acknowledged();
      h.ayumi.record('a');
      h.ayumi.flush();
      await h.settle();
      expect(h.transport.open, hasLength(1));
      h.ayumi.setPushToken(token);
      await h.settle();
      expect(h.pushes, isEmpty);
      h.last.accept();
      await h.settle();
      expect(h.pushes, hasLength(1));
    });

    test('a stored registration is refreshed only after 30 days', () async {
      const visitor = '0123456789abcdef';
      final digest = AyumiRules.pushTokenDigest(token);
      final fresh = FakeStore()
        ..values['ayumi.v'] = visitor
        ..values['ayumi.push'] =
            record(digest, visitor, 1796203800000 - 29 * day);
      final recent = await acknowledged(store: fresh);
      recent.ayumi.setPushToken(token);
      await recent.settle();
      expect(recent.pushes, isEmpty);

      final old = FakeStore()
        ..values['ayumi.v'] = visitor
        ..values['ayumi.push'] =
            record(digest, visitor, 1796203800000 - 30 * day);
      final due = await acknowledged(store: old);
      due.ayumi.setPushToken(token);
      await due.settle();
      expect(due.pushes, hasLength(1));
    });

    test('a changed token registers again and null removes', () async {
      final h = await acknowledged();
      h.ayumi.setPushToken(token);
      await h.settle();
      await h.answerPush();
      h.ayumi.setPushToken(token);
      await h.settle();
      expect(h.pushes, hasLength(1));
      h.ayumi.setPushToken(otherToken);
      await h.settle();
      expect(h.pushes.last.body['token'], otherToken);
      await h.answerPush();
      expect(
          h.stored('ayumi.push')!['d'], AyumiRules.pushTokenDigest(otherToken));
      h.ayumi.setPushToken(null);
      await h.settle();
      expect(h.pushes.last.body['token'], isNull);
      expect(h.pushes.last.body.containsKey('token'), isTrue);
      expect(h.pushes.last.body['visitorId'], h.visitor);
      await h.answerPush();
      expect(h.store.values['ayumi.push'], isNull);
      h.ayumi.setPushToken(null);
      await h.settle();
      expect(h.pushes, hasLength(3));
    });

    test('null without a stored registration sends nothing', () async {
      final h = await acknowledged();
      h.ayumi.setPushToken(null);
      await h.wait(60000);
      expect(h.pushes, isEmpty);
    });

    test('invalid tokens are ignored with a log that omits them', () async {
      final h = await acknowledged(debug: true);
      final invalid = [
        'a' * 31,
        'a' * 4097,
        '${'a' * 40} ',
        '${'a' * 40}/',
        'é' * 40,
      ];
      for (final value in invalid) {
        h.ayumi.setPushToken(value);
      }
      await h.wait(60000);
      expect(h.pushes, isEmpty);
      expect(h.logs.where((line) => line.contains('push token ignored')),
          hasLength(invalid.length));
      for (final value in invalid) {
        expect(h.logs.where((line) => line.contains(value)), isEmpty);
      }
      h.ayumi.setPushToken(token);
      h.ayumi.setPushToken('a' * 31);
      await h.settle();
      await h.answerPush();
      expect(h.pushes, hasLength(1));
      expect(h.stored('ayumi.push')!['d'], AyumiRules.pushTokenDigest(token));
    });
  });

  group('statuses', () {
    test('404 stops push for the run', () async {
      final h = await acknowledged(debug: true);
      h.ayumi.setPushToken(token);
      await h.settle();
      await h.answerPush(404);
      h.ayumi.setPushToken(otherToken);
      h.ayumi.record('a');
      await h.wait(5000);
      await h.drain();
      await h.wait(60000);
      expect(h.pushes, hasLength(1));
      expect(h.store.values['ayumi.push'], isNull);
      expect(h.logs.any((line) => line.contains('stops for this run')), isTrue);

      final next = FakeStore()..values.addAll(h.store.values);
      final again = await acknowledged(store: next);
      again.ayumi.setPushToken(token);
      await again.settle();
      expect(again.pushes, hasLength(1));
    });

    test('409 waits for the next start', () async {
      final h = await acknowledged(debug: true);
      h.ayumi.setPushToken(token);
      await h.settle();
      await h.answerPush(409);
      h.ayumi.setPushToken(otherToken);
      await h.wait(60000);
      expect(h.pushes, hasLength(1));
      expect(h.logs.any((line) => line.contains('waits for the next start')),
          isTrue);
    });

    test('other statuses drop with a log', () async {
      for (final status in [400, 401, 403, 413, 422]) {
        final h = await acknowledged(debug: true);
        h.ayumi.setPushToken(token);
        await h.settle();
        await h.answerPush(status);
        await h.wait(60000);
        expect(h.pushes, hasLength(1), reason: '$status');
        expect(h.store.values['ayumi.push'], isNull, reason: '$status');
        expect(h.logs.any((line) => line.contains('push registration dropped')),
            isTrue,
            reason: '$status');
      }
    });

    test('retryable answers are retried with the transport delays', () async {
      final h = await acknowledged();
      h.ayumi.setPushToken(token);
      await h.settle();
      h.pushes.last.fail();
      await h.settle();
      await h.wait(1200);
      expect(h.pushes, hasLength(2));
      await h.answerPush(429, '10');
      await h.wait(9999);
      expect(h.pushes, hasLength(2));
      await h.wait(2001);
      expect(h.pushes, hasLength(3));
      await h.answerPush(503);
      await h.wait(4800);
      expect(h.pushes, hasLength(4));
      await h.answerPush(408);
      await h.wait(9600);
      expect(h.pushes, hasLength(5));
      await h.answerPush();
      expect(h.store.values['ayumi.push'], isNotNull);
      expect(
          h.pushes.every((request) => request.body['token'] == token), isTrue);
    });
  });

  group('consent (§4.7)', () {
    test('nothing is sent without consent', () async {
      final h = Harness();
      await h.start(configWith(requireConsent: true));
      h.ayumi.setPushToken(token);
      await h.wait(60000);
      expect(h.transport.requests, isEmpty);
      h.ayumi.optIn();
      h.ayumi.record('a');
      await h.wait(5000);
      expect(h.pushes, isEmpty);
      h.last.accept();
      await h.settle();
      expect(h.pushes, hasLength(1));
    });

    test('opt-out sends one removal even while not allowed', () async {
      final h = await acknowledged();
      final visitor = h.visitor;
      h.ayumi.setPushToken(token);
      await h.settle();
      await h.answerPush();
      h.ayumi.optOut();
      await h.settle();
      expect(h.pushes, hasLength(2));
      expect(h.pushes.last.body, {
        'clientKey': 'ck_android_test',
        'visitorId': visitor,
        'platform': 'android',
        'token': null,
      });
      expect(h.store.values['ayumi.push'], isNull);
      expect(h.stored('ayumi.pr'),
          {'v': visitor, 'p': 'android', 't': h.clock.now});
      await h.answerPush();
      expect(h.store.values, {'ayumi.c': 'denied'});
      h.ayumi.setPushToken(otherToken);
      await h.wait(60000);
      expect(h.pushes, hasLength(2));
    });

    test('opt-out without a registration sends nothing', () async {
      final h = await acknowledged();
      h.ayumi.setPushToken(null);
      h.ayumi.optOut();
      await h.wait(60000);
      expect(h.pushes, isEmpty);
      expect(h.store.values, {'ayumi.c': 'denied'});
    });

    test('a removal that cannot be sent is sent at a later start', () async {
      final h = await acknowledged();
      final visitor = h.visitor;
      h.ayumi.setPushToken(token);
      await h.settle();
      await h.answerPush();
      h.ayumi.optOut();
      await h.settle();
      h.pushes.last.fail();
      await h.settle();

      final store = FakeStore()..values.addAll(h.store.values);
      final later = Harness(store: store, startMs: h.clock.now + 6 * day);
      await later.start(configWith());
      expect(later.pushes, hasLength(1));
      expect(later.pushes.single.body['visitorId'], visitor);
      expect(later.pushes.single.body['token'], isNull);
      await later.answerPush();
      expect(later.store.values, {'ayumi.c': 'denied'});
    });

    test('a removal is dropped after 7 days', () async {
      final store = FakeStore()
        ..values['ayumi.c'] = 'denied'
        ..values['ayumi.pr'] = jsonEncode({
          'v': '0123456789abcdef',
          'p': 'android',
          't': 1796203800000 - 7 * day - 1,
        });
      final h = Harness(store: store);
      await h.start(configWith());
      await h.wait(60000);
      expect(h.transport.requests, isEmpty);
      expect(h.store.values, {'ayumi.c': 'denied'});
    });

    test('a malformed removal is dropped', () async {
      final store = FakeStore()
        ..values['ayumi.c'] = 'denied'
        ..values['ayumi.pr'] = '{"v":"bad id","t":1}';
      final h = Harness(store: store);
      await h.start(configWith());
      expect(h.transport.requests, isEmpty);
      expect(h.store.values['ayumi.pr'], isNull);
    });

    test('opt-out during a registration removes it once it is stored',
        () async {
      final h = await acknowledged();
      final visitor = h.visitor;
      h.ayumi.setPushToken(token);
      await h.settle();
      h.ayumi.optOut();
      await h.settle();
      expect(h.pushes, hasLength(1));
      h.pushes.first.reply(204);
      await h.settle();
      expect(h.store.values['ayumi.push'], isNull);
      expect(h.pushes, hasLength(2));
      expect(h.pushes.last.body['visitorId'], visitor);
      expect(h.pushes.last.body['token'], isNull);
    });

    test('a kept opt-out before start sends the removal', () async {
      final previous = await acknowledged();
      previous.ayumi.setPushToken(token);
      await previous.settle();
      await previous.answerPush();

      final store = FakeStore()..values.addAll(previous.store.values);
      final h = Harness(store: store);
      h.ayumi.optOut();
      await h.start(configWith());
      expect(h.transport.requests, hasLength(1));
      expect(h.pushes.single.body['token'], isNull);
    });
  });

  group('reset', () {
    test('keeps the token and moves it to the new visitor', () async {
      final h = await acknowledged();
      h.ayumi.setPushToken(token);
      await h.settle();
      await h.answerPush();
      final first = h.visitor;
      h.ayumi.reset();
      h.ayumi.record('a');
      await h.settle();
      expect(h.pushes, hasLength(1));
      await h.wait(5000);
      final batch = h.transport.open.single;
      final second = batch.body['visitorId'];
      expect(second, isNot(first));
      batch.accept();
      await h.settle();
      expect(h.pushes, hasLength(2));
      expect(h.pushes.last.body['visitorId'], second);
      expect(h.pushes.last.body['token'], token);
      await h.answerPush();
      expect(h.stored('ayumi.push')!['v'], second);
    });
  });

  group('opens (§14.9)', () {
    test('an open is recorded with its token and sent at once', () async {
      final h = await acknowledged();
      expect(h.ayumi.pushOpened({'ayumi': 'aB3_-x.Yz9'}), isNull);
      await h.settle();
      expect(h.last.path, '/v1/events');
      expect(h.last.types, ['push_open']);
      expect(h.last.events.single['token'], 'aB3_-x.Yz9');
    });

    test('an open after the session timed out starts a session', () async {
      final h = await acknowledged();
      h.clock.now += 2 * 60 * 60 * 1000;
      h.ayumi.pushOpened({'ayumi': 'aB3.Yz9'});
      await h.settle();
      expect(h.last.types, ['session_start', 'push_open']);
    });

    test('an open is protected when the queue overflows', () {
      expect(AyumiRules.isProtectedEvent('push_open'), isTrue);
      expect(AyumiRules.overflowIndex(['push_open', 'page_view', 'custom']), 1);
    });

    test('an open without consent is not recorded', () async {
      final h = Harness();
      await h.start(configWith(requireConsent: true));
      h.ayumi.pushOpened({'ayumi': 'aB3.Yz9'});
      await h.wait(60000);
      expect(h.transport.requests, isEmpty);
    });

    test('the open rules follow the link rules', () {
      final data = {'ayumi': 'aB3.Yz9', 'ayumi_link': 'exampleapp://offer/1'};
      expect(AyumiRules.pushOpenData(data, ['exampleapp'], false).link,
          'exampleapp://offer/1');
      expect(AyumiRules.pushOpenData(data, [], false).link, isNull);
      expect(AyumiRules.pushOpenData(data, [], false).record, isTrue);
      expect(
        AyumiRules.pushOpenData(
                {'title': 'x', 'ayumi_link': 'exampleapp://offer/1'},
                ['exampleapp'],
                false)
            .record,
        isFalse,
      );
      for (final bad in <Object?>[
        '',
        'abc',
        'a.b.c',
        '.b',
        'a.',
        'a b.c',
        'a+b.c',
        42,
        null
      ]) {
        expect(
            AyumiRules.pushOpenData({'ayumi': bad}, [], false).record, isFalse,
            reason: '$bad');
      }
      final long = '${'a' * 512}.${'b' * 512}';
      expect(
          AyumiRules.pushOpenData({'ayumi': long}, [], false).record, isFalse);
    });

    test('before start there is no link but the open is kept', () async {
      final h = Harness();
      final data = {'ayumi': 'aB3.Yz9', 'ayumi_link': 'exampleapp://offer/1'};
      expect(h.ayumi.pushOpened(data), isNull);
      expect(h.ayumi.pushOpened({'title': 'x'}), isNull);
      await h.start(configWith());
      expect(h.ayumi.pushOpened(data), Uri.parse('exampleapp://offer/1'));
      expect(
          h.ayumi.pushOpened(
              {'ayumi': 'aB3.Yz9', 'ayumi_link': 'javascript:alert(1)'}),
          isNull);
      expect(
          h.ayumi.pushOpened(
              {'ayumi': 'not a token', 'ayumi_link': 'exampleapp://offer/1'}),
          isNull);
      await h.settle();
      await h.drain();
      final opens = h.allSentEvents.where((e) => e['type'] == 'push_open');
      expect(opens, hasLength(3));
    });
  });

  test('logs never contain tokens, digests or visitor ids', () async {
    final h = await acknowledged(debug: true);
    final visitor = h.visitor;
    h.ayumi.setPushToken(token);
    await h.settle();
    h.pushes.last.fail();
    await h.settle();
    await h.wait(2000);
    await h.answerPush();
    h.ayumi.pushOpened({'ayumi': 'openTok3n.s1gnature'});
    await h.settle();
    h.last.accept();
    await h.settle();
    h.ayumi.setPushToken(otherToken);
    await h.settle();
    await h.answerPush(500);
    await h.wait(5000);
    await h.answerPush(409);
    h.ayumi.optOut();
    await h.settle();
    await h.answerPush();
    expect(h.logs, isNotEmpty);
    final secrets = [
      token,
      otherToken,
      AyumiRules.pushTokenDigest(token),
      AyumiRules.pushTokenDigest(otherToken),
      'openTok3n',
      's1gnature',
      visitor,
    ];
    for (final line in h.logs) {
      for (final secret in secrets) {
        expect(line.contains(secret), isFalse, reason: line);
      }
    }
  });
}
