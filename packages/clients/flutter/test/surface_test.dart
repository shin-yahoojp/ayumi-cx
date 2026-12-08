import 'dart:async';

import 'package:ayumi/ayumi.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

class FakeWebViewPlatform extends WebViewPlatform {
  final List<FakeController> controllers = [];
  final List<FakeNavigationDelegate> delegates = [];
  int webTaps = 0;

  @override
  PlatformWebViewController createPlatformWebViewController(
    PlatformWebViewControllerCreationParams params,
  ) {
    final controller = FakeController(params);
    controllers.add(controller);
    return controller;
  }

  @override
  PlatformNavigationDelegate createPlatformNavigationDelegate(
    PlatformNavigationDelegateCreationParams params,
  ) {
    final delegate = FakeNavigationDelegate(params);
    delegates.add(delegate);
    return delegate;
  }

  @override
  PlatformWebViewWidget createPlatformWebViewWidget(
    PlatformWebViewWidgetCreationParams params,
  ) =>
      FakeWebViewWidget(params, this);
}

class FakeController extends PlatformWebViewController {
  FakeController(super.params) : super.implementation();

  JavaScriptMode? javaScriptMode;
  Color? background;
  FakeNavigationDelegate? delegate;
  final List<JavaScriptChannelParams> channels = [];
  String? html;
  String? baseUrl;
  int loads = 0;

  @override
  Future<void> setJavaScriptMode(JavaScriptMode javaScriptMode) async {
    this.javaScriptMode = javaScriptMode;
  }

  @override
  Future<void> setBackgroundColor(Color color) async {
    background = color;
  }

  @override
  Future<void> setPlatformNavigationDelegate(
    PlatformNavigationDelegate handler,
  ) async {
    delegate = handler as FakeNavigationDelegate;
  }

  @override
  Future<void> addJavaScriptChannel(
    JavaScriptChannelParams javaScriptChannelParams,
  ) async {
    channels.add(javaScriptChannelParams);
  }

  @override
  Future<void> loadHtmlString(String html, {String? baseUrl}) async {
    loads += 1;
    this.html = html;
    this.baseUrl = baseUrl;
  }
}

class FakeNavigationDelegate extends PlatformNavigationDelegate {
  FakeNavigationDelegate(super.params) : super.implementation();

  NavigationRequestCallback? onNavigationRequest;
  PageEventCallback? onPageStarted;
  PageEventCallback? onPageFinished;
  WebResourceErrorCallback? onWebResourceError;

  @override
  Future<void> setOnNavigationRequest(
    NavigationRequestCallback onNavigationRequest,
  ) async {
    this.onNavigationRequest = onNavigationRequest;
  }

  @override
  Future<void> setOnPageStarted(PageEventCallback onPageStarted) async {
    this.onPageStarted = onPageStarted;
  }

  @override
  Future<void> setOnPageFinished(PageEventCallback onPageFinished) async {
    this.onPageFinished = onPageFinished;
  }

  @override
  Future<void> setOnWebResourceError(
    WebResourceErrorCallback onWebResourceError,
  ) async {
    this.onWebResourceError = onWebResourceError;
  }
}

class FakeWebViewWidget extends PlatformWebViewWidget {
  FakeWebViewWidget(super.params, this.platform) : super.implementation();

  final FakeWebViewPlatform platform;

  @override
  Widget build(BuildContext context) => GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () => platform.webTaps += 1,
        child: const SizedBox.expand(),
      );
}

class RecordingListener implements AyumiSurfaceListener {
  final List<String> messages = [];
  final List<String> failures = [];
  int backdropTaps = 0;

  @override
  void onBridgeMessage(String json) => messages.add(json);

  @override
  void onFailed(String renderError) => failures.add(renderError);

  @override
  void onBackdropTap() => backdropTaps += 1;
}

const Size screen = Size(400, 800);
const EdgeInsets safeArea = EdgeInsets.only(top: 40, bottom: 20);

Future<({OverlayState overlay, int Function() appTaps})> pumpApp(
  WidgetTester tester,
) async {
  tester.view.physicalSize = screen;
  tester.view.devicePixelRatio = 1;
  tester.view.padding = const FakeViewPadding(top: 40, bottom: 20);
  addTearDown(tester.view.reset);
  var taps = 0;
  final key = GlobalKey<NavigatorState>();
  await tester.pumpWidget(
    MediaQuery(
      data: const MediaQueryData(size: screen, padding: safeArea),
      child: Directionality(
        textDirection: TextDirection.ltr,
        child: Navigator(
          key: key,
          onGenerateRoute: (settings) => PageRouteBuilder<void>(
            settings: settings,
            pageBuilder: (_, __, ___) => GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => taps += 1,
              child: const SizedBox.expand(),
            ),
          ),
        ),
      ),
    ),
  );
  return (overlay: key.currentState!.overlay!, appTaps: () => taps);
}

void main() {
  late FakeWebViewPlatform platform;

  setUp(() {
    platform = FakeWebViewPlatform();
    WebViewPlatform.instance = platform;
  });

  testWidgets('the web view is configured as SEC-18 requires', (tester) async {
    final app = await pumpApp(tester);
    final listener = RecordingListener();
    final surface = createOverlaySurface(
      app.overlay,
      const AyumiSurfaceRequest(
        document: '<!doctype html><p>hi</p>',
        modal: false,
        dismissOnBackdrop: false,
      ),
      listener,
    );
    expect(surface, isNotNull);
    await tester.pump();
    final controller = platform.controllers.single;
    expect(controller.javaScriptMode, JavaScriptMode.unrestricted);
    expect(controller.background, const Color(0x00000000));
    expect(controller.channels.map((c) => c.name), ['AyumiBridge']);
    expect(controller.html, '<!doctype html><p>hi</p>');
    expect(controller.baseUrl, isNull);
    expect(controller.loads, 1);

    final delegate = controller.delegate!;
    FutureOr<NavigationDecision> decide(String url, bool mainFrame) =>
        delegate.onNavigationRequest!(
          NavigationRequest(url: url, isMainFrame: mainFrame),
        );
    expect(await decide('about:blank', true), NavigationDecision.navigate);
    expect(await decide('about:blank', true), NavigationDecision.prevent);
    expect(await decide('https://shop.example.com/', true),
        NavigationDecision.prevent);
    expect(await decide('https://shop.example.com/', false),
        NavigationDecision.prevent);

    controller.channels.single.onMessageReceived(
      const JavaScriptMessage(message: '{"type":"dismiss"}'),
    );
    expect(listener.messages, ['{"type":"dismiss"}']);

    delegate.onWebResourceError!(
      const WebResourceError(
        errorCode: -1,
        description: 'image',
        isForMainFrame: false,
      ),
    );
    expect(listener.failures, isEmpty);
    delegate.onWebResourceError!(
      const WebResourceError(errorCode: -1, description: 'main'),
    );
    expect(listener.failures, ['load_failed']);

    surface!.dispose();
    await tester.pump();
    controller.channels.single.onMessageReceived(
      const JavaScriptMessage(message: '{"type":"dismiss"}'),
    );
    expect(listener.messages, hasLength(1));
  }, variant: TargetPlatformVariant.only(TargetPlatform.iOS));

  testWidgets('on Android no navigation is ever allowed, about:blank included',
      (tester) async {
    final app = await pumpApp(tester);
    createOverlaySurface(
      app.overlay,
      const AyumiSurfaceRequest(
          document: 'x', modal: false, dismissOnBackdrop: false),
      RecordingListener(),
    );
    await tester.pump();
    final controller = platform.controllers.single;
    expect(controller.loads, 1);
    final delegate = controller.delegate!;
    for (final request in const [
      NavigationRequest(url: 'about:blank', isMainFrame: true),
      NavigationRequest(url: 'about:blank', isMainFrame: true),
      NavigationRequest(url: 'https://shop.example.com/', isMainFrame: true),
    ]) {
      expect(await delegate.onNavigationRequest!(request),
          NavigationDecision.prevent,
          reason: request.url);
    }
  }, variant: TargetPlatformVariant.only(TargetPlatform.android));

  testWidgets('the navigation window closes when the page starts loading',
      (tester) async {
    final app = await pumpApp(tester);
    createOverlaySurface(
      app.overlay,
      const AyumiSurfaceRequest(
          document: 'x', modal: false, dismissOnBackdrop: false),
      RecordingListener(),
    );
    await tester.pump();
    final delegate = platform.controllers.single.delegate!;
    delegate.onPageStarted!('about:blank');
    expect(
      await delegate.onNavigationRequest!(
        const NavigationRequest(url: 'about:blank', isMainFrame: true),
      ),
      NavigationDecision.prevent,
    );
  }, variant: TargetPlatformVariant.only(TargetPlatform.iOS));

  testWidgets('the navigation window closes when the page has loaded',
      (tester) async {
    final app = await pumpApp(tester);
    createOverlaySurface(
      app.overlay,
      const AyumiSurfaceRequest(
          document: 'x', modal: false, dismissOnBackdrop: false),
      RecordingListener(),
    );
    await tester.pump();
    final delegate = platform.controllers.single.delegate!;
    delegate.onPageFinished!('about:blank');
    expect(
      await delegate.onNavigationRequest!(
        const NavigationRequest(url: 'about:blank', isMainFrame: true),
      ),
      NavigationDecision.prevent,
    );
  }, variant: TargetPlatformVariant.only(TargetPlatform.iOS));

  testWidgets('a non-modal message passes touches outside its rectangle',
      (tester) async {
    final app = await pumpApp(tester);
    final surface = createOverlaySurface(
      app.overlay,
      const AyumiSurfaceRequest(
          document: 'x', modal: false, dismissOnBackdrop: false),
      RecordingListener(),
    )!;
    await tester.pump();
    await tester.tapAt(const Offset(60, 100));
    expect(app.appTaps(), 1);
    expect(platform.webTaps, 0);

    surface.show(const AyumiBridgeReady(10, 10, 100, 100));
    await tester.pump();
    await tester.tapAt(const Offset(60, 100));
    expect(platform.webTaps, 1);
    expect(app.appTaps(), 1);
    await tester.tapAt(const Offset(300, 600));
    expect(app.appTaps(), 2);
    expect(platform.webTaps, 1);
    surface.dispose();
    await tester.pump();
  });

  testWidgets('a modal message dims the app and reports backdrop taps',
      (tester) async {
    final app = await pumpApp(tester);
    final listener = RecordingListener();
    final surface = createOverlaySurface(
      app.overlay,
      const AyumiSurfaceRequest(
          document: 'x', modal: true, dismissOnBackdrop: true),
      listener,
    )!;
    await tester.pump();
    surface.show(const AyumiBridgeReady(0, 0, 50, 50));
    await tester.pump();
    await tester.tapAt(const Offset(300, 600));
    expect(listener.backdropTaps, 1);
    expect(app.appTaps(), 0);
    await tester.tapAt(const Offset(10, 50));
    expect(platform.webTaps, 1);
    surface.dispose();
    await tester.pump();
    await tester.tapAt(const Offset(300, 600));
    expect(app.appTaps(), 1);
  });

  testWidgets('the frame is the safe area and the rectangle is clamped',
      (tester) async {
    final app = await pumpApp(tester);
    final surface = createOverlaySurface(
      app.overlay,
      const AyumiSurfaceRequest(
          document: 'x', modal: false, dismissOnBackdrop: false),
      RecordingListener(),
    )!;
    await tester.pump();
    surface.show(const AyumiBridgeReady(0, 0, 100000, 100000));
    await tester.pump();
    final box = tester.getRect(find.byType(GestureDetector).last);
    expect(box, const Rect.fromLTRB(0, 40, 400, 780));
    await tester.tapAt(const Offset(200, 20));
    expect(app.appTaps(), 1);
    await tester.tapAt(const Offset(200, 779));
    expect(platform.webTaps, 1);
    surface.dispose();
    await tester.pump();
  });

  testWidgets('no overlay means no surface', (tester) async {
    expect(
      createOverlaySurface(
        null,
        const AyumiSurfaceRequest(
            document: 'x', modal: false, dismissOnBackdrop: false),
        RecordingListener(),
      ),
      isNull,
    );
  });
}
