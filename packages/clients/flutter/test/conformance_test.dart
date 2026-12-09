import 'dart:convert';
import 'dart:io';

import 'package:ayumi/ayumi.dart';
import 'package:flutter_test/flutter_test.dart';

final Directory _vectors = Directory('../conformance');

const List<String> _files = [
  'validation.json',
  'trigger-conditions.json',
  'timestamps.json',
  'backoff.json',
  'transport.json',
  'sessions.json',
  'gate.json',
  'links.json',
  'bridge-messages.json',
  'url-hygiene.json',
  'push.json',
];

List<Map<String, Object?>> _load(String file) {
  final text = File('${_vectors.path}/$file').readAsStringSync();
  return (jsonDecode(text) as List<Object?>).cast<Map<String, Object?>>();
}

Map<String, Object?> _input(Map<String, Object?> vector) =>
    vector['input']! as Map<String, Object?>;

Map<String, Object?> _validate(String kind, Object? value) {
  switch (kind) {
    case 'eventName':
      return {'valid': AyumiRules.validateEventName(value)};
    case 'properties':
      final result = AyumiRules.validateProperties(value);
      return result == null
          ? {'valid': false}
          : {'valid': true, 'value': result};
    case 'profile':
      final result = AyumiRules.validateProfile(value);
      return result == null
          ? {'valid': false}
          : {'valid': true, 'value': result};
    case 'userId':
      final result = AyumiRules.validateUserId(value);
      return result == null
          ? {'valid': false}
          : {'valid': true, 'value': result};
    case 'screenName':
      final result = AyumiRules.validateScreenName(value);
      return result == null
          ? {'valid': false}
          : {'valid': true, 'value': result};
    case 'title':
      return {
        'valid': true,
        'value': AyumiRules.truncateTitle(value! as String)
      };
  }
  throw ArgumentError('unknown kind $kind');
}

Object? _gateStep(AyumiGate gate, Map<String, Object?> step) {
  if (step['op'] == 'close') {
    return gate.close(step['campaignId']! as String) ? 'closed' : 'none';
  }
  final message = step['message']! as Map<String, Object?>;
  return gate
      .fire(
        campaignId: message['campaignId']! as String,
        variantId: message['variantId'] as String?,
        exclusive: message['coexistence'] == 'exclusive',
        position: message['position'] as String?,
        system: message['system'] == true,
        renders: step['renders'] as bool?,
      )
      .name;
}

Object? _transport(Map<String, Object?> input) {
  switch (input['kind']) {
    case 'batch':
      final queue = (input['queue']! as List<Object?>)
          .cast<Map<String, Object?>>()
          .map(
            (e) => (
              visitorId: e['visitorId']! as String,
              createdAtMs: e['createdAtMs']! as int,
              bytes: e['bytes']! as int,
            ),
          )
          .toList();
      final result = AyumiRules.buildBatch(queue, input['nowMs']! as int);
      return {'expired': result.expired, 'take': result.take};
    case 'overflow':
      return AyumiRules.overflowIndex(
        (input['queue']! as List<Object?>).cast<String>(),
      );
    case 'status':
      return AyumiRules.classifyStatus(input['status']! as int);
  }
  throw ArgumentError('unknown kind');
}

void main() {
  final consumed = <String, int>{};

  void check(String file, void Function(Map<String, Object?> vector) run) {
    final vectors = _load(file);
    expect(vectors, isNotEmpty, reason: file);
    for (final vector in vectors) {
      run(vector);
      consumed[file] = (consumed[file] ?? 0) + 1;
    }
  }

  test('validation.json (both scopes)', () {
    check('validation.json', (vector) {
      final input = _input(vector);
      expect(
        _validate(input['kind']! as String, input['value']),
        vector['expected'],
        reason: vector['name'] as String,
      );
    });
  });

  test('trigger-conditions.json', () {
    check('trigger-conditions.json', (vector) {
      final input = _input(vector);
      final conditions = AyumiRules.parseConditions(input['conditions']);
      expect(conditions, isNotNull, reason: vector['name'] as String);
      final properties = input['properties']! as Map<String, Object?>;
      expect(
        AyumiRules.evaluateConditions(conditions!, properties),
        vector['expected'],
        reason: vector['name'] as String,
      );
    });
  });

  test('timestamps.json', () {
    check('timestamps.json', (vector) {
      expect(
        AyumiRules.formatTimestamp(_input(vector)['epochMs']! as int),
        vector['expected'],
        reason: vector['name'] as String,
      );
    });
  });

  test('backoff.json agrees within 1 ms', () {
    check('backoff.json', (vector) {
      final input = _input(vector);
      final expected =
          (vector['expected']! as Map<String, Object?>)['delayMs']! as int;
      final actual = AyumiRules.backoffDelayMs(
        input['failures']! as int,
        input['retryAfter'] as String?,
        (input['random']! as num).toDouble(),
      );
      expect((actual - expected).abs(), lessThanOrEqualTo(1),
          reason: vector['name'] as String);
    });
  });

  test('transport.json', () {
    check('transport.json', (vector) {
      expect(_transport(_input(vector)), vector['expected'],
          reason: vector['name'] as String);
    });
  });

  test('sessions.json', () {
    check('sessions.json', (vector) {
      final input = _input(vector);
      expect(
        AyumiRules.startsSession(
          input['lastEventAtMs'] as int?,
          input['nowMs']! as int,
          input['eventType']! as String,
        ),
        vector['expected'],
        reason: vector['name'] as String,
      );
    });
  });

  test('gate.json', () {
    check('gate.json', (vector) {
      final gate = AyumiGate();
      final steps = (_input(vector)['steps']! as List<Object?>)
          .cast<Map<String, Object?>>();
      expect(steps.map((s) => _gateStep(gate, s)).toList(), vector['expected'],
          reason: vector['name'] as String);
    });
  });

  test('links.json', () {
    check('links.json', (vector) {
      final input = _input(vector);
      expect(
        AyumiRules.mayFollowLink(
          input['url'],
          (input['linkSchemes']! as List<Object?>).cast<String>(),
          input['allowHttpLinks']! as bool,
        ),
        vector['expected'],
        reason: vector['name'] as String,
      );
    });
  });

  test('bridge-messages.json', () {
    check('bridge-messages.json', (vector) {
      final input = _input(vector);
      final result = AyumiRules.validateBridgeMessage(
        input['json'],
        input['linkCount']! as int,
      );
      expect(result?.toJson(), vector['expected'],
          reason: vector['name'] as String);
    });
  });

  test('url-hygiene.json has no counterpart in an app client', () {
    check('url-hygiene.json', (vector) {
      final input = _input(vector);
      expect(input['kind'], anyOf('page', 'referrer'));
      expect(input['url'], isA<String>());
      expect(vector['expected'], anyOf(isNull, isA<String>()));
    });
  });

  test('push.json', () {
    final kinds = <String>{};
    check('push.json', (vector) {
      final input = _input(vector);
      final kind = input['kind']! as String;
      kinds.add(kind);
      final name = vector['name'] as String;
      switch (kind) {
        case 'token':
          expect(AyumiRules.pushTokenValid(input['value']), vector['expected'],
              reason: name);
        case 'digest':
          expect(AyumiRules.pushTokenDigest(input['token']! as String),
              vector['expected'],
              reason: name);
        case 'open':
          final result = AyumiRules.pushOpenData(
            input['data']! as Map<String, Object?>,
            (input['linkSchemes']! as List<Object?>).cast<String>(),
            input['allowHttpLinks']! as bool,
          );
          expect({
            'record': result.record,
            'link': result.link
          }, vector['expected'], reason: name);
        case 'refresh':
          final stored = input['stored'] as Map<String, Object?>?;
          expect(
            AyumiRules.pushRefreshDue(
              stored == null
                  ? null
                  : (
                      digest: stored['digest']! as String,
                      visitorId: stored['visitorId']! as String,
                      atMs: stored['atMs']! as int,
                    ),
              input['digest'] as String?,
              input['visitorId']! as String,
              input['nowMs']! as int,
            ),
            vector['expected'],
            reason: name,
          );
        default:
          fail('unknown kind in $name');
      }
    });
    expect(kinds, {'token', 'digest', 'open', 'refresh'});
  });

  test('every vector file was consumed entirely', () {
    for (final file in _files) {
      expect(consumed[file], _load(file).length, reason: file);
    }
    final present = _vectors
        .listSync()
        .whereType<File>()
        .map((f) => f.uri.pathSegments.last)
        .where((name) => name.endsWith('.json'))
        .toSet();
    expect(present, _files.toSet());
  });
}
