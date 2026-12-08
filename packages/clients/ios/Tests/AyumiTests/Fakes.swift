import Foundation
import XCTest

@testable import Ayumi

final class FakeTimer: AyumiCancellable {
    let due: Int64
    let order: Int
    let action: () -> Void
    var cancelled = false

    init(due: Int64, order: Int, action: @escaping () -> Void) {
        self.due = due
        self.order = order
        self.action = action
    }

    func cancel() { cancelled = true }
}

final class FakeStore: AyumiStore {
    var values: [String: String] = [:]
    var loadSucceeds = true
    var failingWrites = 0
    var writes: [String] = []

    func load() -> Bool { loadSucceeds }

    func read(_ key: String) -> String? { values[key] }

    func write(_ key: String, _ value: String) -> Bool {
        writes.append(key)
        if key == AyumiKeys.queue && failingWrites > 0 {
            failingWrites -= 1
            return false
        }
        values[key] = value
        return true
    }

    func remove(_ key: String) { values[key] = nil }

    func storedQueue() -> [AyumiJSON] {
        guard case .array(let items)? = AyumiJSON.parse(values[AyumiKeys.queue], maxUnits: 10_000_000) else { return [] }
        return items
    }
}

struct SentRequest {
    let url: URL
    let envelope: [String: AyumiJSON]

    var path: String { url.path }
    var events: [[String: AyumiJSON]] {
        guard case .array(let items)? = envelope["events"] else { return [] }
        return items.compactMap(\.objectValue)
    }
    var types: [String] { events.compactMap { $0["type"]?.string } }
    var visitorId: String? { envelope["visitorId"]?.string }
}

final class FakeTransport: AyumiTransport {
    var sent: [SentRequest] = []
    private var waiting: [(AyumiResponse?) -> Void] = []

    var inFlight: Int { waiting.count }

    func post(_ url: URL, body: String, completion: @escaping (AyumiResponse?) -> Void) {
        let envelope = AyumiJSON.parse(body, maxUnits: 10_000_000)?.objectValue ?? [:]
        sent.append(SentRequest(url: url, envelope: envelope))
        waiting.append(completion)
    }

    func respond(_ status: Int, body: String? = nil, retryAfter: String? = nil) {
        guard !waiting.isEmpty else {
            XCTFail("no request is waiting for an answer")
            return
        }
        let completion = waiting.removeFirst()
        completion(AyumiResponse(status: status, retryAfter: retryAfter, body: body))
    }

    func failNetwork() {
        guard !waiting.isEmpty else {
            XCTFail("no request is waiting for an answer")
            return
        }
        waiting.removeFirst()(nil)
    }

    var last: SentRequest? { sent.last }
}

final class FakeSurface: AyumiSurface {
    let request: AyumiSurfaceRequest
    let callbacks: AyumiSurfaceCallbacks
    var shown: [AyumiBridgeRect] = []
    var disposed = false

    init(request: AyumiSurfaceRequest, callbacks: AyumiSurfaceCallbacks) {
        self.request = request
        self.callbacks = callbacks
    }

    func show(_ rect: AyumiBridgeRect) { shown.append(rect) }
    func dispose() { disposed = true }

    func ready() { callbacks.bridge(#"{"type":"ready","x":10,"y":20,"width":300,"height":200}"#) }
    func click(label: String? = nil, link: Int? = nil) {
        var map: [String: AyumiJSON] = ["type": .string("click")]
        map["label"] = label.map { .string($0) } ?? .null
        map["link"] = link.map { .number(Double($0)) } ?? .null
        callbacks.bridge(AyumiJSON.object(map).encoded())
    }
    func dismiss() { callbacks.bridge(#"{"type":"dismiss"}"#) }
}

final class Harness {
    static let start: Int64 = 1_796_117_400_000

    var clock: Int64 = Harness.start
    var timers: [FakeTimer] = []
    var timerOrder = 0
    let store = FakeStore()
    let transport = FakeTransport()
    var surfaces: [FakeSurface] = []
    var surfacesAvailable = true
    var logs: [String] = []
    var links: [URL] = []
    var randomState: UInt64 = 0x9E37_79B9_7F4A_7C15
    var device: [String: AyumiJSON] = ["deviceType": .string("mobile"), "locale": .string("en-US")]
    var engines: [AyumiEngine] = []

    func nextRandom() -> UInt64 {
        randomState &+= 0x9E37_79B9_7F4A_7C15
        var z = randomState
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }

    func environment() -> AyumiEnvironment {
        AyumiEnvironment(
            store: store,
            transport: transport,
            schedule: { [unowned self] delay, action in
                self.timerOrder += 1
                let timer = FakeTimer(due: self.clock + Int64(delay), order: self.timerOrder, action: action)
                self.timers.append(timer)
                return timer
            },
            now: { [unowned self] in self.clock },
            random: { [unowned self] in self.nextRandom() },
            surfaces: { [unowned self] request, callbacks in
                guard self.surfacesAvailable else { return nil }
                let surface = FakeSurface(request: request, callbacks: callbacks)
                self.surfaces.append(surface)
                return surface
            },
            execute: { action in action() },
            log: { [unowned self] line in self.logs.append(line) },
            openLink: { [unowned self] url in self.links.append(url) })
    }

    static func config(_ change: (inout AyumiConfig) -> Void = { _ in }) -> AyumiConfig {
        var config = AyumiConfig(endpoint: URL(string: "https://ayumi.example.com/base/")!, clientKey: "ck_ios_example")
        change(&config)
        return config
    }

    func engine(
        _ change: (inout AyumiConfig) -> Void = { _ in }, foreground: Bool = true, file: StaticString = #filePath,
        line: UInt = #line
    ) -> AyumiEngine {
        guard let engine = AyumiEngine.make(config: Harness.config(change), environment: environment()) else {
            XCTFail("engine could not be created", file: file, line: line)
            fatalError("engine could not be created")
        }
        XCTAssertTrue(engine.boot(device: device, foreground: foreground), file: file, line: line)
        engines.append(engine)
        return engine
    }

    func advance(_ ms: Int64) {
        let target = clock + ms
        while true {
            let due = timers.filter { !$0.cancelled && $0.due <= target }
                .min { ($0.due, $0.order) < ($1.due, $1.order) }
            guard let timer = due else { break }
            timers.removeAll { $0 === timer }
            clock = max(clock, timer.due)
            timer.action()
        }
        clock = target
    }

    var activeTimers: [FakeTimer] { timers.filter { !$0.cancelled } }

    var allSentTypes: [String] { transport.sent.flatMap(\.types) }
}

func decisionBody(_ messages: [String]) -> String {
    #"{"accepted":1,"rejected":[],"warnings":[],"messages":["# + messages.joined(separator: ",") + "]}"
}

func message(
    campaign: String, variant: String? = "var_1", token: String = "tok.en-1", coexistence: String = "exclusive",
    trigger: String = #"{"type":"immediate"}"#, position: String = "center", backdrop: Bool = false,
    dismissOnBackdrop: Bool = false, links: [String] = [], system: String? = nil
) -> String {
    var map: [String: AyumiJSON] = [
        "campaignId": .string(campaign),
        "variantId": variant.map { .string($0) } ?? .null,
        "token": .string(token),
        "coexistence": .string(coexistence),
        "trigger": AyumiJSON.parse(trigger, maxUnits: 10000) ?? .null,
    ]
    if let system { map["system"] = .string(system) }
    if variant != nil || system != nil {
        map["layout"] = .object([
            "position": .string(position), "backdrop": .bool(backdrop), "dismissOnBackdrop": .bool(dismissOnBackdrop),
            "closeButton": .bool(true),
        ])
        map["content"] = .object([
            "document": .string("<!doctype html><html><body>message</body></html>"),
            "links": .array(links.map { .string($0) }),
        ])
    } else {
        map["layout"] = .null
        map["content"] = .null
    }
    return AyumiJSON.object(map).encoded()
}
