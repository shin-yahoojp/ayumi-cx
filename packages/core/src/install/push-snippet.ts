import type { InstallationSnippet } from '../model/clients.js'
import type { Client } from '../model/primitives.js'
import { SnippetError } from './snippets.js'

const IOS = [
  'import Foundation',
  '',
  '// Call AyumiPush.tokenChanged(fcmToken) in messaging(_:didReceiveRegistrationToken:) and at every launch.',
  '// Call AyumiPush.opened(response.notification.request.content.userInfo) in',
  '// userNotificationCenter(_:didReceive:withCompletionHandler:) and open the link it returns.',
  '@MainActor',
  'enum AyumiPush {',
  '  static func tokenChanged(_ fcmToken: String?) {',
  '    Ayumi.shared.setPushToken(fcmToken)',
  '  }',
  '',
  '  static func opened(_ userInfo: [AnyHashable: Any]) -> URL? {',
  '    Ayumi.shared.pushOpened(userInfo)',
  '  }',
  '}',
  '',
]

const ANDROID = [
  'package ayumi.setup',
  '',
  'import ayumi.*',
  'import android.net.Uri',
  'import android.os.Bundle',
  '',
  '// Call AyumiPush.tokenChanged(token) in onNewToken of your messaging service and at every launch.',
  '// Call AyumiPush.opened(intent.extras) in onCreate and onNewIntent of the launch activity,',
  '// and open the link it returns.',
  'object AyumiPush {',
  '  fun tokenChanged(token: String?) {',
  '    Ayumi.setPushToken(token)',
  '  }',
  '',
  '  fun opened(extras: Bundle?): Uri? = Ayumi.pushOpened(extras)',
  '}',
  '',
]

const FLUTTER = [
  "import 'ayumi.dart';",
  '',
  '// Pass the token of your messaging plugin at every launch and from its token refresh stream.',
  '// Pass message.data of the initial message and of the opened-app stream, and open the link.',
  'void ayumiPushTokenChanged(String? token) {',
  '  Ayumi.instance.setPushToken(token);',
  '}',
  '',
  'Uri? ayumiPushOpened(Map<String, Object?> data) {',
  '  return Ayumi.instance.pushOpened(data);',
  '}',
  '',
]

export function pushSnippet(client: Client): InstallationSnippet {
  switch (client) {
    case 'ios':
      return { fileName: 'AyumiPush.swift', language: 'swift', code: IOS.join('\n') }
    case 'android':
      return { fileName: 'AyumiPush.kt', language: 'kotlin', code: ANDROID.join('\n') }
    case 'flutter':
      return { fileName: 'ayumi_push.dart', language: 'dart', code: FLUTTER.join('\n') }
    default:
      throw new SnippetError('invalid_client')
  }
}
