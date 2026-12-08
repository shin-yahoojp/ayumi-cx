import Foundation
import UIKit
import WebKit
import XCTest

@testable import Ayumi

@MainActor
enum AyumiSetup {
    static func start() {
        guard let endpoint = URL(string: "https://ayumi.example.com") else { return }
        Ayumi.shared.start(AyumiConfig(endpoint: endpoint, clientKey: "ck_ios_example"))
    }
}

struct Purchase: AyumiEvent {
    static let name = "purchase_done"
    let items: Int
    var properties: [String: AyumiValue] { ["items": .int(items), "gift": true, "ratio": 0.5, "plan": "pro"] }
}

final class StubRoutes: @unchecked Sendable {
    struct Route {
        let status: Int
        let headers: [String: String]
        let body: Data
        let redirectTo: URL?
    }

    static let shared = StubRoutes()
    private let lock = NSLock()
    private var routes: [String: Route] = [:]
    private var seen: [URLRequest] = []

    func set(_ path: String, _ route: Route) {
        lock.lock()
        routes[path] = route
        lock.unlock()
    }

    func route(_ path: String) -> Route? {
        lock.lock()
        defer { lock.unlock() }
        return routes[path]
    }

    func record(_ request: URLRequest) {
        lock.lock()
        seen.append(request)
        lock.unlock()
    }

    var requests: [URLRequest] {
        lock.lock()
        defer { lock.unlock() }
        return seen
    }

    func clear() {
        lock.lock()
        routes.removeAll()
        seen.removeAll()
        lock.unlock()
    }
}

final class StubProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        StubRoutes.shared.record(request)
        guard let url = request.url, let route = StubRoutes.shared.route(url.path) else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        var headers = route.headers
        if let target = route.redirectTo { headers["Location"] = target.absoluteString }
        guard let response = HTTPURLResponse(url: url, statusCode: route.status, httpVersion: "HTTP/1.1", headerFields: headers)
        else { return }
        if let target = route.redirectTo {
            client?.urlProtocol(self, wasRedirectedTo: URLRequest(url: target), redirectResponse: response)
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: route.body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

final class TransportTests: XCTestCase {
    override func setUp() {
        StubRoutes.shared.clear()
    }

    func post(_ path: String, body: String = #"{"a":1}"#) -> AyumiResponse? {
        let transport = AyumiURLSessionTransport(protocolClasses: [StubProtocol.self])
        let done = expectation(description: "answer")
        let result = AyumiConfined(ResultBox())
        transport.post(URL(string: "https://ayumi.example.com\(path)")!, body: body) { response in
            result.value.response = response
            done.fulfill()
        }
        wait(for: [done], timeout: 10)
        return result.value.response
    }

    final class ResultBox: @unchecked Sendable {
        var response: AyumiResponse?
    }

    func testPostsJsonAndReadsStatusRetryAfterAndBody() throws {
        StubRoutes.shared.set(
            "/v1/decide",
            .init(status: 429, headers: ["Retry-After": "7"], body: Data(#"{"messages":[]}"#.utf8), redirectTo: nil))
        let response = try XCTUnwrap(post("/v1/decide", body: #"{"events":[]}"#))
        XCTAssertEqual(response.status, 429)
        XCTAssertEqual(response.retryAfter, "7")
        XCTAssertEqual(response.body, #"{"messages":[]}"#)
        let request = try XCTUnwrap(StubRoutes.shared.requests.first)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json; charset=utf-8")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Accept"), "application/json")
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
    }

    func testRedirectIsNeverFollowed() throws {
        StubRoutes.shared.set(
            "/v1/events",
            .init(status: 302, headers: [:], body: Data(), redirectTo: URL(string: "https://other.example.org/steal")))
        let response = post("/v1/events")
        XCTAssertFalse(StubRoutes.shared.requests.contains { $0.url?.host == "other.example.org" })
        XCTAssertEqual(response?.status, 302)
        XCTAssertEqual(StubRoutes.shared.requests.count, 1)
    }

    func testOversizedResponseKeepsStatusAndDropsBody() throws {
        let big = Data(repeating: 0x61, count: AyumiURLSessionTransport.maxResponseBytes + 1)
        StubRoutes.shared.set("/v1/decide", .init(status: 200, headers: [:], body: big, redirectTo: nil))
        let response = try XCTUnwrap(post("/v1/decide"))
        XCTAssertEqual(response.status, 200)
        XCTAssertNil(response.body)
    }

    func testNetworkFailureIsReportedAsNoResponse() {
        XCTAssertNil(post("/v1/unknown"))
    }

    func testSessionIsEphemeralWithoutCookiesCacheOrCredentials() {
        let request = AyumiURLSessionTransport.request(url: URL(string: "https://ayumi.example.com/v1/events")!, body: "{}")
        XCTAssertFalse(request.httpShouldHandleCookies)
        XCTAssertEqual(request.timeoutInterval, 10)
        XCTAssertEqual(request.cachePolicy, .reloadIgnoringLocalAndRemoteCacheData)
    }
}

final class StoreTests: XCTestCase {
    func testQueueGoesToAFileExcludedFromBackupAndOtherKeysToDefaults() throws {
        let suite = "ayumi.tests.\(UUID().uuidString)"
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer {
            UserDefaults().removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: directory)
        }
        let store = AyumiFileStore(suiteName: suite, directory: directory)
        XCTAssertTrue(store.load())
        XCTAssertTrue(store.write(AyumiKeys.queue, "[1]"))
        XCTAssertTrue(store.write(AyumiKeys.visitor, "0123456789abcdef"))
        XCTAssertEqual(store.read(AyumiKeys.queue), "[1]")
        XCTAssertEqual(store.read(AyumiKeys.visitor), "0123456789abcdef")
        XCTAssertEqual(UserDefaults(suiteName: suite)?.string(forKey: AyumiKeys.visitor), "0123456789abcdef")
        XCTAssertNil(UserDefaults(suiteName: suite)?.string(forKey: AyumiKeys.queue))
        let file = directory.appendingPathComponent("queue.json")
        XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), "[1]")
        XCTAssertEqual(try directory.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
        XCTAssertEqual(try file.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
        store.remove(AyumiKeys.queue)
        store.remove(AyumiKeys.visitor)
        XCTAssertNil(store.read(AyumiKeys.queue))
        XCTAssertNil(store.read(AyumiKeys.visitor))
    }
}

@MainActor
final class ProtectedDataGateTests: XCTestCase {
    func testStartWaitsUntilProtectedDataBecomesAvailableAndRunsOnce() {
        let center = NotificationCenter()
        var runs = 0
        AyumiProtectedDataGate.run(available: false, center: center) { runs += 1 }
        XCTAssertEqual(runs, 0)
        center.post(name: UIApplication.didBecomeActiveNotification, object: nil)
        XCTAssertEqual(runs, 0)
        center.post(name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
        XCTAssertEqual(runs, 1)
        center.post(name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
        XCTAssertEqual(runs, 1)
    }

    func testStartRunsAtOnceWhenProtectedDataIsAvailable() {
        let center = NotificationCenter()
        var runs = 0
        AyumiProtectedDataGate.run(available: true, center: center) { runs += 1 }
        XCTAssertEqual(runs, 1)
        center.post(name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
        XCTAssertEqual(runs, 1)
    }
}

@MainActor
final class WebViewTests: XCTestCase {
    func testConfigurationFollowsTheAppWebViewRules() {
        let handler = AyumiScriptHandler()
        let configuration = AyumiWebContent.configuration(handler: handler)
        XCTAssertFalse(configuration.websiteDataStore.isPersistent)
        XCTAssertFalse(configuration.preferences.javaScriptCanOpenWindowsAutomatically)
        XCTAssertEqual(configuration.dataDetectorTypes, [])
        let content = AyumiWebContent(frame: CGRect(x: 0, y: 0, width: 320, height: 480), onMessage: { _ in }, onFailure: { _ in })
        XCTAssertFalse(content.webView.isOpaque)
        XCTAssertFalse(content.webView.allowsLinkPreview)
        XCTAssertFalse(content.webView.allowsBackForwardNavigationGestures)
        XCTAssertNil(content.webView.uiDelegate)
        XCTAssertTrue(content.webView.navigationDelegate === content)
        XCTAssertFalse(content.webView.configuration.websiteDataStore.isPersistent)
        content.dispose()
    }

    func testNavigationGuardAllowsOnlyTheInitialBlankDocument() {
        var first = AyumiNavigationGuard()
        XCTAssertTrue(first.decide(isMainFrame: true, url: URL(string: "about:blank")))
        XCTAssertFalse(first.decide(isMainFrame: true, url: URL(string: "about:blank")))
        XCTAssertFalse(first.decide(isMainFrame: true, url: URL(string: "https://example.org/")))

        var other = AyumiNavigationGuard()
        XCTAssertFalse(other.decide(isMainFrame: true, url: URL(string: "https://example.org/")))
        XCTAssertFalse(other.decide(isMainFrame: true, url: URL(string: "about:blank")))

        var subframe = AyumiNavigationGuard()
        XCTAssertFalse(subframe.decide(isMainFrame: false, url: URL(string: "about:blank")))

        var closed = AyumiNavigationGuard()
        closed.close()
        XCTAssertFalse(closed.decide(isMainFrame: true, url: URL(string: "about:blank")))
    }

    func testRealWebViewDeliversOnlyStringMessagesAndCancelsNavigationAndWindows() throws {
        let document = """
            <!doctype html><html><head><meta charset="utf-8"><script>
            var h = window.webkit.messageHandlers.ayumiBridge;
            h.postMessage({ type: 'ready' });
            h.postMessage(JSON.stringify({ type: 'ready', x: 1, y: 2, width: 3, height: 4 }));
            var opened = window.open('https://example.org/popup');
            location.href = 'https://example.org/away';
            setTimeout(function () {
              h.postMessage(JSON.stringify({ type: 'probe', href: String(location.href), opened: opened === null,
                storage: (function () { try { localStorage.setItem('k', 'v'); return 'stored'; } catch (e) { return 'refused'; } })() }));
            }, 300);
            </script></head><body></body></html>
            """
        var messages: [String] = []
        var failures: [String] = []
        let probe = expectation(description: "probe message")
        let content = AyumiWebContent(
            frame: CGRect(x: 0, y: 0, width: 320, height: 480),
            onMessage: { body in
                messages.append(body)
                if body.contains("probe") { probe.fulfill() }
            },
            onFailure: { failures.append($0) })
        content.load(document)
        wait(for: [probe], timeout: 20)
        XCTAssertEqual(messages.count, 2, "the object message is ignored")
        XCTAssertEqual(
            AyumiRules.validateBridgeMessage(messages[0], linkCount: 0),
            .ready(AyumiBridgeRect(x: 1, y: 2, width: 3, height: 4)))
        let probeMessage = try XCTUnwrap(AyumiJSON.parse(messages[1], maxUnits: 4096)?.objectValue)
        XCTAssertEqual(probeMessage["href"], .string("about:blank"))
        XCTAssertEqual(probeMessage["opened"], .bool(true))
        XCTAssertEqual(probeMessage["storage"], .string("refused"))
        XCTAssertNil(AyumiRules.validateBridgeMessage(messages[1], linkCount: 0))
        XCTAssertGreaterThanOrEqual(content.cancelledNavigations, 1)
        XCTAssertEqual(content.webView.url?.absoluteString ?? "about:blank", "about:blank")
        XCTAssertTrue(failures.isEmpty)
        content.dispose()
    }

    func testDisposedContentForwardsNothing() {
        var messages: [String] = []
        let content = AyumiWebContent(frame: .zero, onMessage: { messages.append($0) }, onFailure: { _ in })
        content.received("{}", from: content.webView)
        content.dispose()
        content.received("{}", from: content.webView)
        content.received("{}", from: nil)
        XCTAssertEqual(messages.count, 1)
    }
}

final class TestScreenController: UIViewController {}

final class NamedScreenController: UIViewController, AyumiScreenNaming {
    var name: String?
    var ayumiScreenName: String? { name }
}

final class TestNavigationController: UINavigationController {}

@MainActor
final class ScreenTrackerTests: XCTestCase {
    func tracker() -> AyumiScreenTracker {
        let tracker = AyumiScreenTracker()
        tracker.isAppClass = { Bundle(for: $0) == Bundle(for: TestScreenController.self) }
        return tracker
    }

    func testEligibleControllersAndNames() {
        let tracker = tracker()
        XCTAssertEqual(tracker.screenName(for: TestScreenController()), "TestScreenController")
        let named = NamedScreenController()
        named.name = "Checkout"
        XCTAssertEqual(tracker.screenName(for: named), "Checkout")
        named.name = nil
        XCTAssertNil(tracker.screenName(for: named))
        named.name = "bad\tname"
        XCTAssertNil(tracker.screenName(for: named))
        XCTAssertNil(tracker.screenName(for: TestNavigationController()))
        XCTAssertNil(tracker.screenName(for: UIViewController()), "system classes are not screens")
        XCTAssertNil(tracker.screenName(for: AyumiOverlayController()))
    }

    func testParentMustBeAbsentOrAContainer() {
        let tracker = tracker()
        let inNavigation = TestScreenController()
        let navigation = UINavigationController(rootViewController: inNavigation)
        XCTAssertEqual(tracker.screenName(for: inNavigation), "TestScreenController")
        let child = TestScreenController()
        let parent = TestScreenController()
        parent.addChild(child)
        XCTAssertNil(tracker.screenName(for: child))
        XCTAssertEqual(AyumiScreenTracker.topmost(navigation), inNavigation)
        let tabs = UITabBarController()
        tabs.viewControllers = [navigation]
        XCTAssertEqual(AyumiScreenTracker.topmost(tabs), inNavigation)
    }

    func testAppearanceReportsOncePerControllerAndDisappearanceOnlyForCurrent() {
        let tracker = tracker()
        var reports: [String] = []
        tracker.report = { reports.append($0) }
        tracker.didAppear(TestScreenController())
        XCTAssertTrue(reports.isEmpty, "a disabled tracker reports nothing")
        tracker.enabled = true
        let screen = TestScreenController()
        tracker.didAppear(screen)
        tracker.didAppear(UIViewController())
        XCTAssertEqual(reports, ["TestScreenController"])
    }
}

final class PublicApiTests: XCTestCase {
    func testValuesAndEventsConvertToJson() {
        let values: [String: AyumiValue] = ["s": "text", "i": 3, "d": 0.25, "b": false]
        XCTAssertEqual(values.mapValues(\.json), ["s": .string("text"), "i": .number(3), "d": .number(0.25), "b": .bool(false)])
        XCTAssertEqual(Purchase.name, "purchase_done")
        XCTAssertNotNil(AyumiRules.validateProperties(.object(Purchase(items: 2).properties.mapValues(\.json))))
        XCTAssertNil(AyumiRules.validateProperties(.object(["n": AyumiValue.double(.nan).json])))
        XCTAssertNil(AyumiRules.validateProperties(.object(["n": AyumiValue.int(9_007_199_254_740_992).json])))
    }

    func testConfigDefaults() {
        let config = AyumiConfig(endpoint: URL(string: "https://ayumi.example.com")!, clientKey: "ck")
        XCTAssertTrue(config.autoScreenTracking)
        XCTAssertTrue(config.autoLifecycle)
        XCTAssertFalse(config.requireConsent)
        XCTAssertEqual(config.linkSchemes, [])
        XCTAssertFalse(config.allowHttpLinks)
        XCTAssertNil(config.appVersion)
        XCTAssertFalse(config.debug)
    }

    func testCommandsBeforeStartNeverThrowOrBlock() {
        let client = Ayumi()
        client.record("before_start", properties: ["a": 1])
        client.record(Purchase(items: 1))
        client.setUser("user", proof: nil, profile: [:])
        client.setProfile(["plan": "pro"])
        client.screen("")
        client.screen("Home")
        client.reset()
        client.optOut()
        client.optIn()
        client.flush()
        client.preview(true)
        client.onLink = { _ in true }
        XCTAssertNotNil(client.onLink)
        client.onLink = nil
        XCTAssertNil(client.onLink)
    }

    private func bootBuffered(_ client: Ayumi, _ harness: Harness, requireConsent: Bool = true) {
        let config = Harness.config { $0.requireConsent = requireConsent }
        guard let engine = AyumiEngine.make(config: config, environment: harness.environment()) else {
            return XCTFail("engine could not be created")
        }
        harness.engines.append(engine)
        client.queue.sync { client.boot(engine, device: harness.device, foreground: true) }
    }

    func testOptOutBeyondTheStartBufferCapIsKept() {
        let client = Ayumi()
        let harness = Harness()
        for index in 0..<200 { client.record("before_start_\(index)") }
        client.optOut()
        bootBuffered(client, harness)
        XCTAssertEqual(harness.store.values, [AyumiKeys.consent: "denied"])
        XCTAssertTrue(harness.transport.sent.isEmpty)
        harness.advance(60000)
        XCTAssertTrue(harness.transport.sent.isEmpty)
    }

    func testKeptOptOutStopsTheQueueTheLastRunLeftBeforeAnythingIsSent() {
        let previous = Harness()
        let engine = previous.engine()
        engine.screen("Home")
        for index in 0..<16 { engine.record("offline_\(index)", [:]) }
        engine.background()
        XCTAssertEqual(previous.store.storedQueue().count, 20)
        XCTAssertNotNil(previous.store.values[AyumiKeys.leave])

        let client = Ayumi()
        let harness = Harness()
        harness.store.values = previous.store.values
        harness.clock = previous.clock + 60000
        client.optOut()
        bootBuffered(client, harness, requireConsent: false)
        XCTAssertTrue(harness.transport.sent.isEmpty)
        XCTAssertEqual(harness.store.values, [AyumiKeys.consent: "denied"])
        harness.advance(60000)
        XCTAssertTrue(harness.transport.sent.isEmpty)
    }

    func testDeliveryHeldDuringReplayStartsOnceTheKeptCallsRan() {
        let previous = Harness()
        let engine = previous.engine()
        engine.screen("Home")
        for index in 0..<16 { engine.record("offline_\(index)", [:]) }
        engine.background()

        let client = Ayumi()
        let harness = Harness()
        harness.store.values = previous.store.values
        harness.clock = previous.clock + 60000
        client.record("kept")
        bootBuffered(client, harness, requireConsent: false)
        XCTAssertEqual(harness.transport.sent.count, 1)
    }

    func testConsentAndResetBeyondTheStartBufferCapKeepTheirOrder() {
        let client = Ayumi()
        let harness = Harness()
        for index in 0..<200 { client.record("before_start_\(index)") }
        client.optOut()
        client.optIn()
        client.reset()
        client.screen("Dropped")
        bootBuffered(client, harness)
        XCTAssertEqual(harness.store.values[AyumiKeys.consent], "granted")
        XCTAssertNotNil(harness.engines.first?.visitorId)
        harness.advance(60000)
        XCTAssertFalse(harness.allSentTypes.contains("custom"))
        XCTAssertFalse(harness.allSentTypes.contains("screen_view"))
    }

    func testJsonRoundTripEscapesControlAndQuoteCharacters() {
        let value = AyumiJSON.object([
            "text": .string("a\"b\\c\n\u{01}\u{2028}é😀"), "n": .number(19.5), "i": .number(-3), "t": .bool(true), "z": .null,
            "list": .array([.number(1e21), .number(0.000001)]),
        ])
        let encoded = value.encoded()
        XCTAssertFalse(encoded.contains("\n"))
        XCTAssertEqual(AyumiJSON.parse(encoded, maxUnits: 10000), value)
        XCTAssertNil(AyumiJSON.parse(encoded, maxUnits: 10))
        XCTAssertNil(AyumiJSON.parse("{\"a\":", maxUnits: 100))
    }

    func testUuidsAndPreviewCodesHaveTheRequiredShape() {
        let harness = Harness()
        for _ in 0..<50 {
            let id = AyumiRules.uuid(harness.nextRandom)
            XCTAssertTrue(AyumiRules.validClientId(id))
            XCTAssertEqual(id.count, 36)
            XCTAssertEqual(Array(id)[14], "4")
            XCTAssertTrue("89ab".contains(Array(id)[19]))
            let code = AyumiRules.previewCode(harness.nextRandom)
            XCTAssertEqual(code.count, 10)
        }
        let unit = AyumiRules.unitInterval { UInt64.max }
        XCTAssertLessThan(unit, 1)
        XCTAssertGreaterThanOrEqual(AyumiRules.unitInterval { 0 }, 0)
    }

    func testClampKeepsTheRectangleInsideTheFrame() {
        let clamped = AyumiRules.clamp(AyumiBridgeRect(x: 300, y: 10, width: 500, height: 900), toWidth: 390, height: 700)
        XCTAssertEqual(clamped, AyumiBridgeRect(x: 300, y: 10, width: 90, height: 690))
        let outside = AyumiRules.clamp(AyumiBridgeRect(x: 900, y: 900, width: 10, height: 10), toWidth: 390, height: 700)
        XCTAssertEqual(outside, AyumiBridgeRect(x: 390, y: 700, width: 0, height: 0))
    }

    func testDeviceFieldsAreOmittedWhenTheyDoNotFit() {
        let device = AyumiRules.device(
            locale: "zh-Hant-TW", timezone: "Asia/Tokyo", appVersion: String(repeating: "9", count: 33),
            osVersion: "27.2", tablet: true)
        XCTAssertEqual(
            device,
            ["locale": .string("zh-Hant-TW"), "timezone": .string("Asia/Tokyo"), "osVersion": .string("27.2"),
             "deviceType": .string("tablet")])
        let odd = AyumiRules.device(locale: "en_US@x", timezone: "Bad Zone", appVersion: "1.0", osVersion: nil, tablet: false)
        XCTAssertEqual(odd, ["appVersion": .string("1.0"), "deviceType": .string("mobile")])
    }

    func testEndpointPathKeepsPrefix() {
        XCTAssertEqual(
            AyumiRules.endpointURL(URL(string: "https://ayumi.example.com/base//")!, "/v1/events")?.absoluteString,
            "https://ayumi.example.com/base/v1/events")
        XCTAssertEqual(
            AyumiRules.endpointURL(URL(string: "https://ayumi.example.com")!, "/v1/decide")?.absoluteString,
            "https://ayumi.example.com/v1/decide")
        XCTAssertFalse(AyumiRules.isLoopbackHost("127.0.0.256"))
        XCTAssertFalse(AyumiRules.isLoopbackHost("127.0.0.01"))
        XCTAssertTrue(AyumiRules.isLoopbackHost("[::1]"))
    }
}
