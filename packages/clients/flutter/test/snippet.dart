import 'package:ayumi/ayumi.dart';

Future<void> startAyumi() {
  return Ayumi.instance.start(
    const AyumiConfig(
      endpoint: 'https://ayumi.example.com',
      iosClientKey: 'ck_ios_example',
      androidClientKey: 'ck_android_example',
    ),
  );
}
