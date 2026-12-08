@TestOn('browser')
library;

import 'package:ayumi/ayumi.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('on the web start leaves the client inactive and says why', () async {
    final logs = <String>[];
    final original = debugPrint;
    debugPrint = (String? message, {int? wrapWidth}) => logs.add('$message');
    addTearDown(() => debugPrint = original);

    Ayumi.instance.record('early');
    await Ayumi.instance.start(const AyumiConfig(
      endpoint: 'https://ayumi.example.com',
      iosClientKey: 'ck_ios_test',
      androidClientKey: 'ck_android_test',
      debug: true,
    ));
    Ayumi.instance.record('later');
    Ayumi.instance.optOut();

    expect(logs, ['Ayumi: inactive, this target is not iOS or Android']);
  });
}
