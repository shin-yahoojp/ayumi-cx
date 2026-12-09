import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:webview_flutter/webview_flutter.dart';

// ===========================================================================
// Public API
// ===========================================================================

class AyumiConfig {
  const AyumiConfig({
    required this.endpoint,
    this.iosClientKey,
    this.androidClientKey,
    this.autoScreenTracking = true,
    this.autoLifecycle = true,
    this.requireConsent = false,
    this.linkSchemes = const [],
    this.allowHttpLinks = false,
    this.appVersion,
    this.timezone,
    this.debug = false,
  }) : assert(iosClientKey != null || androidClientKey != null,
            'AyumiConfig needs iosClientKey, androidClientKey or both');

  final String endpoint;
  final String? iosClientKey;
  final String? androidClientKey;
  final bool autoScreenTracking;
  final bool autoLifecycle;
  final bool requireConsent;
  final List<String> linkSchemes;
  final bool allowHttpLinks;
  final String? appVersion;
  final String? timezone;
  final bool debug;
}

abstract class AyumiEvent {
  String get name;
  Map<String, Object> get properties;
}

class AyumiNavigatorObserver extends NavigatorObserver {
  AyumiNavigatorObserver() : _client = Ayumi.instance;

  @visibleForTesting
  AyumiNavigatorObserver.forClient(Ayumi client) : _client = client;

  final Ayumi _client;

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) {
    _client._observerReport(this, route);
  }

  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) {
    if (previousRoute != null) _client._observerReport(this, previousRoute);
  }

  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) {
    if (newRoute != null && newRoute.isCurrent) {
      _client._observerReport(this, newRoute);
    }
  }

  @override
  void didRemove(Route<dynamic> route, Route<dynamic>? previousRoute) {
    if (previousRoute != null && previousRoute.isCurrent) {
      _client._observerReport(this, previousRoute);
    }
  }
}

class Ayumi {
  Ayumi._(this._environment);

  @visibleForTesting
  Ayumi.withEnvironment(AyumiEnvironment environment)
      : _environment = environment;

  static final Ayumi instance = Ayumi._(null);

  static const int _maxBufferedCommands = 200;

  final AyumiEnvironment? _environment;
  bool Function(Uri)? onLink;

  _Engine? _engine;
  bool _starting = false;
  final List<void Function(_Engine)> _buffered = [];
  bool _inactive = false;
  AyumiNavigatorObserver? _observer;

  Future<void> start(AyumiConfig config) async {
    if (_starting) return;
    _starting = true;
    try {
      final environment = _environment ?? _platformEnvironment(this);
      final engine = _Engine.create(this, config, environment);
      if (engine == null) {
        _inactive = true;
        _buffered.clear();
        return;
      }
      await environment.readable();
      // Nothing is sent before the kept calls are replayed, so a kept optOut() stops what the last run left.
      engine.holdDelivery();
      await engine.boot(environment.foreground());
      _engine = engine;
      environment.lifecycle(_LifecycleObserver(engine));
      final pending = List<void Function(_Engine)>.of(_buffered);
      _buffered.clear();
      for (final command in pending) {
        engine.guard(() => command(engine));
      }
      engine.guard(engine.releaseDelivery);
    } catch (error) {
      _buffered.clear();
      if (config.debug) {
        debugPrint('Ayumi: start failed (${error.runtimeType})');
      }
    }
  }

  void record(String name, {Map<String, Object> properties = const {}}) {
    _dispatch((engine) => engine.record(name, properties));
  }

  void recordEvent(AyumiEvent event) {
    try {
      final name = event.name;
      final properties = event.properties;
      _dispatch((engine) => engine.record(name, properties));
    } catch (_) {
      _dispatch((engine) => engine.debug('event dropped: unreadable'));
    }
  }

  void setUser(
    String userId, {
    String? proof,
    Map<String, Object> profile = const {},
  }) {
    _dispatch((engine) => engine.setUser(userId, proof, profile));
  }

  void setProfile(Map<String, Object> profile) {
    _dispatch((engine) => engine.setProfile(profile));
  }

  void screen(String name) {
    _reportScreen(name);
  }

  void reset() => _dispatch((engine) => engine.reset(), alwaysBuffer: true);

  void optOut() => _dispatch((engine) => engine.optOut(), alwaysBuffer: true);

  void optIn() => _dispatch((engine) => engine.optIn(), alwaysBuffer: true);

  void flush() => _dispatch((engine) => engine.flush());

  void preview(bool on) => _dispatch((engine) => engine.preview(on));

  void setPushToken(String? token) =>
      _dispatch((engine) => engine.setPushToken(token));

  Uri? pushOpened(Map<String, Object?> data) {
    try {
      final engine = _engine;
      final opened = AyumiRules.pushOpenData(
        data,
        engine?.linkSchemes ?? const [],
        engine?.allowHttpLinks ?? false,
      );
      final token = data['ayumi'];
      if (!opened.record || token is! String) return null;
      _dispatch((engine) => engine.pushOpened(token));
      final link = opened.link;
      if (engine == null || link == null) return null;
      return Uri.tryParse(link);
    } catch (_) {
      return null;
    }
  }

  void _dispatch(void Function(_Engine) command, {bool alwaysBuffer = false}) {
    if (_inactive) return;
    final engine = _engine;
    if (engine != null) {
      engine.guard(() => command(engine));
      return;
    }
    // Consent and reset are never dropped: losing one would record a person who opted out.
    if (alwaysBuffer || _buffered.length < _maxBufferedCommands) {
      _buffered.add(command);
    }
  }

  void _reportScreen(String name, {bool automatic = false}) {
    final valid = AyumiRules.validateScreenName(name);
    _dispatch((engine) {
      if (automatic && !engine.autoScreenTracking) return;
      if (valid == null) {
        engine.debug('screen dropped: invalid name');
        return;
      }
      engine.screen(valid);
    });
  }

  void _observerReport(AyumiNavigatorObserver observer, Route<dynamic> route) {
    try {
      _observer = observer;
      final name = route.settings.name;
      if (name == null || name.isEmpty) return;
      _reportScreen(name, automatic: true);
    } catch (_) {
      return;
    }
  }

  @visibleForTesting
  OverlayState? get hostOverlay => _rootOverlay();

  OverlayState? _rootOverlay() {
    final navigator = _observer?.navigator;
    if (navigator == null || !navigator.mounted) return null;
    return Overlay.maybeOf(navigator.context, rootOverlay: true) ??
        navigator.overlay;
  }
}

// ===========================================================================
// Rules shared with every client (the conformance vectors test these)
// ===========================================================================

enum AyumiGateOutcome {
  impression,
  exposure,
  occupied,
  failed,
  discard,
  ignore,
  system
}

@visibleForTesting
class AyumiGate {
  final Set<String> _handled = {};
  bool _exclusiveExposed = false;
  final List<({String campaignId, bool exclusive, String? position})> _visible =
      [];

  AyumiGateOutcome fire({
    required String campaignId,
    required String? variantId,
    required bool exclusive,
    required String? position,
    bool system = false,
    bool? renders,
  }) {
    if (system) return AyumiGateOutcome.system;
    if (_handled.contains(campaignId)) return AyumiGateOutcome.ignore;
    _handled.add(campaignId);
    if (exclusive && (_exclusiveExposed || _visible.any((m) => m.exclusive))) {
      return AyumiGateOutcome.discard;
    }
    if (exclusive) _exclusiveExposed = true;
    if (variantId == null) return AyumiGateOutcome.exposure;
    if (_visible.any((m) => m.position == position)) {
      return AyumiGateOutcome.occupied;
    }
    if (renders == false) return AyumiGateOutcome.failed;
    _visible.add(
      (campaignId: campaignId, exclusive: exclusive, position: position),
    );
    return AyumiGateOutcome.impression;
  }

  bool close(String campaignId) {
    final index = _visible.indexWhere((m) => m.campaignId == campaignId);
    if (index == -1) return false;
    _visible.removeAt(index);
    return true;
  }
}

@visibleForTesting
class AyumiCondition {
  const AyumiCondition(this.property, this.operator, this.value);

  final String property;
  final String operator;
  final Object? value;
}

@visibleForTesting
sealed class AyumiBridgeMessage {
  const AyumiBridgeMessage();
  Map<String, Object?> toJson();
}

@visibleForTesting
class AyumiBridgeReady extends AyumiBridgeMessage {
  const AyumiBridgeReady(this.x, this.y, this.width, this.height);

  final double x;
  final double y;
  final double width;
  final double height;

  @override
  Map<String, Object?> toJson() =>
      {'type': 'ready', 'x': x, 'y': y, 'width': width, 'height': height};
}

@visibleForTesting
class AyumiBridgeClick extends AyumiBridgeMessage {
  const AyumiBridgeClick(this.label, this.link);

  final String? label;
  final int? link;

  @override
  Map<String, Object?> toJson() =>
      {'type': 'click', 'label': label, 'link': link};
}

@visibleForTesting
class AyumiBridgeDismiss extends AyumiBridgeMessage {
  const AyumiBridgeDismiss();

  @override
  Map<String, Object?> toJson() => {'type': 'dismiss'};
}

@visibleForTesting
abstract final class AyumiRules {
  static const int maxSafeInteger = 9007199254740991;
  static const int sessionTimeoutMs = 30 * 60 * 1000;
  static const int weekMs = 7 * 24 * 60 * 60 * 1000;
  static const int batchEvents = 20;
  static const int batchBytes = 61440;
  static const int queueEvents = 1000;
  static const int queueUnits = 524288;
  static const int maxDwellMs = 86400000;

  static final RegExp _eventName = RegExp(r'^[A-Za-z][A-Za-z0-9_.:-]{0,63}$');
  static final RegExp _propertyKey = RegExp(r'^[A-Za-z_][A-Za-z0-9_]{0,63}$');
  static final RegExp _clientId = RegExp(r'^[a-z0-9-]{16,64}$');
  static final RegExp _scheme = RegExp(r'^[A-Za-z][A-Za-z0-9+.-]*$');
  static final RegExp _retryAfter = RegExp(r'^[0-9]{1,3}$');
  static final RegExp _opaque = RegExp(r'^[A-Za-z0-9._:-]{1,256}$');
  static final RegExp _token = RegExp(r'^[A-Za-z0-9._-]{1,4096}$');
  static final RegExp _locale = RegExp(r'^[A-Za-z0-9-]{1,35}$');
  static final RegExp _timezone = RegExp(r'^[A-Za-z0-9_+/-]{1,64}$');

  static const Set<String> _forbiddenKeys = {
    '__proto__',
    'prototype',
    'constructor',
  };
  static const Set<String> _operators = {
    'eq',
    'neq',
    'gt',
    'gte',
    'lt',
    'lte',
    'contains',
    'exists',
    'not_exists',
  };
  static const Set<String> _neverStartsSession = {
    'page_leave',
    'screen_leave',
    'app_background',
    'campaign_exposure',
    'campaign_impression',
    'campaign_click',
    'campaign_dismiss',
  };
  static const Set<String> _neverFollowed = {
    'javascript',
    'data',
    'vbscript',
    'blob',
    'file',
    'about',
    'intent',
    'content',
    'filesystem',
    'view-source',
  };
  static const Set<String> _neverListed = {'ws', 'wss', 'ftp'};
  static const Set<String> eventTypes = {
    'session_start',
    'page_view',
    'page_leave',
    'screen_view',
    'screen_leave',
    'app_foreground',
    'app_background',
    'user_link',
    'profile_set',
    'custom',
    'campaign_exposure',
    'campaign_impression',
    'campaign_click',
    'campaign_dismiss',
    'push_open',
  };
  static const String _codeAlphabet = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';

  static bool hasControl(String text) {
    for (var i = 0; i < text.length; i += 1) {
      final c = text.codeUnitAt(i);
      if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) return true;
    }
    return false;
  }

  static String truncateUnits(String text, int max) {
    if (text.length <= max) return text;
    final last = text.codeUnitAt(max - 1);
    final end = last >= 0xd800 && last <= 0xdbff ? max - 1 : max;
    return text.substring(0, end);
  }

  static bool validateEventName(Object? name) {
    if (name is! String || !_eventName.hasMatch(name)) return false;
    return name.substring(0, min(5, name.length)).toLowerCase() != 'ayumi';
  }

  static Map<String, Object>? validateProperties(Object? input) =>
      _validateMap(input, 32, 1024);

  static Map<String, Object>? validateProfile(Object? input) =>
      _validateMap(input, 50, 256);

  static Map<String, Object>? _validateMap(
    Object? input,
    int maxCount,
    int maxString,
  ) {
    if (input is! Map) return null;
    final result = <String, Object>{};
    var count = 0;
    for (final entry in input.entries) {
      final Object? key = entry.key;
      final Object? item = entry.value;
      if (key is! String) return null;
      if (item == null) continue;
      if (_forbiddenKeys.contains(key) || !_propertyKey.hasMatch(key)) {
        return null;
      }
      if (!_validScalar(item, maxString)) return null;
      count += 1;
      if (count > maxCount) return null;
      result[key] = item;
    }
    return result;
  }

  static bool _validScalar(Object item, int maxString) {
    if (item is String) return item.length <= maxString;
    if (item is bool) return true;
    if (item is int) return item <= maxSafeInteger && item >= -maxSafeInteger;
    if (item is double) {
      if (!item.isFinite) return false;
      return item != item.truncateToDouble() ||
          item.abs() <= maxSafeInteger.toDouble();
    }
    return false;
  }

  static String? validateUserId(Object? input) {
    if (input is! String) return null;
    final value = ecmaTrim(input);
    if (value.isEmpty || value.length > 256 || hasControl(value)) return null;
    return value;
  }

  static String? validateScreenName(Object? input) {
    if (input is! String || input.isEmpty || hasControl(input)) return null;
    return truncateUnits(input, 128);
  }

  static String truncateTitle(String input) => truncateUnits(input, 256);

  static bool validProof(String proof) =>
      _token.hasMatch(proof) && proof.length <= 256;

  static bool validClientId(String id) => _clientId.hasMatch(id);

  static bool _isEcmaSpace(int c) =>
      c == 0x09 ||
      c == 0x0a ||
      c == 0x0b ||
      c == 0x0c ||
      c == 0x0d ||
      c == 0x20 ||
      c == 0xa0 ||
      c == 0x1680 ||
      (c >= 0x2000 && c <= 0x200a) ||
      c == 0x2028 ||
      c == 0x2029 ||
      c == 0x202f ||
      c == 0x205f ||
      c == 0x3000 ||
      c == 0xfeff;

  static String ecmaTrim(String input) {
    var start = 0;
    var end = input.length;
    while (start < end && _isEcmaSpace(input.codeUnitAt(start))) {
      start += 1;
    }
    while (end > start && _isEcmaSpace(input.codeUnitAt(end - 1))) {
      end -= 1;
    }
    return input.substring(start, end);
  }

  static List<AyumiCondition>? parseConditions(Object? input) {
    if (input == null) return const [];
    if (input is! List || input.length > 5) return null;
    final result = <AyumiCondition>[];
    for (final item in input) {
      if (item is! Map) return null;
      final property = item['property'];
      final operator = item['operator'];
      final value = item['value'];
      if (property is! String || property.length > 64) return null;
      if (operator is! String || !_operators.contains(operator)) return null;
      if (value != null &&
          value is! String &&
          value is! num &&
          value is! bool) {
        return null;
      }
      result.add(AyumiCondition(property, operator, value));
    }
    return result;
  }

  static bool evaluateConditions(
    List<AyumiCondition> conditions,
    Map<String, Object?> properties,
  ) =>
      conditions.every((c) => _evaluateCondition(c, properties));

  static bool _evaluateCondition(
    AyumiCondition condition,
    Map<String, Object?> properties,
  ) {
    final actual = properties[condition.property];
    final present = actual != null;
    final expected = condition.value;
    final hasValue = expected != null;
    switch (condition.operator) {
      case 'exists':
        return present;
      case 'not_exists':
        return !present;
      case 'eq':
        return hasValue && present && _sameScalar(actual, expected);
      case 'neq':
        return !hasValue || !present || !_sameScalar(actual, expected);
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
        if (!hasValue || !present || actual is! num || expected is! num) {
          return false;
        }
        final a = actual.toDouble();
        final b = expected.toDouble();
        if (condition.operator == 'gt') return a > b;
        if (condition.operator == 'gte') return a >= b;
        if (condition.operator == 'lt') return a < b;
        return a <= b;
      case 'contains':
        return hasValue &&
            present &&
            actual is String &&
            expected is String &&
            actual.contains(expected);
      default:
        return false;
    }
  }

  static bool _sameScalar(Object actual, Object expected) {
    if (actual is String && expected is String) return actual == expected;
    if (actual is bool && expected is bool) return actual == expected;
    if (actual is num && expected is num) {
      return actual.toDouble() == expected.toDouble();
    }
    return false;
  }

  static String formatTimestamp(int epochMs) {
    final t = DateTime.fromMillisecondsSinceEpoch(epochMs, isUtc: true);
    String pad(int value, int width) => value.toString().padLeft(width, '0');
    return '${pad(t.year, 4)}-${pad(t.month, 2)}-${pad(t.day, 2)}'
        'T${pad(t.hour, 2)}:${pad(t.minute, 2)}:${pad(t.second, 2)}'
        '.${pad(t.millisecond, 3)}Z';
  }

  static int? parseRetryAfter(String? header) {
    if (header == null) return null;
    final text = ecmaTrim(header);
    if (!_retryAfter.hasMatch(text)) return null;
    final seconds = int.parse(text);
    return seconds >= 1 && seconds <= 600 ? seconds : null;
  }

  static int backoffDelayMs(int failures, String? retryAfter, double random) {
    final seconds = parseRetryAfter(retryAfter);
    if (seconds != null) return (seconds * (1 + 0.2 * random) * 1000).round();
    final exponent = max(0, min(failures - 1, 9));
    final base = min(300, 1 << exponent);
    return (base * (0.8 + 0.4 * random) * 1000).round();
  }

  static AyumiBridgeMessage? validateBridgeMessage(
      Object? json, int linkCount) {
    if (json is! String || json.length > 4096) return null;
    Object? parsed;
    try {
      parsed = jsonDecode(json);
    } on FormatException {
      return null;
    }
    if (parsed is! Map) return null;
    final type = parsed['type'];
    if (type == 'dismiss') return const AyumiBridgeDismiss();
    if (type == 'ready') {
      final values = <double>[];
      for (final key in const ['x', 'y', 'width', 'height']) {
        final n = parsed[key];
        if (n is! num || !n.isFinite || n < 0 || n > 100000) return null;
        values.add(n.toDouble());
      }
      return AyumiBridgeReady(values[0], values[1], values[2], values[3]);
    }
    if (type == 'click') {
      final label = parsed['label'];
      if (label != null && (label is! String || label.length > 64)) return null;
      final link = parsed['link'];
      int? index;
      if (link != null) {
        if (link is! num || !link.isFinite || link != link.truncateToDouble()) {
          return null;
        }
        if (link < 0 || link >= linkCount) return null;
        index = link.toInt();
      }
      return AyumiBridgeClick(label as String?, index);
    }
    return null;
  }

  static bool _hasUnsafeCharacter(String url) {
    for (var i = 0; i < url.length; i += 1) {
      final c = url.codeUnitAt(i);
      if (c <= 0x20 || c == 0x5c || (c >= 0x7f && c <= 0x9f)) return true;
    }
    return false;
  }

  static bool mayFollowLink(
    Object? url,
    List<String> linkSchemes,
    bool allowHttpLinks,
  ) {
    if (url is! String || url.length > 2048 || _hasUnsafeCharacter(url)) {
      return false;
    }
    final colon = url.indexOf(':');
    if (colon < 1 || !_scheme.hasMatch(url.substring(0, colon))) return false;
    final scheme = url.substring(0, colon).toLowerCase();
    if (_neverFollowed.contains(scheme)) return false;
    if (scheme == 'https' || scheme == 'http') {
      if (scheme == 'http' && !allowHttpLinks) return false;
      final rest = url.substring(colon + 1);
      if (!rest.startsWith('//')) return false;
      final authority = rest.substring(2).split(RegExp('[/?#]')).first;
      return authority.isNotEmpty && !authority.contains('@');
    }
    if (scheme == 'mailto' || scheme == 'tel') return true;
    if (_neverListed.contains(scheme)) return false;
    return linkSchemes.any((listed) => listed.toLowerCase() == scheme);
  }

  static bool startsSession(int? lastEventAtMs, int nowMs, String eventType) {
    if (_neverStartsSession.contains(eventType)) return false;
    if (lastEventAtMs == null) return true;
    return nowMs - lastEventAtMs >= sessionTimeoutMs;
  }

  static ({List<int> expired, int take}) buildBatch(
    List<({String visitorId, int createdAtMs, int bytes})> queue,
    int nowMs,
  ) {
    final expired = <int>[];
    final alive = <({String visitorId, int createdAtMs, int bytes})>[];
    for (var index = 0; index < queue.length; index += 1) {
      final entry = queue[index];
      if (nowMs - entry.createdAtMs > weekMs) {
        expired.add(index);
      } else {
        alive.add(entry);
      }
    }
    var take = 0;
    var bytes = 0;
    for (final entry in alive) {
      if (take == batchEvents) break;
      if (take > 0 &&
          (entry.visitorId != alive.first.visitorId ||
              bytes + entry.bytes > batchBytes)) {
        break;
      }
      take += 1;
      bytes += entry.bytes;
    }
    return (expired: expired, take: take);
  }

  static bool isProtectedEvent(String type) =>
      type == 'user_link' ||
      type == 'push_open' ||
      type.startsWith('campaign_');

  static int overflowIndex(List<String> types) {
    final index = types.indexWhere((type) => !isProtectedEvent(type));
    return index == -1 ? 0 : index;
  }

  // ---- push (§14.4, CL-17) ------------------------------------------------

  static const int pushRefreshMs = 30 * 24 * 60 * 60 * 1000;
  static final RegExp _pushToken = RegExp(r'^[A-Za-z0-9_.:-]{32,4096}$');
  static final RegExp _openTokenPart = RegExp(r'^[A-Za-z0-9_-]+$');

  static bool pushTokenValid(Object? value) =>
      value is String && _pushToken.hasMatch(value);

  static bool openTokenShape(Object? value) {
    if (value is! String || value.length > 1024) return false;
    final parts = value.split('.');
    return parts.length == 2 && parts.every(_openTokenPart.hasMatch);
  }

  static ({bool record, String? link}) pushOpenData(
    Map<String, Object?> data,
    List<String> linkSchemes,
    bool allowHttpLinks,
  ) {
    if (!openTokenShape(data['ayumi'])) return (record: false, link: null);
    final link = data['ayumi_link'];
    final followed =
        link is String && mayFollowLink(link, linkSchemes, allowHttpLinks);
    return (record: true, link: followed ? link : null);
  }

  static String pushTokenDigest(String token) {
    final hash = _sha256(utf8.encode(token));
    return hash[0].toRadixString(16).padLeft(8, '0') +
        hash[1].toRadixString(16).padLeft(8, '0');
  }

  static String pushRefreshDue(
    ({String digest, String visitorId, int atMs})? stored,
    String? digest,
    String visitorId,
    int nowMs,
  ) {
    if (digest == null) return stored == null ? 'none' : 'remove';
    if (stored == null ||
        stored.digest != digest ||
        stored.visitorId != visitorId) {
      return 'register';
    }
    if (nowMs < stored.atMs || nowMs - stored.atMs >= pushRefreshMs) {
      return 'register';
    }
    return 'none';
  }

  static const int _mask32 = 0xffffffff;
  static const List<int> _sha256Initial = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, //
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  static const List<int> _sha256Rounds = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, //
    0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];

  static int _rotr(int x, int n) => ((x >> n) | (x << (32 - n))) & _mask32;

  static List<int> _sha256(List<int> message) {
    final length = message.length;
    final padded = Uint8List(((length + 9 + 63) ~/ 64) * 64);
    padded.setRange(0, length, message);
    padded[length] = 0x80;
    final bits = length * 8;
    for (var i = 0; i < 4; i += 1) {
      padded[padded.length - 1 - i] = (bits >> (8 * i)) & 0xff;
    }
    final h = List<int>.of(_sha256Initial);
    final w = List<int>.filled(64, 0);
    for (var chunk = 0; chunk < padded.length; chunk += 64) {
      for (var i = 0; i < 16; i += 1) {
        final j = chunk + i * 4;
        w[i] = (padded[j] << 24) |
            (padded[j + 1] << 16) |
            (padded[j + 2] << 8) |
            padded[j + 3];
      }
      for (var i = 16; i < 64; i += 1) {
        final s0 =
            _rotr(w[i - 15], 7) ^ _rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
        final s1 = _rotr(w[i - 2], 17) ^ _rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) & _mask32;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3];
      var e = h[4], f = h[5], g = h[6], k = h[7];
      for (var i = 0; i < 64; i += 1) {
        final s1 = _rotr(e, 6) ^ _rotr(e, 11) ^ _rotr(e, 25);
        final choice = (e & f) ^ ((~e & _mask32) & g);
        final t1 = (k + s1 + choice + _sha256Rounds[i] + w[i]) & _mask32;
        final s0 = _rotr(a, 2) ^ _rotr(a, 13) ^ _rotr(a, 22);
        final majority = (a & b) ^ (a & c) ^ (b & c);
        final t2 = (s0 + majority) & _mask32;
        k = g;
        g = f;
        f = e;
        e = (d + t1) & _mask32;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) & _mask32;
      }
      h[0] = (h[0] + a) & _mask32;
      h[1] = (h[1] + b) & _mask32;
      h[2] = (h[2] + c) & _mask32;
      h[3] = (h[3] + d) & _mask32;
      h[4] = (h[4] + e) & _mask32;
      h[5] = (h[5] + f) & _mask32;
      h[6] = (h[6] + g) & _mask32;
      h[7] = (h[7] + k) & _mask32;
    }
    return h;
  }

  static String classifyStatus(int status) {
    if (status >= 200 && status <= 299) return 'remove';
    if (status == 408 || status == 429 || (status >= 500 && status <= 599)) {
      return 'retry';
    }
    return 'drop';
  }

  static String? localeFromPlatform(String localeName) {
    var value = localeName.replaceAll('_', '-');
    final cut = value.indexOf(RegExp('[.@]'));
    if (cut != -1) value = value.substring(0, cut);
    return _locale.hasMatch(value) ? value : null;
  }

  static String? validTimezone(String? value) =>
      value != null && _timezone.hasMatch(value) ? value : null;

  static String? validAppVersion(String? value) => value != null &&
          value.isNotEmpty &&
          value.length <= 32 &&
          !hasControl(value)
      ? value
      : null;

  static String deviceTypeFor(double width, double height) =>
      min(width, height) >= 600 ? 'tablet' : 'mobile';

  static bool validOpaqueId(Object? value) =>
      value is String && _opaque.hasMatch(value);

  static bool validToken(Object? value) =>
      value is String && _token.hasMatch(value);

  static Uri? validateEndpoint(String endpoint) {
    final Uri uri;
    try {
      uri = Uri.parse(endpoint);
    } on FormatException {
      return null;
    }
    if (uri.host.isEmpty || uri.userInfo.isNotEmpty) return null;
    if (uri.hasQuery || uri.hasFragment) return null;
    final scheme = uri.scheme.toLowerCase();
    if (scheme == 'https') return uri;
    if (scheme == 'http' && isLoopbackHost(uri.host)) return uri;
    return null;
  }

  static bool isLoopbackHost(String host) {
    final lower = host.toLowerCase();
    if (lower == 'localhost' || lower == '::1' || lower == '[::1]') return true;
    final parts = lower.split('.');
    if (parts.length != 4 || parts.first != '127') return false;
    return parts.every((p) {
      final n = int.tryParse(p);
      return n != null && n >= 0 && n <= 255 && p == '$n';
    });
  }

  static Uri endpointPath(Uri base, String path) {
    var prefix = base.path;
    while (prefix.endsWith('/')) {
      prefix = prefix.substring(0, prefix.length - 1);
    }
    return base.replace(path: '$prefix$path');
  }

  static String uuid(Random random) {
    final bytes = List<int>.generate(16, (_) => random.nextInt(256));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-'
        '${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
  }

  static String previewCode(Random random) => String.fromCharCodes(
        List<int>.generate(
          10,
          (_) => _codeAlphabet.codeUnitAt(random.nextInt(_codeAlphabet.length)),
        ),
      );

  static Rect clampToFrame(AyumiBridgeReady ready, Size frame) {
    final left = min(ready.x, frame.width);
    final top = min(ready.y, frame.height);
    final right = min(ready.x + ready.width, frame.width);
    final bottom = min(ready.y + ready.height, frame.height);
    return Rect.fromLTRB(left, top, right, bottom);
  }
}

// ===========================================================================
// Seams (platform services, replaceable in tests)
// ===========================================================================

@visibleForTesting
abstract class AyumiStore {
  Future<void> load();
  String? read(String key);
  Future<bool> write(String key, String value);
  Future<bool> remove(String key);
}

@visibleForTesting
class AyumiResponse {
  const AyumiResponse(this.status, {this.retryAfter, this.body});

  final int status;
  final String? retryAfter;
  final String? body;
}

@visibleForTesting
abstract class AyumiTransport {
  Future<AyumiResponse> post(Uri url, String body);
}

@visibleForTesting
class AyumiSurfaceRequest {
  const AyumiSurfaceRequest({
    required this.document,
    required this.modal,
    required this.dismissOnBackdrop,
  });

  final String document;
  final bool modal;
  final bool dismissOnBackdrop;
}

@visibleForTesting
abstract class AyumiSurfaceListener {
  void onBridgeMessage(String json);
  void onFailed(String renderError);
  void onBackdropTap();
}

@visibleForTesting
abstract class AyumiSurface {
  void show(AyumiBridgeReady ready);
  void dispose();
}

@visibleForTesting
typedef AyumiSurfaceFactory = AyumiSurface? Function(
  AyumiSurfaceRequest request,
  AyumiSurfaceListener listener,
);

@visibleForTesting
class AyumiDeviceInfo {
  const AyumiDeviceInfo({this.locale, this.deviceType});

  final String? locale;
  final String? deviceType;
}

@visibleForTesting
class AyumiEnvironment {
  const AyumiEnvironment({
    required this.store,
    required this.transport,
    required this.timer,
    required this.now,
    required this.random,
    required this.surfaces,
    required this.device,
    required this.log,
    required this.foreground,
    required this.lifecycle,
    required this.readable,
    required this.platform,
  });

  final AyumiStore store;
  final AyumiTransport transport;
  final Timer Function(Duration delay, void Function() callback) timer;
  final int Function() now;
  final Random random;
  final AyumiSurfaceFactory surfaces;
  final AyumiDeviceInfo Function() device;
  final void Function(String line) log;
  final bool Function() foreground;
  final void Function(WidgetsBindingObserver observer) lifecycle;
  final Future<void> Function() readable;
  final TargetPlatform? platform;
}

@visibleForTesting
class AyumiNavigationGuard {
  AyumiNavigationGuard({required bool initialLoadReported})
      : _open = initialLoadReported;

  // Only WebKit reports the initial loadHtmlString as a navigation request;
  // elsewhere the first request can only come from the document itself.
  static bool reportsInitialLoad(TargetPlatform platform) =>
      platform == TargetPlatform.iOS || platform == TargetPlatform.macOS;

  bool _open;

  NavigationDecision decide(NavigationRequest request) {
    final first = _open;
    _open = false;
    if (first && request.isMainFrame && request.url == 'about:blank') {
      return NavigationDecision.navigate;
    }
    return NavigationDecision.prevent;
  }

  void close() {
    _open = false;
  }
}

// ===========================================================================
// Engine
// ===========================================================================

class _Keys {
  static const String visitor = 'ayumi.v';
  static const String session = 'ayumi.s';
  static const String consent = 'ayumi.c';
  static const String queue = 'ayumi.q';
  static const String leave = 'ayumi.l';
  static const String push = 'ayumi.push';
  static const String pushRemoval = 'ayumi.pr';
}

class _Session {
  _Session(this.id, this.last);

  final String id;
  int last;
}

class _Entry {
  _Entry(this.visitorId, this.createdAtMs, this.event)
      : stored = jsonEncode({'v': visitorId, 't': createdAtMs, 'e': event}),
        bytes = utf8.encode(jsonEncode(event)).length;

  final String visitorId;
  final int createdAtMs;
  final Map<String, Object?> event;
  final String stored;
  final int bytes;

  String get id => event['id']! as String;
  String get type => event['type']! as String;

  static _Entry? parse(Object? input) {
    if (input is! Map) return null;
    final visitorId = input['v'];
    final createdAtMs = input['t'];
    final event = input['e'];
    if (visitorId is! String || !AyumiRules.validClientId(visitorId)) {
      return null;
    }
    if (createdAtMs is! int || event is! Map<String, Object?>) return null;
    final id = event['id'];
    final type = event['type'];
    final sessionId = event['sessionId'];
    if (id is! String || !AyumiRules.validClientId(id)) return null;
    if (sessionId is! String || !AyumiRules.validClientId(sessionId)) {
      return null;
    }
    if (type is! String || !AyumiRules.eventTypes.contains(type)) return null;
    if (event['timestamp'] is! String) return null;
    return _Entry(visitorId, createdAtMs, event);
  }
}

enum _TransportState { idle, sending, backoff }

class _Decision {
  _Decision(this.locationSeq, this.generation);

  final int locationSeq;
  final int generation;
  Timer? deadline;
}

class _Flight {
  _Flight(this.ids, this.decision, this.generation, this.visitorId);

  final Set<String> ids;
  final _Decision? decision;
  final int generation;
  final String visitorId;
}

class _PushRequest {
  _PushRequest(this.visitorId, this.token, this.digest, this.pendingRemoval);

  final String visitorId;
  final String? token;
  final String? digest;
  final bool pendingRemoval;
}

class _Trigger {
  const _Trigger(this.type, {this.dwellMs = 0, this.name, this.conditions});

  final String type;
  final int dwellMs;
  final String? name;
  final List<AyumiCondition>? conditions;
}

class _Message {
  const _Message({
    required this.campaignId,
    required this.variantId,
    required this.token,
    required this.exclusive,
    required this.trigger,
    required this.position,
    required this.modal,
    required this.dismissOnBackdrop,
    required this.document,
    required this.links,
    required this.system,
  });

  final String campaignId;
  final String? variantId;
  final String token;
  final bool exclusive;
  final _Trigger trigger;
  final String? position;
  final bool modal;
  final bool dismissOnBackdrop;
  final String? document;
  final List<String> links;
  final bool system;
}

class _Armed {
  _Armed(this.message);

  final _Message message;
  Timer? dwellTimer;
}

class _Location {
  _Location(this.seq, this.name, this.leaveId, this.sessionId, this.visitorId);

  int seq;
  final String name;
  final String leaveId;
  final String sessionId;
  final String visitorId;
  int dwellMs = 0;
  int? resumedAtMs;
  bool decisionWanted = false;
  AyumiGate gate = AyumiGate();
  final List<_Armed> armed = [];
  final List<({String name, Map<String, Object> properties})> recent = [];

  int dwell(int now) {
    final running = resumedAtMs == null ? 0 : max(0, now - resumedAtMs!);
    return min(AyumiRules.maxDwellMs, dwellMs + running);
  }

  void pause(int now) {
    dwellMs = dwell(now);
    resumedAtMs = null;
  }

  void resume(int now) {
    resumedAtMs ??= now;
  }
}

class _Presented implements AyumiSurfaceListener {
  _Presented(this.engine, this.location, this.message);

  final _Engine engine;
  final _Location location;
  final _Message message;
  AyumiSurface? surface;
  Timer? readyTimer;
  bool ready = false;
  bool closed = false;

  @override
  void onBridgeMessage(String json) {
    if (closed) return;
    engine.guard(() => engine.bridgeMessage(this, json));
  }

  @override
  void onFailed(String renderError) {
    if (closed) return;
    engine.guard(() => engine.renderFailed(this, renderError));
  }

  @override
  void onBackdropTap() {
    if (closed || !message.modal || !message.dismissOnBackdrop) return;
    engine.guard(() => engine.userClose(this));
  }
}

class _LifecycleObserver extends WidgetsBindingObserver {
  _LifecycleObserver(this.engine);

  final _Engine engine;

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused) {
      engine.guard(engine.background);
    } else if (state == AppLifecycleState.resumed) {
      engine.guard(engine.foreground);
    }
  }
}

class _Engine {
  _Engine._(this._owner, this._config, this._env, this._endpoint,
      this._platform, this._clientKey);

  static const String _clientVersion = '1.0.0';
  static const int _maxResponseMessages = 12;
  static const int _maxDocumentBytes = 163840;

  final Ayumi _owner;
  final AyumiConfig _config;
  final AyumiEnvironment _env;
  final Uri _endpoint;
  final String _platform;
  final String _clientKey;

  String _consent = 'unset';
  String? _visitorId;
  _Session? _session;
  final List<_Entry> _queue = [];
  int _queueUnits = 0;
  _Entry? _leave;
  bool _foreground = true;
  _Location? _location;
  String? _screenName;
  int _locationCounter = 0;
  int _generation = 0;
  _Decision? _pending;
  _Flight? _flight;
  _TransportState _state = _TransportState.idle;
  int _failures = 0;
  bool _flushRequested = false;
  bool _deliveryHeld = false;
  bool _flushHeld = false;
  Timer? _flushTimer;
  Timer? _backoffTimer;
  Timer? _persistTimer;
  String? _previewCode;
  final List<_Presented> _presented = [];
  AyumiDeviceInfo _device = const AyumiDeviceInfo();
  String? _pushToken;
  bool _pushKnown = false;
  bool _pushHalted = false;
  String? _pushAckedVisitor;
  _PushRequest? _pushFlight;
  int _pushFailures = 0;
  Timer? _pushTimer;

  static _Engine? create(
      Ayumi owner, AyumiConfig config, AyumiEnvironment env) {
    final platform = switch (env.platform) {
      TargetPlatform.iOS => 'ios',
      TargetPlatform.android => 'android',
      _ => null,
    };
    if (platform == null) {
      if (config.debug) {
        env.log('Ayumi: inactive, this target is not iOS or Android');
      }
      return null;
    }
    final key =
        platform == 'ios' ? config.iosClientKey : config.androidClientKey;
    if (key == null) {
      if (config.debug) env.log('Ayumi: inactive, no client key for $platform');
      return null;
    }
    final endpoint = AyumiRules.validateEndpoint(config.endpoint);
    final keyValid = key.isNotEmpty &&
        key.length <= 256 &&
        !AyumiRules.hasControl(key) &&
        !key.contains(' ');
    if (endpoint == null || !keyValid) {
      if (config.debug) {
        env.log('Ayumi: inactive, the endpoint or the client key is invalid');
      }
      return null;
    }
    return _Engine._(owner, config, env, endpoint, platform, key);
  }

  bool get _allowed =>
      _consent == 'granted' || (_consent == 'unset' && !_config.requireConsent);

  int get _now => _env.now();

  bool get autoScreenTracking => _config.autoScreenTracking;

  List<String> get linkSchemes => _config.linkSchemes;

  bool get allowHttpLinks => _config.allowHttpLinks;

  void debug(String message) {
    if (_config.debug) _env.log('Ayumi: $message');
  }

  void guard(void Function() action) {
    try {
      action();
    } catch (error) {
      debug('internal failure (${error.runtimeType})');
    }
  }

  // ---- start-up ----------------------------------------------------------

  Future<void> boot(bool foreground) async {
    await _env.store.load();
    _foreground = foreground;
    try {
      _device = _env.device();
    } catch (_) {
      _device = const AyumiDeviceInfo();
    }
    final consent = _env.store.read(_Keys.consent);
    _consent = consent == 'granted' || consent == 'denied' ? consent! : 'unset';
    if (!_allowed) {
      _purgePersistedState();
      _keepPushRemoval();
      if (!_deliveryHeld) _pushCheck();
      return;
    }
    _loadState();
    final leave = _leave;
    if (leave != null) {
      _leave = null;
      unawaited(_env.store.remove(_Keys.leave));
      _enqueue(leave);
    }
    if (_foreground && _config.autoLifecycle) {
      _recordStartingSession('app_foreground', const {});
    }
    if (!_deliveryHeld) _pushCheck();
  }

  void _loadState() {
    final visitor = _env.store.read(_Keys.visitor);
    if (visitor != null && AyumiRules.validClientId(visitor)) {
      _visitorId = visitor;
    } else {
      _newVisitor();
    }
    _session = _parseSession(_env.store.read(_Keys.session));
    _queue.clear();
    _queueUnits = 0;
    for (final item in _decodeList(_env.store.read(_Keys.queue))) {
      final entry = _Entry.parse(item);
      if (entry != null) {
        _queue.add(entry);
        _queueUnits += entry.stored.length;
      }
    }
    _enforceBounds();
    _leave = _Entry.parse(_decodeObject(_env.store.read(_Keys.leave)));
  }

  static _Session? _parseSession(String? text) {
    final value = _decodeObject(text);
    if (value is! Map) return null;
    final id = value['id'];
    final last = value['last'];
    if (id is! String || !AyumiRules.validClientId(id) || last is! int) {
      return null;
    }
    return _Session(id, last);
  }

  static Object? _decodeObject(String? text) {
    if (text == null || text.length > AyumiRules.queueUnits * 2) return null;
    try {
      return jsonDecode(text);
    } on FormatException {
      return null;
    }
  }

  static List<Object?> _decodeList(String? text) {
    final value = _decodeObject(text);
    return value is List ? value : const [];
  }

  void _purgePersistedState() {
    for (final key in const [
      _Keys.visitor,
      _Keys.session,
      _Keys.queue,
      _Keys.leave,
    ]) {
      unawaited(_env.store.remove(key));
    }
  }

  // ---- public commands ---------------------------------------------------

  void record(String name, Map<String, Object> properties) {
    if (!AyumiRules.validateEventName(name)) {
      debug('event dropped: invalid name');
      return;
    }
    final valid = AyumiRules.validateProperties(properties);
    if (valid == null) {
      debug('event dropped: invalid properties');
      return;
    }
    if (!_allowed) return;
    _recordStartingSession('custom', {
      'name': name,
      if (valid.isNotEmpty) 'properties': valid,
    });
    final location = _location;
    if (location == null) return;
    location.recent.add((name: name, properties: valid));
    if (location.recent.length > 20) location.recent.removeAt(0);
    if (_foreground) _fireEventTriggers(location, name, valid);
  }

  void setUser(String userId, String? proof, Map<String, Object> profile) {
    final id = AyumiRules.validateUserId(userId);
    if (id == null) {
      debug('user dropped: invalid user id');
      return;
    }
    if (proof != null && !AyumiRules.validProof(proof)) {
      debug('user dropped: invalid proof');
      return;
    }
    final validProfile = AyumiRules.validateProfile(profile);
    if (validProfile == null) {
      debug('user dropped: invalid profile');
      return;
    }
    if (!_allowed) return;
    _recordStartingSession('user_link', {
      'userId': id,
      if (proof != null) 'proof': proof,
      if (validProfile.isNotEmpty) 'profile': validProfile,
    });
  }

  void setProfile(Map<String, Object> profile) {
    final valid = AyumiRules.validateProfile(profile);
    if (valid == null || valid.isEmpty) {
      debug('profile dropped: invalid or empty');
      return;
    }
    if (!_allowed) return;
    _recordStartingSession('profile_set', {'profile': valid});
  }

  void screen(String name) {
    if (name == _screenName) return;
    _screenName = name;
    if (!_allowed) return;
    final now = _now;
    final timedOut =
        AyumiRules.startsSession(_session?.last, now, 'screen_view');
    _endLocation(now, emitLeave: true, closeReason: 'navigation');
    if (timedOut) _beginSession(now);
    _startLocation(name, now);
  }

  void reset() {
    _generation += 1;
    _removeAllMessages();
    _clearPending();
    if (!_allowed) return;
    final now = _now;
    _endLocation(now, emitLeave: true, closeReason: null);
    _clearLeave();
    _newVisitor();
    _session = null;
    unawaited(_env.store.remove(_Keys.session));
    final name = _screenName;
    if (name != null) _startLocation(name, now);
    debug('reset');
  }

  void optOut() {
    _consent = 'denied';
    unawaited(_env.store.write(_Keys.consent, 'denied'));
    _generation += 1;
    _removeAllMessages();
    _clearPending();
    _location = null;
    _flushTimer?.cancel();
    _flushTimer = null;
    _persistTimer?.cancel();
    _persistTimer = null;
    _backoffTimer?.cancel();
    _backoffTimer = null;
    if (_state == _TransportState.backoff) _state = _TransportState.idle;
    _failures = 0;
    _flushRequested = false;
    _flushHeld = false;
    _queue.clear();
    _queueUnits = 0;
    _session = null;
    _visitorId = null;
    _leave = null;
    _previewCode = null;
    _purgePersistedState();
    _pushTimer?.cancel();
    _pushTimer = null;
    _pushFailures = 0;
    _keepPushRemoval();
    _pushCheck();
    debug('opted out');
  }

  void optIn() {
    final wasAllowed = _allowed;
    _consent = 'granted';
    unawaited(_env.store.write(_Keys.consent, 'granted'));
    if (wasAllowed) return;
    _loadState();
    final name = _screenName;
    if (name != null) _startLocation(name, _now);
    debug('opted in');
  }

  void flush() {
    _requestFlush();
  }

  void preview(bool on) {
    if (on) {
      if (_previewCode != null) return;
      if (!_allowed) {
        _env.log('Ayumi: preview mode needs consent; no request is made');
      }
      _previewCode = AyumiRules.previewCode(_env.random);
    } else {
      if (_previewCode == null) return;
      _previewCode = null;
    }
    _refreshLocation();
  }

  // ---- lifecycle ----------------------------------------------------------

  void background() {
    if (!_foreground) return;
    _foreground = false;
    if (!_allowed) return;
    final now = _now;
    final session = _session;
    if (_config.autoLifecycle && session != null) {
      _append('app_background', const {}, now, sessionId: session.id);
    }
    final location = _location;
    if (location != null) {
      location.pause(now);
      _cancelDwellTimers(location);
      final leave = _leaveEntry(location, now);
      _leave = leave;
      unawaited(_env.store.write(_Keys.leave, leave.stored));
    }
    _persistQueueNow();
    _requestFlush();
  }

  void foreground() {
    if (_foreground) return;
    _foreground = true;
    if (!_allowed) return;
    final now = _now;
    final timedOut =
        AyumiRules.startsSession(_session?.last, now, 'app_foreground');
    if (!timedOut) {
      _clearLeave();
      if (_config.autoLifecycle) _append('app_foreground', const {}, now);
      final location = _location;
      final name = _screenName;
      if (location != null) {
        location.resume(now);
        if (location.decisionWanted) _makePending(location);
        _evaluateArmed(location, arrival: false);
      } else if (name != null) {
        _startLocation(name, now);
      }
      _persistQueueNow();
      return;
    }
    final leave = _leave;
    final location = _location;
    if (leave != null) {
      _leave = null;
      unawaited(_env.store.remove(_Keys.leave));
      _enqueue(leave);
    } else if (location != null) {
      _appendLeave(location, now);
    }
    if (location != null) {
      _closeMessages(location, 'navigation');
      _disarm(location);
      _clearPendingFor(location);
      _location = null;
    }
    _beginSession(now);
    if (_config.autoLifecycle) _append('app_foreground', const {}, now);
    final name = _screenName;
    if (name != null) _startLocation(name, now);
    _persistQueueNow();
  }

  // ---- sessions and locations ---------------------------------------------

  void _recordStartingSession(String type, Map<String, Object> fields) {
    final now = _now;
    if (AyumiRules.startsSession(_session?.last, now, type)) {
      final location = _location;
      if (location != null && _session != null) {
        _endLocation(now, emitLeave: true, closeReason: 'navigation');
        _beginSession(now);
        _startLocation(location.name, now);
      } else {
        _beginSession(now);
      }
    }
    _append(type, fields, now);
  }

  void _beginSession(int now) {
    _session = _Session(AyumiRules.uuid(_env.random), now);
    _append('session_start', const {}, now);
    _writeSession();
  }

  void _writeSession() {
    final session = _session;
    if (session == null || !_allowed) return;
    unawaited(
      _env.store.write(
        _Keys.session,
        jsonEncode({'id': session.id, 'last': session.last}),
      ),
    );
  }

  void _startLocation(String name, int now) {
    if (AyumiRules.startsSession(_session?.last, now, 'screen_view')) {
      _beginSession(now);
    }
    final session = _session!;
    _locationCounter += 1;
    final location = _Location(
      _locationCounter,
      name,
      AyumiRules.uuid(_env.random),
      session.id,
      _visitorId!,
    );
    _location = location;
    _append(
        'screen_view',
        {
          'screen': {'name': name},
        },
        now);
    if (_foreground) {
      location.resume(now);
      _makePending(location);
    } else {
      location.decisionWanted = true;
    }
  }

  void _endLocation(int now, {required bool emitLeave, String? closeReason}) {
    final location = _location;
    if (location == null) return;
    if (_leave?.id == location.leaveId) _clearLeave();
    if (emitLeave) _appendLeave(location, now);
    if (closeReason != null) {
      _closeMessages(location, closeReason);
    } else {
      _removeAllMessages();
    }
    _disarm(location);
    _clearPendingFor(location);
    _location = null;
  }

  void _appendLeave(_Location location, int now) {
    _append(
      'screen_leave',
      {
        'screen': {'name': location.name},
        'dwellMs': location.dwell(now),
      },
      now,
      sessionId: location.sessionId,
      visitorId: location.visitorId,
      id: location.leaveId,
    );
  }

  void _refreshLocation() {
    final location = _location;
    _removeAllMessages();
    if (location == null) return;
    _disarm(location);
    _clearPendingFor(location);
    _locationCounter += 1;
    location.seq = _locationCounter;
    location.gate = AyumiGate();
    if (_foreground) {
      _makePending(location);
    } else {
      location.decisionWanted = true;
    }
  }

  _Entry _leaveEntry(_Location location, int now) {
    final event = <String, Object?>{
      'id': location.leaveId,
      'timestamp': AyumiRules.formatTimestamp(now),
      'sessionId': location.sessionId,
      'type': 'screen_leave',
      'screen': {'name': location.name},
      'dwellMs': location.dwell(now),
    };
    return _Entry(location.visitorId, now, event);
  }

  void _clearLeave() {
    if (_leave == null) return;
    _leave = null;
    unawaited(_env.store.remove(_Keys.leave));
  }

  void _newVisitor() {
    final id = AyumiRules.uuid(_env.random);
    _visitorId = id;
    unawaited(_env.store.write(_Keys.visitor, id));
  }

  // ---- queue -------------------------------------------------------------

  void _append(
    String type,
    Map<String, Object> fields,
    int now, {
    String? sessionId,
    String? visitorId,
    String? id,
  }) {
    final session = _session;
    final sid = sessionId ?? session?.id;
    final vid = visitorId ?? _visitorId;
    if (sid == null || vid == null) return;
    final event = <String, Object?>{
      'id': id ?? AyumiRules.uuid(_env.random),
      'timestamp': AyumiRules.formatTimestamp(now),
      'sessionId': sid,
      'type': type,
      ...fields,
    };
    if (session != null) session.last = now;
    _enqueue(_Entry(vid, now, event));
  }

  void _enqueue(_Entry entry) {
    _queue.add(entry);
    _queueUnits += entry.stored.length;
    _enforceBounds();
    debug('queued ${entry.type}');
    _schedulePersist();
    if (AyumiRules.isProtectedEvent(entry.type) ||
        _queue.length >= AyumiRules.batchEvents) {
      _requestFlush();
    } else {
      _flushTimer ??= _env.timer(const Duration(seconds: 5), () {
        _flushTimer = null;
        guard(_requestFlush);
      });
    }
  }

  void _enforceBounds() {
    while (_queue.isNotEmpty &&
        (_queue.length > AyumiRules.queueEvents ||
            _queueUnits + _queue.length + 1 > AyumiRules.queueUnits)) {
      _evictOne();
    }
  }

  void _evictOne() {
    final index = AyumiRules.overflowIndex(_queue.map((e) => e.type).toList());
    final removed = _queue.removeAt(index);
    _queueUnits -= removed.stored.length;
  }

  void _removeIds(Set<String> ids) {
    _queue.removeWhere((entry) {
      if (!ids.contains(entry.id)) return false;
      _queueUnits -= entry.stored.length;
      return true;
    });
    _schedulePersist();
  }

  void _schedulePersist() {
    _persistTimer ??= _env.timer(const Duration(seconds: 1), () {
      _persistTimer = null;
      guard(_persistQueueNow);
    });
  }

  void _persistQueueNow() {
    _persistTimer?.cancel();
    _persistTimer = null;
    if (!_allowed) return;
    _writeSession();
    unawaited(_writeQueue());
  }

  String _serializedQueue() => '[${_queue.map((e) => e.stored).join(',')}]';

  Future<void> _writeQueue() async {
    if (await _tryWrite(_serializedQueue())) return;
    if (!_allowed || _queue.isEmpty) return;
    final newest = _queue.last;
    _evictOne();
    if (await _tryWrite(_serializedQueue())) return;
    if (!_allowed) return;
    final index = _queue.indexOf(newest);
    if (index != -1) {
      _queue.removeAt(index);
      _queueUnits -= newest.stored.length;
    }
    debug('event dropped: the queue could not be stored');
  }

  Future<bool> _tryWrite(String value) async {
    try {
      return await _env.store.write(_Keys.queue, value);
    } catch (_) {
      return false;
    }
  }

  // ---- delivery ------------------------------------------------------------

  void holdDelivery() {
    _deliveryHeld = true;
  }

  void releaseDelivery() {
    _deliveryHeld = false;
    _pushCheck();
    if (!_flushHeld) return;
    _flushHeld = false;
    _requestFlush();
  }

  void _requestFlush() {
    if (!_allowed) return;
    if (_deliveryHeld) {
      _flushHeld = true;
      return;
    }
    switch (_state) {
      case _TransportState.idle:
        _send();
      case _TransportState.sending:
        _flushRequested = true;
      case _TransportState.backoff:
        break;
    }
  }

  void _send() {
    if (_state != _TransportState.idle || !_allowed) return;
    final now = _now;
    final batch = AyumiRules.buildBatch(
      _queue
          .map(
            (e) => (
              visitorId: e.visitorId,
              createdAtMs: e.createdAtMs,
              bytes: e.bytes,
            ),
          )
          .toList(),
      now,
    );
    if (batch.expired.isNotEmpty) {
      for (final index in batch.expired.reversed) {
        final removed = _queue.removeAt(index);
        _queueUnits -= removed.stored.length;
      }
      _schedulePersist();
    }
    final decision = _pending;
    final location = _location;
    if (_queue.isEmpty && decision == null) return;
    final events = _queue.take(batch.take).toList();
    final visitorId = events.isEmpty ? _visitorId : events.first.visitorId;
    final session = _session;
    if (visitorId == null) return;
    final decide = decision != null &&
        location != null &&
        location.seq == decision.locationSeq &&
        session != null &&
        (events.isEmpty ||
            (batch.take == _queue.length && visitorId == _visitorId));
    final envelope = <String, Object?>{
      'clientKey': _clientKey,
      'visitorId': visitorId,
      'platform': _platform,
      'clientVersion': _clientVersion,
      'clientTime': AyumiRules.formatTimestamp(now),
      'device': _deviceJson(),
      'events': events.map((e) => e.event).toList(),
    };
    if (decide) {
      envelope['sessionId'] = session.id;
      envelope['location'] = {
        'kind': 'screen',
        'screen': {'name': location.name},
      };
      if (_previewCode != null) envelope['previewCode'] = _previewCode;
    }
    if (events.isEmpty && !decide) return;
    final flight = _Flight(
      events.map((e) => e.id).toSet(),
      decide ? decision : null,
      _generation,
      visitorId,
    );
    _flight = flight;
    _state = _TransportState.sending;
    final path = decide ? '/v1/decide' : '/v1/events';
    debug('request $path with ${events.length} event(s)');
    unawaited(_deliver(flight, AyumiRules.endpointPath(_endpoint, path),
        jsonEncode(envelope)));
  }

  Map<String, Object> _deviceJson() {
    final timezone = AyumiRules.validTimezone(_config.timezone);
    final appVersion = AyumiRules.validAppVersion(_config.appVersion);
    return {
      if (_device.locale != null) 'locale': _device.locale!,
      if (timezone != null) 'timezone': timezone,
      if (_device.deviceType != null) 'deviceType': _device.deviceType!,
      if (appVersion != null) 'appVersion': appVersion,
    };
  }

  Future<void> _deliver(_Flight flight, Uri url, String body) async {
    AyumiResponse? response;
    try {
      response = await _env.transport.post(url, body);
    } catch (_) {
      response = null;
    }
    guard(() => _onResponse(flight, response));
  }

  void _onResponse(_Flight flight, AyumiResponse? response) {
    if (!identical(flight, _flight)) return;
    _flight = null;
    _state = _TransportState.idle;
    final outcome =
        response == null ? 'retry' : AyumiRules.classifyStatus(response.status);
    debug('response ${response?.status ?? 'network error'} ($outcome)');
    if (outcome == 'retry') {
      _failures += 1;
      final delay = AyumiRules.backoffDelayMs(
        _failures,
        response?.retryAfter,
        _env.random.nextDouble(),
      );
      if (!_allowed) return;
      _state = _TransportState.backoff;
      _backoffTimer = _env.timer(Duration(milliseconds: delay), () {
        _backoffTimer = null;
        _state = _TransportState.idle;
        guard(_send);
      });
      return;
    }
    _removeIds(flight.ids);
    _failures = 0;
    if (outcome == 'remove' && flight.ids.isNotEmpty) {
      _pushAckedVisitor = flight.visitorId;
    }
    final decision = flight.decision;
    if (decision != null && identical(decision, _pending)) {
      _clearPending();
      if (outcome == 'remove' && flight.generation == _generation) {
        final location = _location;
        if (location != null && location.seq == decision.locationSeq) {
          _applyDecision(location, response?.body);
        }
      }
    }
    if (_flushRequested ||
        _queue.length >= AyumiRules.batchEvents ||
        _pending != null) {
      _flushRequested = false;
      _send();
    }
    _pushCheck();
  }

  // ---- push registration (§14.4, CL-17) ----------------------------------

  void setPushToken(String? token) {
    if (token != null && !AyumiRules.pushTokenValid(token)) {
      debug('push token ignored: invalid');
      return;
    }
    _pushToken = token;
    _pushKnown = true;
    _pushCheck();
  }

  void pushOpened(String token) {
    if (!_allowed) return;
    _recordStartingSession('push_open', {'token': token});
  }

  static int? _whole(Object? value) =>
      value is int && value >= 0 && value <= AyumiRules.maxSafeInteger
          ? value
          : null;

  ({String digest, String visitorId, int atMs})? _storedPush() {
    final value = _decodeObject(_env.store.read(_Keys.push));
    if (value is! Map) return null;
    final digest = value['d'];
    final visitor = value['v'];
    final at = _whole(value['t']);
    if (digest is! String || digest.length != 16 || at == null) return null;
    if (visitor is! String || !AyumiRules.validClientId(visitor)) return null;
    return (digest: digest, visitorId: visitor, atMs: at);
  }

  String? _pendingRemoval() {
    final text = _env.store.read(_Keys.pushRemoval);
    if (text == null) return null;
    final value = _decodeObject(text);
    final visitor = value is Map ? value['v'] : null;
    final at = value is Map ? _whole(value['t']) : null;
    if (visitor is! String ||
        !AyumiRules.validClientId(visitor) ||
        at == null) {
      unawaited(_env.store.remove(_Keys.pushRemoval));
      return null;
    }
    if (_now - at > AyumiRules.weekMs) {
      unawaited(_env.store.remove(_Keys.pushRemoval));
      debug('push removal dropped after 7 days');
      return null;
    }
    return visitor;
  }

  void _writePushRemoval(String visitor) {
    final text = jsonEncode({'v': visitor, 'p': _platform, 't': _now});
    unawaited(_env.store.write(_Keys.pushRemoval, text));
  }

  void _keepPushRemoval() {
    final stored = _storedPush();
    if (stored != null) _writePushRemoval(stored.visitorId);
    unawaited(_env.store.remove(_Keys.push));
  }

  void _pushCheck() {
    if (_pushFlight != null || _pushTimer != null) return;
    final removal = _pendingRemoval();
    if (removal != null) {
      _sendPush(_PushRequest(removal, null, null, true));
      return;
    }
    final visitor = _visitorId;
    if (!_allowed || !_pushKnown || _pushHalted) return;
    if (_state != _TransportState.idle || _flight != null) return;
    if (visitor == null || _pushAckedVisitor != visitor) return;
    final stored = _storedPush();
    final token = _pushToken;
    final digest = token == null ? null : AyumiRules.pushTokenDigest(token);
    switch (AyumiRules.pushRefreshDue(stored, digest, visitor, _now)) {
      case 'register':
        if (token != null) {
          _sendPush(_PushRequest(visitor, token, digest, false));
        }
      case 'remove':
        if (stored != null) {
          _sendPush(_PushRequest(stored.visitorId, null, null, false));
        }
    }
  }

  void _sendPush(_PushRequest request) {
    final body = jsonEncode({
      'clientKey': _clientKey,
      'visitorId': request.visitorId,
      'platform': _platform,
      'token': request.token,
    });
    _pushFlight = request;
    debug(request.token == null
        ? 'push removal request'
        : 'push registration request');
    final url = AyumiRules.endpointPath(_endpoint, '/v1/push/devices');
    unawaited(_deliverPush(request, url, body));
  }

  Future<void> _deliverPush(_PushRequest request, Uri url, String body) async {
    AyumiResponse? response;
    try {
      response = await _env.transport.post(url, body);
    } catch (_) {
      response = null;
    }
    guard(() => _onPushResponse(request, response));
  }

  void _onPushResponse(_PushRequest request, AyumiResponse? response) {
    if (!identical(request, _pushFlight)) return;
    _pushFlight = null;
    final outcome =
        response == null ? 'retry' : AyumiRules.classifyStatus(response.status);
    debug('push response ${response?.status ?? 'network error'} ($outcome)');
    if (outcome == 'retry') {
      _pushFailures += 1;
      final delay = AyumiRules.backoffDelayMs(
        _pushFailures,
        response?.retryAfter,
        _env.random.nextDouble(),
      );
      _pushTimer = _env.timer(Duration(milliseconds: delay), () {
        _pushTimer = null;
        guard(_pushCheck);
      });
      return;
    }
    _pushFailures = 0;
    final digest = request.digest;
    if (request.pendingRemoval) {
      unawaited(_env.store.remove(_Keys.pushRemoval));
    } else if (outcome != 'remove') {
      _haltPush(response?.status ?? 0);
    } else if (digest == null) {
      unawaited(_env.store.remove(_Keys.push));
    } else if (_allowed) {
      final text = jsonEncode({'d': digest, 'v': request.visitorId, 't': _now});
      unawaited(_env.store.write(_Keys.push, text));
    } else {
      _writePushRemoval(request.visitorId);
    }
    _pushCheck();
  }

  void _haltPush(int status) {
    _pushHalted = true;
    switch (status) {
      case 404:
        debug('push is not configured; registration stops for this run');
      case 409:
        debug('push registration waits for the next start');
      default:
        debug('push registration dropped');
    }
  }

  void _makePending(_Location location) {
    _clearPending();
    final decision = _Decision(location.seq, _generation);
    decision.deadline = _env.timer(const Duration(seconds: 30), () {
      if (!identical(_pending, decision)) return;
      _pending = null;
      debug('decision expired without an answer');
    });
    _pending = decision;
    location.decisionWanted = false;
    _requestFlush();
  }

  void _clearPending() {
    _pending?.deadline?.cancel();
    _pending = null;
  }

  void _clearPendingFor(_Location location) {
    if (_pending?.locationSeq == location.seq) _clearPending();
  }

  // ---- decisions and triggers ------------------------------------------------

  void _applyDecision(_Location location, String? body) {
    final messages = _parseMessages(body);
    debug('decision with ${messages.length} message(s)');
    _disarm(location);
    location.armed.addAll(messages.map(_Armed.new));
    _evaluateArmed(location, arrival: true);
  }

  List<_Message> _parseMessages(String? body) {
    final decoded = _decodeObject(body);
    if (decoded is! Map) return const [];
    final list = decoded['messages'];
    if (list is! List) return const [];
    final result = <_Message>[];
    for (final item in list.take(_maxResponseMessages)) {
      final message = _parseMessage(item);
      if (message != null) result.add(message);
    }
    return result;
  }

  static const Set<String> _positions = {
    'center',
    'top',
    'bottom',
    'top-left',
    'top-right',
    'bottom-left',
    'bottom-right',
  };

  _Message? _parseMessage(Object? item) {
    if (item is! Map) return null;
    final campaignId = item['campaignId'];
    final variantId = item['variantId'];
    final token = item['token'];
    final coexistence = item['coexistence'];
    final systemKind = item['system'];
    final system = systemKind == 'pairing' || systemKind == 'preview';
    if (systemKind != null && !system) return null;
    if (!AyumiRules.validOpaqueId(campaignId)) return null;
    if (coexistence != 'exclusive' && coexistence != 'parallel') return null;
    final trigger = _parseTrigger(item['trigger']);
    if (trigger == null) return null;
    if (!system) {
      if (!AyumiRules.validToken(token)) return null;
      if (variantId != null && !AyumiRules.validOpaqueId(variantId)) {
        return null;
      }
    }
    if (variantId == null && !system) {
      return _Message(
        campaignId: campaignId as String,
        variantId: null,
        token: token as String,
        exclusive: coexistence == 'exclusive',
        trigger: trigger,
        position: null,
        modal: false,
        dismissOnBackdrop: false,
        document: null,
        links: const [],
        system: false,
      );
    }
    final layout = item['layout'];
    final content = item['content'];
    if (layout is! Map || content is! Map) return null;
    final position = layout['position'];
    final backdrop = layout['backdrop'];
    final dismissOnBackdrop = layout['dismissOnBackdrop'];
    if (position is! String || !_positions.contains(position)) return null;
    if (backdrop is! bool || dismissOnBackdrop is! bool) return null;
    final document = content['document'];
    final links = content['links'];
    if (document is! String || document.isEmpty) return null;
    if (document.length > _maxDocumentBytes ||
        utf8.encode(document).length > _maxDocumentBytes) {
      return null;
    }
    if (links is! List || links.length > 1000) return null;
    final linkList = <String>[];
    for (final link in links) {
      if (link is! String || link.length > 4096) return null;
      linkList.add(link);
    }
    return _Message(
      campaignId: campaignId as String,
      variantId: system ? null : variantId as String,
      token: system ? '' : token as String,
      exclusive: !system && coexistence == 'exclusive',
      trigger: system ? const _Trigger('immediate') : trigger,
      position: position,
      modal: backdrop,
      dismissOnBackdrop: dismissOnBackdrop,
      document: document,
      links: List.unmodifiable(linkList),
      system: system,
    );
  }

  static _Trigger? _parseTrigger(Object? input) {
    if (input is! Map) return null;
    final type = input['type'];
    if (type == 'immediate') return const _Trigger('immediate');
    if (type == 'dwell') {
      final seconds = input['seconds'];
      if (seconds is! int || seconds < 1 || seconds > 3600) return null;
      return _Trigger('dwell', dwellMs: seconds * 1000);
    }
    if (type == 'event') {
      final name = input['name'];
      if (!AyumiRules.validateEventName(name)) return null;
      final conditions = AyumiRules.parseConditions(input['conditions']);
      if (conditions == null) return null;
      return _Trigger('event', name: name as String, conditions: conditions);
    }
    return null;
  }

  void _evaluateArmed(_Location location, {required bool arrival}) {
    if (!_foreground) return;
    final now = _now;
    for (final armed in List<_Armed>.of(location.armed)) {
      if (!identical(_location, location)) return;
      if (!location.armed.contains(armed)) continue;
      final trigger = armed.message.trigger;
      switch (trigger.type) {
        case 'immediate':
          _fire(location, armed);
        case 'dwell':
          final remaining = trigger.dwellMs - location.dwell(now);
          if (remaining <= 0) {
            _fire(location, armed);
          } else {
            armed.dwellTimer?.cancel();
            armed.dwellTimer =
                _env.timer(Duration(milliseconds: remaining), () {
              armed.dwellTimer = null;
              guard(() => _evaluateArmed(location, arrival: false));
            });
          }
        case 'event':
          if (!arrival) break;
          final matched = location.recent.any(
            (r) =>
                r.name == trigger.name &&
                AyumiRules.evaluateConditions(
                  trigger.conditions ?? const [],
                  r.properties,
                ),
          );
          if (matched) _fire(location, armed);
      }
    }
  }

  void _fireEventTriggers(
    _Location location,
    String name,
    Map<String, Object> properties,
  ) {
    for (final armed in List<_Armed>.of(location.armed)) {
      if (!identical(_location, location)) return;
      final trigger = armed.message.trigger;
      if (trigger.type != 'event' || trigger.name != name) continue;
      if (!location.armed.contains(armed)) continue;
      if (AyumiRules.evaluateConditions(
        trigger.conditions ?? const [],
        properties,
      )) {
        _fire(location, armed);
      }
    }
  }

  void _cancelDwellTimers(_Location location) {
    for (final armed in location.armed) {
      armed.dwellTimer?.cancel();
      armed.dwellTimer = null;
    }
  }

  void _disarm(_Location location) {
    _cancelDwellTimers(location);
    location.armed.clear();
  }

  void _fire(_Location location, _Armed armed) {
    location.armed.remove(armed);
    armed.dwellTimer?.cancel();
    final message = armed.message;
    final outcome = location.gate.fire(
      campaignId: message.campaignId,
      variantId: message.variantId,
      exclusive: message.exclusive,
      position: message.position,
      system: message.system,
    );
    debug('trigger fired: ${outcome.name}');
    switch (outcome) {
      case AyumiGateOutcome.system:
      case AyumiGateOutcome.impression:
        _present(location, message);
      case AyumiGateOutcome.exposure:
        _campaignEvent(location, 'campaign_exposure', message, const {});
      case AyumiGateOutcome.occupied:
        _campaignEvent(location, 'campaign_exposure', message, const {
          'renderError': 'occupied',
        });
      case AyumiGateOutcome.failed:
      case AyumiGateOutcome.discard:
      case AyumiGateOutcome.ignore:
        break;
    }
  }

  void _campaignEvent(
    _Location location,
    String type,
    _Message message,
    Map<String, Object> fields,
  ) {
    if (message.system) return;
    _append(type, {'token': message.token, ...fields}, _now,
        sessionId: location.sessionId, visitorId: location.visitorId);
  }

  // ---- presentation ----------------------------------------------------------

  void _present(_Location location, _Message message) {
    final presented = _Presented(this, location, message);
    final document = message.document;
    AyumiSurface? surface;
    try {
      surface = document == null
          ? null
          : _env.surfaces(
              AyumiSurfaceRequest(
                document: document,
                modal: message.modal,
                dismissOnBackdrop: message.dismissOnBackdrop,
              ),
              presented,
            );
    } catch (_) {
      surface = null;
    }
    if (surface == null) {
      presented.closed = true;
      if (!message.system) {
        location.gate.close(message.campaignId);
        _campaignEvent(location, 'campaign_exposure', message, const {
          'renderError': 'unsupported',
        });
      }
      return;
    }
    presented.surface = surface;
    _presented.add(presented);
    presented.readyTimer = _env.timer(const Duration(seconds: 5), () {
      presented.readyTimer = null;
      guard(() => renderFailed(presented, 'timeout'));
    });
  }

  void bridgeMessage(_Presented presented, String json) {
    final parsed =
        AyumiRules.validateBridgeMessage(json, presented.message.links.length);
    if (parsed == null) {
      debug('bridge message ignored');
      return;
    }
    switch (parsed) {
      case AyumiBridgeReady():
        _ready(presented, parsed);
      case AyumiBridgeClick():
        _click(presented, parsed);
      case AyumiBridgeDismiss():
        userClose(presented);
    }
  }

  void _ready(_Presented presented, AyumiBridgeReady ready) {
    presented.surface?.show(ready);
    if (presented.ready) return;
    presented.ready = true;
    presented.readyTimer?.cancel();
    presented.readyTimer = null;
    _campaignEvent(
      presented.location,
      'campaign_impression',
      presented.message,
      const {},
    );
  }

  void _click(_Presented presented, AyumiBridgeClick click) {
    final message = presented.message;
    if (message.system || !presented.ready) return;
    final label = click.label;
    _campaignEvent(presented.location, 'campaign_click', message, {
      if (label != null) 'label': label,
    });
    final index = click.link;
    if (index == null) return;
    _dismantle(presented);
    final url = message.links[index];
    if (!AyumiRules.mayFollowLink(
      url,
      _config.linkSchemes,
      _config.allowHttpLinks,
    )) {
      debug('link not followed');
      return;
    }
    final uri = Uri.tryParse(url);
    final handler = _owner.onLink;
    var handled = false;
    if (uri != null && handler != null) {
      try {
        handled = handler(uri);
      } catch (_) {
        handled = false;
      }
    }
    if (!handled) debug('link not handled by the application');
  }

  void userClose(_Presented presented) {
    if (presented.closed) return;
    if (presented.message.system) {
      _leavePairing();
      return;
    }
    if (!presented.ready) return;
    _dismantle(presented);
    _campaignEvent(presented.location, 'campaign_dismiss', presented.message,
        const {'reason': 'user'});
  }

  void renderFailed(_Presented presented, String renderError) {
    if (presented.closed) return;
    final wasReady = presented.ready;
    _dismantle(presented);
    if (wasReady || presented.message.system) {
      debug('surface removed after a failure');
      return;
    }
    _campaignEvent(presented.location, 'campaign_exposure', presented.message, {
      'renderError': renderError,
    });
  }

  void _leavePairing() {
    _previewCode = null;
    _refreshLocation();
  }

  void _dismantle(_Presented presented) {
    if (presented.closed) return;
    presented.closed = true;
    presented.readyTimer?.cancel();
    presented.readyTimer = null;
    _presented.remove(presented);
    if (!presented.message.system) {
      presented.location.gate.close(presented.message.campaignId);
    }
    try {
      presented.surface?.dispose();
    } catch (_) {
      debug('surface could not be removed cleanly');
    }
  }

  void _closeMessages(_Location location, String reason) {
    for (final presented in List<_Presented>.of(_presented)) {
      final message = presented.message;
      final wasReady = presented.ready;
      _dismantle(presented);
      if (message.system || !identical(presented.location, location)) continue;
      if (wasReady) {
        _campaignEvent(location, 'campaign_dismiss', message, {
          'reason': reason,
        });
      } else {
        _campaignEvent(location, 'campaign_exposure', message, const {
          'renderError': 'timeout',
        });
      }
    }
  }

  void _removeAllMessages() {
    for (final presented in List<_Presented>.of(_presented)) {
      _dismantle(presented);
    }
    final location = _location;
    if (location != null) _disarm(location);
  }
}

// ===========================================================================
// Platform services
// ===========================================================================

AyumiEnvironment _platformEnvironment(Ayumi owner) {
  return AyumiEnvironment(
    store: _PreferencesStore(),
    transport: _HttpTransport(),
    timer: Timer.new,
    now: () => DateTime.now().millisecondsSinceEpoch,
    random: Random.secure(),
    surfaces: (request, listener) =>
        _OverlaySurface.create(owner._rootOverlay(), request, listener),
    device: _platformDevice,
    log: debugPrint,
    foreground: _platformForeground,
    lifecycle: (observer) => WidgetsBinding.instance.addObserver(observer),
    readable: () => ayumiStateReadable(
      WidgetsFlutterBinding.ensureInitialized(),
      defaultTargetPlatform,
    ),
    platform: kIsWeb ? null : defaultTargetPlatform,
  );
}

// On iOS protected data cannot be observed from Dart: only a resumed (foreground)
// app is known to run on an unlocked device, so stored state is read no earlier.
@visibleForTesting
Future<void> ayumiStateReadable(
  WidgetsBinding binding,
  TargetPlatform platform,
) {
  if (platform != TargetPlatform.iOS) return Future<void>.value();
  if (binding.lifecycleState == AppLifecycleState.resumed) {
    return Future<void>.value();
  }
  final waiter = _ResumeWaiter(binding);
  binding.addObserver(waiter);
  return waiter.resumed.future;
}

class _ResumeWaiter extends WidgetsBindingObserver {
  _ResumeWaiter(this.binding);

  final WidgetsBinding binding;
  final Completer<void> resumed = Completer<void>();

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed || resumed.isCompleted) return;
    binding.removeObserver(this);
    resumed.complete();
  }
}

bool _platformForeground() {
  try {
    final state = WidgetsBinding.instance.lifecycleState;
    return state == null ||
        state == AppLifecycleState.resumed ||
        state == AppLifecycleState.inactive;
  } catch (_) {
    return true;
  }
}

AyumiDeviceInfo _platformDevice() {
  String? locale;
  try {
    locale = AyumiRules.localeFromPlatform(Platform.localeName);
  } catch (_) {
    locale = null;
  }
  String? deviceType;
  try {
    final views = WidgetsBinding.instance.platformDispatcher.views;
    if (views.isNotEmpty) {
      final view = views.first;
      final size = view.physicalSize / view.devicePixelRatio;
      if (size.width > 0 && size.height > 0) {
        deviceType = AyumiRules.deviceTypeFor(size.width, size.height);
      }
    }
  } catch (_) {
    deviceType = null;
  }
  return AyumiDeviceInfo(locale: locale, deviceType: deviceType);
}

class _PreferencesStore implements AyumiStore {
  SharedPreferences? _preferences;

  @override
  Future<void> load() async {
    WidgetsFlutterBinding.ensureInitialized();
    _preferences = await SharedPreferences.getInstance();
  }

  @override
  String? read(String key) {
    try {
      return _preferences?.getString(key);
    } catch (_) {
      return null;
    }
  }

  @override
  Future<bool> write(String key, String value) async {
    final preferences = _preferences;
    if (preferences == null) return false;
    try {
      return await preferences.setString(key, value);
    } catch (_) {
      return false;
    }
  }

  @override
  Future<bool> remove(String key) async {
    final preferences = _preferences;
    if (preferences == null) return false;
    try {
      return await preferences.remove(key);
    } catch (_) {
      return false;
    }
  }
}

class _HttpTransport implements AyumiTransport {
  static const Duration _timeout = Duration(seconds: 10);
  static const int _maxResponseBytes = 1048576;

  // Created on the first request: the web has no dart:io client, and start must reach its target check there.
  late final HttpClient _client = HttpClient()
    ..connectionTimeout = _timeout
    ..idleTimeout = const Duration(seconds: 15)
    ..userAgent = null
    ..autoUncompress = true;

  @override
  Future<AyumiResponse> post(Uri url, String body) async {
    HttpClientRequest? pending;
    try {
      return await _exchange(url, body, (request) => pending = request)
          .timeout(_timeout);
    } on TimeoutException {
      pending?.abort();
      rethrow;
    }
  }

  Future<AyumiResponse> _exchange(
    Uri url,
    String body,
    void Function(HttpClientRequest) onRequest,
  ) async {
    final request = await _client.postUrl(url);
    onRequest(request);
    request.followRedirects = false;
    request.maxRedirects = 0;
    request.headers.set(
      HttpHeaders.contentTypeHeader,
      'application/json; charset=utf-8',
    );
    request.headers.set(HttpHeaders.acceptHeader, 'application/json');
    final bytes = utf8.encode(body);
    request.contentLength = bytes.length;
    request.add(bytes);
    final response = await request.close();
    String? retryAfter;
    try {
      retryAfter = response.headers.value('retry-after');
    } catch (_) {
      retryAfter = null;
    }
    final text = await _readLimited(response);
    return AyumiResponse(response.statusCode,
        retryAfter: retryAfter, body: text);
  }

  static Future<String?> _readLimited(HttpClientResponse response) async {
    final buffer = <int>[];
    await for (final chunk in response) {
      if (buffer.length + chunk.length > _maxResponseBytes) return null;
      buffer.addAll(chunk);
    }
    try {
      return utf8.decode(buffer);
    } on FormatException {
      return null;
    }
  }
}

@visibleForTesting
AyumiSurface? createOverlaySurface(
  OverlayState? overlay,
  AyumiSurfaceRequest request,
  AyumiSurfaceListener listener,
) =>
    _OverlaySurface.create(overlay, request, listener);

class _OverlaySurface implements AyumiSurface {
  _OverlaySurface._(
      this._controller, this._frame, this._request, this._listener);

  static const Color _dim = Color(0x66000000);

  final WebViewController _controller;
  final Rect _frame;
  final AyumiSurfaceRequest _request;
  final AyumiSurfaceListener _listener;
  final ValueNotifier<Rect?> _rect = ValueNotifier<Rect?>(null);
  OverlayEntry? _entry;
  bool _disposed = false;

  static AyumiSurface? create(
    OverlayState? overlay,
    AyumiSurfaceRequest request,
    AyumiSurfaceListener listener,
  ) {
    if (overlay == null || !overlay.mounted) return null;
    final media = MediaQuery.maybeOf(overlay.context);
    if (media == null) return null;
    final frame = media.padding.deflateRect(Offset.zero & media.size);
    if (frame.width <= 0 || frame.height <= 0) return null;
    final WebViewController controller;
    try {
      controller = WebViewController();
    } catch (_) {
      return null;
    }
    final surface = _OverlaySurface._(controller, frame, request, listener);
    final entry = OverlayEntry(builder: surface._build);
    surface._entry = entry;
    overlay.insert(entry);
    unawaited(surface._load());
    return surface;
  }

  Future<void> _load() async {
    final guard = AyumiNavigationGuard(
      initialLoadReported:
          AyumiNavigationGuard.reportsInitialLoad(defaultTargetPlatform),
    );
    try {
      await _controller.setJavaScriptMode(JavaScriptMode.unrestricted);
      await _controller.setBackgroundColor(const Color(0x00000000));
      await _controller.setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: guard.decide,
          onPageStarted: (_) => guard.close(),
          onPageFinished: (_) => guard.close(),
          onWebResourceError: (error) {
            if (error.isForMainFrame ?? true) _fail('load_failed');
          },
        ),
      );
      await _controller.addJavaScriptChannel(
        'AyumiBridge',
        onMessageReceived: (message) {
          if (!_disposed) _listener.onBridgeMessage(message.message);
        },
      );
      if (_disposed) return;
      await _controller.loadHtmlString(_request.document);
    } catch (_) {
      _fail('unsupported');
    }
  }

  void _fail(String renderError) {
    if (!_disposed) _listener.onFailed(renderError);
  }

  @override
  void show(AyumiBridgeReady ready) {
    if (_disposed) return;
    _rect.value = AyumiRules.clampToFrame(ready, _frame.size);
  }

  @override
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _entry?.remove();
    _entry = null;
    _rect.dispose();
  }

  Widget _build(BuildContext context) {
    return ValueListenableBuilder<Rect?>(
      valueListenable: _rect,
      builder: (context, rect, _) {
        final visible = rect != null;
        final modal = _request.modal && visible;
        final Widget region = _RectHitRegion(
          region: rect ?? Rect.zero,
          child: IgnorePointer(
            ignoring: !visible,
            child: Opacity(
              opacity: visible ? 1 : 0,
              child: WebViewWidget(controller: _controller),
            ),
          ),
        );
        return SizedBox.expand(
          child: Stack(
            children: [
              if (modal)
                Positioned.fill(
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: _listener.onBackdropTap,
                    child: const ColoredBox(color: _dim),
                  ),
                ),
              Positioned.fromRect(
                rect: _frame,
                child: modal ? BlockSemantics(child: region) : region,
              ),
            ],
          ),
        );
      },
    );
  }
}

class _RectHitRegion extends SingleChildRenderObjectWidget {
  const _RectHitRegion({required this.region, required super.child});

  final Rect region;

  @override
  RenderObject createRenderObject(BuildContext context) =>
      _RenderRectHitRegion(region);

  @override
  void updateRenderObject(
    BuildContext context,
    _RenderRectHitRegion renderObject,
  ) {
    renderObject.region = region;
  }
}

class _RenderRectHitRegion extends RenderProxyBox {
  _RenderRectHitRegion(this.region);

  Rect region;

  @override
  bool hitTest(BoxHitTestResult result, {required Offset position}) {
    if (!region.contains(position)) return false;
    return super.hitTest(result, position: position);
  }
}
