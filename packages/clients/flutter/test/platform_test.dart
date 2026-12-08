import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:ayumi/ayumi.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'snippet.dart';

Future<void> waitFor(bool Function() condition) async {
  for (var i = 0; i < 100 && !condition(); i += 1) {
    await Future<void>.delayed(const Duration(milliseconds: 50));
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('the installation snippet of Core compiles against the client', () {
    expect(startAyumi, isA<Future<void> Function()>());
  });

  test('the platform client never follows a redirect and stores under ayumi.',
      () async {
    HttpOverrides.global = null;
    SharedPreferences.setMockInitialValues({});
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final paths = <String>[];
    final contentTypes = <String?>[];
    final bodies = <Map<String, Object?>>[];
    server.listen((request) async {
      paths.add(request.uri.path);
      contentTypes.add(request.headers.value(HttpHeaders.contentTypeHeader));
      final text = await utf8.decodeStream(request);
      bodies.add(jsonDecode(text) as Map<String, Object?>);
      if (request.uri.path == '/v1/decide') {
        request.response
          ..statusCode = HttpStatus.found
          ..headers.set(
            HttpHeaders.locationHeader,
            'http://127.0.0.1:${server.port}/elsewhere',
          );
      } else {
        request.response.statusCode = HttpStatus.ok;
        request.response.write('{"accepted":1,"rejected":[],"warnings":[]}');
      }
      await request.response.close();
    });
    addTearDown(() => server.close(force: true));

    await Ayumi.instance.start(
      AyumiConfig(
        endpoint: 'http://127.0.0.1:${server.port}',
        iosClientKey: 'ck_ios_test',
        androidClientKey: 'ck_android_test',
      ),
    );
    Ayumi.instance.screen('Home');
    await waitFor(() => paths.isNotEmpty);
    await Future<void>.delayed(const Duration(milliseconds: 300));

    expect(paths, ['/v1/decide']);
    expect(contentTypes.single, startsWith('application/json'));
    expect(bodies.single['platform'], 'android');
    expect(bodies.single['clientKey'], 'ck_android_test');
    final preferences = await SharedPreferences.getInstance();
    final keys = preferences.getKeys();
    expect(keys, containsAll(<String>['ayumi.v', 'ayumi.s']));
    expect(keys.every((key) => key.startsWith('ayumi.')), isTrue);

    Ayumi.instance.setUser('user-1');
    await waitFor(() => paths.length > 1);
    expect(paths, ['/v1/decide', '/v1/events']);
    expect(bodies.last['events'], hasLength(1));
  });

  group('stored state is readable', () {
    Future<bool Function()> watch(
      WidgetTester tester,
      TargetPlatform platform,
    ) async {
      var done = false;
      unawaited(
        ayumiStateReadable(WidgetsBinding.instance, platform)
            .then((_) => done = true),
      );
      await tester.pump();
      return () => done;
    }

    testWidgets('on iOS only once the app is resumed', (tester) async {
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      final done = await watch(tester, TargetPlatform.iOS);
      expect(done(), isFalse);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      await tester.pump();
      expect(done(), isFalse);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pump();
      expect(done(), isTrue);
    });

    testWidgets('on iOS a state not yet reported does not count',
        (tester) async {
      tester.binding.resetInternalState();
      expect(tester.binding.lifecycleState, isNull);
      final done = await watch(tester, TargetPlatform.iOS);
      expect(done(), isFalse);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pump();
      expect(done(), isTrue);
    });

    testWidgets('on iOS a resumed app is readable at once', (tester) async {
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      final done = await watch(tester, TargetPlatform.iOS);
      expect(done(), isTrue);
    });

    testWidgets('elsewhere it is readable at once', (tester) async {
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      final done = await watch(tester, TargetPlatform.android);
      expect(done(), isTrue);
    });
  });
}
