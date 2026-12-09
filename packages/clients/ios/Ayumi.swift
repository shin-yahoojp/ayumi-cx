import CryptoKit
import Foundation
import SwiftUI
import UIKit
import WebKit

// MARK: - Public API

public struct AyumiConfig: Sendable {
    public var endpoint: URL
    public var clientKey: String
    public var autoScreenTracking = true
    public var autoLifecycle = true
    public var requireConsent = false
    public var linkSchemes: [String] = []
    public var allowHttpLinks = false
    public var appVersion: String? = nil
    public var debug = false

    public init(endpoint: URL, clientKey: String) {
        self.endpoint = endpoint
        self.clientKey = clientKey
    }
}

public enum AyumiValue: Equatable, Sendable, ExpressibleByStringLiteral, ExpressibleByIntegerLiteral,
    ExpressibleByFloatLiteral, ExpressibleByBooleanLiteral
{
    case string(String)
    case int(Int)
    case double(Double)
    case bool(Bool)

    public init(stringLiteral value: String) { self = .string(value) }
    public init(integerLiteral value: Int) { self = .int(value) }
    public init(floatLiteral value: Double) { self = .double(value) }
    public init(booleanLiteral value: Bool) { self = .bool(value) }

    var json: AyumiJSON {
        switch self {
        case .string(let text): return .string(text)
        case .int(let number): return .number(Double(number))
        case .double(let number): return .number(number)
        case .bool(let flag): return .bool(flag)
        }
    }
}

public protocol AyumiEvent {
    static var name: String { get }
    var properties: [String: AyumiValue] { get }
}

@MainActor
public protocol AyumiScreenNaming {
    var ayumiScreenName: String? { get }
}

public final class Ayumi: @unchecked Sendable {
    // Invariant: `engine`, `starting` and `buffered` are touched only on `queue`; `linkHandler` only under `lock`.
    public static let shared = Ayumi()

    private static let maxBufferedCommands = 200

    let queue = DispatchQueue(label: "ayumi.engine", qos: .utility)
    private let lock = NSLock()
    private var linkHandler: ((URL) -> Bool)?
    private var startedLinks: (schemes: [String], allowHttp: Bool)?
    private var engine: AyumiEngine?
    private var starting = false
    private var buffered: [(AyumiEngine) -> Void] = []

    init() {}

    public var onLink: ((URL) -> Bool)? {
        get {
            lock.lock()
            defer { lock.unlock() }
            return linkHandler
        }
        set {
            lock.lock()
            linkHandler = newValue
            lock.unlock()
        }
    }

    public func start(_ config: AyumiConfig) {
        queue.async { self.prepare(config) }
    }

    public func record(_ name: String, properties: [String: AyumiValue] = [:]) {
        let converted = properties.mapValues(\.json)
        dispatch { $0.record(name, converted) }
    }

    public func record<E: AyumiEvent>(_ event: E) {
        record(E.name, properties: event.properties)
    }

    public func setUser(_ userId: String, proof: String? = nil, profile: [String: AyumiValue] = [:]) {
        let converted = profile.mapValues(\.json)
        dispatch { $0.setUser(userId, proof, converted) }
    }

    public func setProfile(_ profile: [String: AyumiValue]) {
        let converted = profile.mapValues(\.json)
        dispatch { $0.setProfile(converted) }
    }

    public func screen(_ name: String) {
        guard let valid = AyumiRules.validateScreenName(name) else {
            dispatch { $0.debug("screen dropped: invalid name") }
            return
        }
        dispatch { $0.screen(valid) }
    }

    public func reset() { dispatch(alwaysKept: true) { $0.reset() } }

    public func optOut() { dispatch(alwaysKept: true) { $0.optOut() } }

    public func optIn() { dispatch(alwaysKept: true) { $0.optIn() } }

    public func flush() { dispatch { $0.flush() } }

    public func preview(_ on: Bool) { dispatch { $0.preview(on) } }

    public func setPushToken(_ token: String?) { dispatch { $0.setPushToken(token) } }

    @discardableResult
    public func pushOpened(_ userInfo: [AnyHashable: Any]) -> URL? {
        var data: [String: Any] = [:]
        for (key, value) in userInfo {
            if let name = key.base as? String { data[name] = value }
        }
        lock.lock()
        let links = startedLinks
        lock.unlock()
        let opened = AyumiRules.pushOpenData(
            data, linkSchemes: links?.schemes ?? [], allowHttpLinks: links?.allowHttp ?? false)
        guard opened.record, let token = data["ayumi"] as? String else { return nil }
        dispatch { $0.pushOpened(token) }
        guard links != nil, let link = opened.link else { return nil }
        return URL(string: link)
    }

    private func dispatch(alwaysKept: Bool = false, _ command: @escaping @Sendable (AyumiEngine) -> Void) {
        queue.async {
            if let engine = self.engine {
                command(engine)
                return
            }
            // A dropped optOut() would let a person who opted out be measured.
            if alwaysKept || self.buffered.count < Ayumi.maxBufferedCommands { self.buffered.append(command) }
        }
    }

    private func prepare(_ config: AyumiConfig) {
        guard !starting else { return }
        starting = true
        let environment = AyumiPlatform.environment(owner: self, queue: queue, debug: config.debug)
        guard let engine = AyumiEngine.make(config: config, environment: environment) else {
            buffered.removeAll()
            return
        }
        let confined = AyumiConfined(engine)
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                // Before the first unlock the stored consent cannot be read and would look unset.
                AyumiProtectedDataGate.run(
                    available: UIApplication.shared.isProtectedDataAvailable, center: .default
                ) {
                    let device = AyumiPlatform.device(appVersion: config.appVersion)
                    let foreground = UIApplication.shared.applicationState != .background
                    AyumiPlatform.observeLifecycle(owner: self)
                    if config.autoScreenTracking { AyumiScreenTracker.shared.enable() }
                    self.queue.async { self.boot(confined.value, device: device, foreground: foreground) }
                }
            }
        }
    }

    func boot(_ engine: AyumiEngine, device: [String: AyumiJSON], foreground: Bool) {
        // Nothing is sent before the kept calls are replayed, so a kept optOut() stops what the last run left.
        engine.holdDelivery()
        guard engine.boot(device: device, foreground: foreground) else {
            buffered.removeAll()
            return
        }
        self.engine = engine
        lock.lock()
        startedLinks = (engine.config.linkSchemes, engine.config.allowHttpLinks)
        lock.unlock()
        let pending = buffered
        buffered.removeAll()
        for command in pending { command(engine) }
        engine.releaseDelivery()
    }

    func lifecycle(foreground: Bool) {
        queue.async {
            guard let engine = self.engine else { return }
            if foreground { engine.foreground() } else { engine.background() }
        }
    }

    func currentLinkHandler() -> ((URL) -> Bool)? { onLink }
}

extension View {
    public func ayumiScreen(_ name: String) -> some View {
        onAppear { Ayumi.shared.screen(name) }
    }
}

// MARK: - JSON

enum AyumiJSON: Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([AyumiJSON])
    case object([String: AyumiJSON])

    static let maxDepth = 32

    static func parse(_ text: String?, maxUnits: Int) -> AyumiJSON? {
        guard let text, text.utf16.count <= maxUnits else { return nil }
        let data = Data(text.utf8)
        guard let value = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) else {
            return nil
        }
        return convert(value, depth: 0)
    }

    private static func convert(_ value: Any, depth: Int) -> AyumiJSON? {
        guard depth <= maxDepth else { return nil }
        if value is NSNull { return .null }
        if let text = value as? String { return .string(text) }
        if let number = value as? NSNumber {
            if CFGetTypeID(number) == CFBooleanGetTypeID() { return .bool(number.boolValue) }
            return .number(number.doubleValue)
        }
        if let items = value as? [Any] {
            var result: [AyumiJSON] = []
            result.reserveCapacity(items.count)
            for item in items {
                guard let converted = convert(item, depth: depth + 1) else { return nil }
                result.append(converted)
            }
            return .array(result)
        }
        if let map = value as? [String: Any] {
            var result: [String: AyumiJSON] = [:]
            for (key, item) in map {
                guard let converted = convert(item, depth: depth + 1) else { return nil }
                result[key] = converted
            }
            return .object(result)
        }
        return nil
    }

    var string: String? {
        if case .string(let text) = self { return text }
        return nil
    }

    var number: Double? {
        if case .number(let value) = self { return value }
        return nil
    }

    var objectValue: [String: AyumiJSON]? {
        if case .object(let map) = self { return map }
        return nil
    }

    var isNull: Bool { self == .null }

    func encoded() -> String {
        var output = ""
        write(into: &output)
        return output
    }

    private func write(into output: inout String) {
        switch self {
        case .null:
            output += "null"
        case .bool(let flag):
            output += flag ? "true" : "false"
        case .number(let value):
            output += AyumiJSON.formatNumber(value)
        case .string(let text):
            AyumiJSON.writeString(text, into: &output)
        case .array(let items):
            output += "["
            for (index, item) in items.enumerated() {
                if index > 0 { output += "," }
                item.write(into: &output)
            }
            output += "]"
        case .object(let map):
            output += "{"
            for (index, key) in map.keys.sorted().enumerated() {
                if index > 0 { output += "," }
                AyumiJSON.writeString(key, into: &output)
                output += ":"
                map[key]?.write(into: &output)
            }
            output += "}"
        }
    }

    static func formatNumber(_ value: Double) -> String {
        guard value.isFinite else { return "null" }
        if value == value.rounded(.towardZero) && abs(value) < 1e15 { return String(Int64(value)) }
        return "\(value)"
    }

    private static func writeString(_ text: String, into output: inout String) {
        output += "\""
        for scalar in text.unicodeScalars {
            switch scalar {
            case "\"": output += "\\\""
            case "\\": output += "\\\\"
            case "\n": output += "\\n"
            case "\r": output += "\\r"
            case "\t": output += "\\t"
            default:
                if scalar.value < 0x20 || scalar.value == 0x2028 || scalar.value == 0x2029 {
                    let hex = String(scalar.value, radix: 16)
                    output += "\\u" + String(repeating: "0", count: 4 - hex.count) + hex
                } else {
                    output.unicodeScalars.append(scalar)
                }
            }
        }
        output += "\""
    }
}

// MARK: - Rules shared with every client (tested by the conformance vectors)

enum AyumiGateOutcome: String {
    case impression, exposure, occupied, failed, discard, ignore, system
}

final class AyumiGate {
    private struct Visible {
        let campaignId: String
        let exclusive: Bool
        let position: String?
    }

    private var handled = Set<String>()
    private var exclusiveExposed = false
    private var visible: [Visible] = []

    func fire(campaignId: String, variantId: String?, exclusive: Bool, position: String?, system: Bool,
              renders: Bool?) -> AyumiGateOutcome
    {
        if system { return .system }
        if handled.contains(campaignId) { return .ignore }
        handled.insert(campaignId)
        if exclusive && (exclusiveExposed || visible.contains { $0.exclusive }) { return .discard }
        if exclusive { exclusiveExposed = true }
        if variantId == nil { return .exposure }
        if visible.contains(where: { $0.position == position }) { return .occupied }
        if renders == false { return .failed }
        visible.append(Visible(campaignId: campaignId, exclusive: exclusive, position: position))
        return .impression
    }

    func close(_ campaignId: String) -> Bool {
        guard let index = visible.firstIndex(where: { $0.campaignId == campaignId }) else { return false }
        visible.remove(at: index)
        return true
    }
}

struct AyumiCondition: Equatable {
    let property: String
    let op: String
    let value: AyumiJSON?
}

enum AyumiBridgeMessage: Equatable {
    case ready(AyumiBridgeRect)
    case click(label: String?, link: Int?)
    case dismiss
}

struct AyumiBridgeRect: Equatable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

struct AyumiPushRecord: Equatable {
    let digest: String
    let visitorId: String
    let atMs: Int64
}

enum AyumiPushRequest {
    case register(token: String, digest: String, visitorId: String)
    case remove(visitorId: String)
    case removal(visitorId: String)

    var visitorId: String {
        switch self {
        case .register(_, _, let visitorId), .remove(let visitorId), .removal(let visitorId): return visitorId
        }
    }
}

struct AyumiBatchItem {
    let visitorId: String
    let createdAtMs: Int64
    let bytes: Int
}

enum AyumiRules {
    static let maxSafeInteger: Double = 9_007_199_254_740_991
    static let sessionTimeoutMs: Int64 = 30 * 60 * 1000
    static let weekMs: Int64 = 7 * 24 * 60 * 60 * 1000
    static let batchEvents = 20
    static let batchBytes = 61440
    static let queueEvents = 1000
    static let queueUnits = 524_288
    static let maxDwellMs: Int64 = 86_400_000

    static let forbiddenKeys: Set<String> = ["__proto__", "prototype", "constructor"]
    static let operators: Set<String> = ["eq", "neq", "gt", "gte", "lt", "lte", "contains", "exists", "not_exists"]
    static let neverStartsSession: Set<String> = [
        "page_leave", "screen_leave", "app_background", "campaign_exposure", "campaign_impression", "campaign_click",
        "campaign_dismiss",
    ]
    static let neverFollowed: Set<String> = [
        "javascript", "data", "vbscript", "blob", "file", "about", "intent", "content", "filesystem", "view-source",
    ]
    static let neverListed: Set<String> = ["ws", "wss", "ftp"]
    static let eventTypes: Set<String> = [
        "session_start", "page_view", "page_leave", "screen_view", "screen_leave", "app_foreground", "app_background",
        "user_link", "profile_set", "custom", "campaign_exposure", "campaign_impression", "campaign_click",
        "campaign_dismiss", "push_open",
    ]
    static let codeAlphabet = Array("ABCDEFGHJKMNPQRSTVWXYZ23456789".utf16)

    // MARK: characters

    static func isLetter(_ c: UInt16) -> Bool { (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A) }
    static func isDigit(_ c: UInt16) -> Bool { c >= 0x30 && c <= 0x39 }
    static func isLower(_ c: UInt16) -> Bool { c >= 0x61 && c <= 0x7A }

    static func allUnits(_ text: String, count: ClosedRange<Int>, _ allowed: (UInt16) -> Bool) -> Bool {
        guard count.contains(text.utf16.count) else { return false }
        return text.utf16.allSatisfy(allowed)
    }

    static func hasControl(_ text: String) -> Bool {
        text.utf16.contains { $0 <= 0x1F || ($0 >= 0x7F && $0 <= 0x9F) }
    }

    static func truncateUnits(_ text: String, _ max: Int) -> String {
        let units = Array(text.utf16)
        if units.count <= max { return text }
        let last = units[max - 1]
        let end = last >= 0xD800 && last <= 0xDBFF ? max - 1 : max
        return String(decoding: units[0..<end], as: UTF16.self)
    }

    static func isEcmaSpace(_ c: UInt16) -> Bool {
        switch c {
        case 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x20, 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
            return true
        default:
            return c >= 0x2000 && c <= 0x200A
        }
    }

    static func ecmaTrim(_ text: String) -> String {
        let units = Array(text.utf16)
        var start = 0
        var end = units.count
        while start < end && isEcmaSpace(units[start]) { start += 1 }
        while end > start && isEcmaSpace(units[end - 1]) { end -= 1 }
        return String(decoding: units[start..<end], as: UTF16.self)
    }

    // MARK: validation (§3.2)

    static func validateEventName(_ name: String) -> Bool {
        let units = Array(name.utf16)
        guard (1...64).contains(units.count), isLetter(units[0]) else { return false }
        for unit in units.dropFirst() {
            let allowed = isLetter(unit) || isDigit(unit) || unit == 0x5F || unit == 0x2E || unit == 0x3A || unit == 0x2D
            if !allowed { return false }
        }
        let prefix = units.prefix(5).map { isLetter($0) && !isLower($0) ? $0 + 0x20 : $0 }
        return prefix != Array("ayumi".utf16)
    }

    static func isPropertyKey(_ key: String) -> Bool {
        let units = Array(key.utf16)
        guard (1...64).contains(units.count), isLetter(units[0]) || units[0] == 0x5F else { return false }
        return units.allSatisfy { isLetter($0) || isDigit($0) || $0 == 0x5F }
    }

    static func validateProperties(_ input: AyumiJSON) -> [String: AyumiJSON]? {
        validateMap(input, maxCount: 32, maxString: 1024)
    }

    static func validateProfile(_ input: AyumiJSON) -> [String: AyumiJSON]? {
        validateMap(input, maxCount: 50, maxString: 256)
    }

    static func validateMap(_ input: AyumiJSON, maxCount: Int, maxString: Int) -> [String: AyumiJSON]? {
        guard case .object(let map) = input else { return nil }
        var result: [String: AyumiJSON] = [:]
        for (key, item) in map {
            if item.isNull { continue }
            if forbiddenKeys.contains(key) || !isPropertyKey(key) { return nil }
            guard validScalar(item, maxString: maxString) else { return nil }
            result[key] = item
            if result.count > maxCount { return nil }
        }
        return result
    }

    static func validScalar(_ item: AyumiJSON, maxString: Int) -> Bool {
        switch item {
        case .string(let text): return text.utf16.count <= maxString
        case .bool: return true
        case .number(let value):
            guard value.isFinite else { return false }
            return value != value.rounded(.towardZero) || abs(value) <= maxSafeInteger
        default: return false
        }
    }

    static func validateUserId(_ input: String) -> String? {
        let value = ecmaTrim(input)
        let count = value.utf16.count
        guard count >= 1, count <= 256, !hasControl(value) else { return nil }
        return value
    }

    static func validateScreenName(_ input: String) -> String? {
        guard !input.isEmpty, !hasControl(input) else { return nil }
        return truncateUnits(input, 128)
    }

    static func truncateTitle(_ input: String) -> String { truncateUnits(input, 256) }

    static func isTokenUnit(_ c: UInt16) -> Bool { isLetter(c) || isDigit(c) || c == 0x2E || c == 0x5F || c == 0x2D }

    static func validProof(_ proof: String) -> Bool { allUnits(proof, count: 1...256, isTokenUnit) }

    static func validToken(_ token: String) -> Bool { allUnits(token, count: 1...4096, isTokenUnit) }

    static func validOpaqueId(_ value: String) -> Bool {
        allUnits(value, count: 1...256) { isTokenUnit($0) || $0 == 0x3A }
    }

    static func validClientId(_ value: String) -> Bool {
        allUnits(value, count: 16...64) { isLower($0) || isDigit($0) || $0 == 0x2D }
    }

    // MARK: trigger conditions (§7.4)

    static func parseConditions(_ input: AyumiJSON?) -> [AyumiCondition]? {
        guard let input, !input.isNull else { return [] }
        guard case .array(let items) = input, items.count <= 5 else { return nil }
        var result: [AyumiCondition] = []
        for item in items {
            guard let map = item.objectValue,
                let property = map["property"]?.string, property.utf16.count <= 64,
                let op = map["operator"]?.string, operators.contains(op)
            else { return nil }
            let value = map["value"]
            switch value {
            case nil, .null?: result.append(AyumiCondition(property: property, op: op, value: nil))
            case .string?, .number?, .bool?: result.append(AyumiCondition(property: property, op: op, value: value))
            default: return nil
            }
        }
        return result
    }

    static func evaluateConditions(_ conditions: [AyumiCondition], _ properties: [String: AyumiJSON]) -> Bool {
        conditions.allSatisfy { evaluateCondition($0, properties) }
    }

    static func evaluateCondition(_ condition: AyumiCondition, _ properties: [String: AyumiJSON]) -> Bool {
        let actual = properties[condition.property].flatMap { $0.isNull ? nil : $0 }
        let expected = condition.value
        switch condition.op {
        case "exists":
            return actual != nil
        case "not_exists":
            return actual == nil
        case "eq":
            guard let actual, let expected else { return false }
            return sameScalar(actual, expected)
        case "neq":
            guard let actual, let expected else { return true }
            return !sameScalar(actual, expected)
        case "gt", "gte", "lt", "lte":
            guard let a = actual?.number, let b = expected?.number else { return false }
            switch condition.op {
            case "gt": return a > b
            case "gte": return a >= b
            case "lt": return a < b
            default: return a <= b
            }
        case "contains":
            guard let a = actual?.string, let b = expected?.string else { return false }
            return b.isEmpty || containsUnits(a, b)
        default:
            return false
        }
    }

    static func sameScalar(_ a: AyumiJSON, _ b: AyumiJSON) -> Bool {
        switch (a, b) {
        case (.string(let x), .string(let y)): return Array(x.utf16) == Array(y.utf16)
        case (.bool(let x), .bool(let y)): return x == y
        case (.number(let x), .number(let y)): return x == y
        default: return false
        }
    }

    static func containsUnits(_ haystack: String, _ needle: String) -> Bool {
        let h = Array(haystack.utf16)
        let n = Array(needle.utf16)
        if n.isEmpty { return true }
        if n.count > h.count { return false }
        for start in 0...(h.count - n.count) where h[start..<(start + n.count)].elementsEqual(n) {
            return true
        }
        return false
    }

    // MARK: time and back-off (§3.1, §14.2)

    static func formatTimestamp(_ epochMs: Int64) -> String {
        let dayMs: Int64 = 86_400_000
        var days = epochMs / dayMs
        var rest = epochMs % dayMs
        if rest < 0 {
            rest += dayMs
            days -= 1
        }
        let z = days + 719_468
        let era = (z >= 0 ? z : z - 146_096) / 146_097
        let doe = z - era * 146_097
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        let mp = (5 * doy + 2) / 153
        let day = doy - (153 * mp + 2) / 5 + 1
        let month = mp < 10 ? mp + 3 : mp - 9
        let year = yoe + era * 400 + (month <= 2 ? 1 : 0)
        let hour = rest / 3_600_000
        let minute = rest / 60000 % 60
        let second = rest / 1000 % 60
        let milli = rest % 1000
        return "\(pad(year, 4))-\(pad(month, 2))-\(pad(day, 2))T\(pad(hour, 2)):\(pad(minute, 2)):\(pad(second, 2)).\(pad(milli, 3))Z"
    }

    private static func pad(_ value: Int64, _ width: Int) -> String {
        let text = String(value)
        return text.count >= width ? text : String(repeating: "0", count: width - text.count) + text
    }

    static func parseRetryAfter(_ header: String?) -> Int? {
        guard let header else { return nil }
        let text = ecmaTrim(header)
        guard allUnits(text, count: 1...3, isDigit), let seconds = Int(text) else { return nil }
        return (1...600).contains(seconds) ? seconds : nil
    }

    static func jsRound(_ value: Double) -> Int { Int((value + 0.5).rounded(.down)) }

    static func backoffDelayMs(failures: Int, retryAfter: String?, random: Double) -> Int {
        if let seconds = parseRetryAfter(retryAfter) {
            return jsRound(Double(seconds) * (1 + 0.2 * random) * 1000)
        }
        let exponent = max(0, min(failures - 1, 9))
        let base = min(300, 1 << exponent)
        return jsRound(Double(base) * (0.8 + 0.4 * random) * 1000)
    }

    // MARK: bridge and links (§8.6)

    static func validateBridgeMessage(_ json: String, linkCount: Int) -> AyumiBridgeMessage? {
        guard json.utf16.count <= 4096, let parsed = AyumiJSON.parse(json, maxUnits: 4096),
            let map = parsed.objectValue
        else { return nil }
        switch map["type"]?.string {
        case "dismiss":
            return .dismiss
        case "ready":
            var values: [Double] = []
            for key in ["x", "y", "width", "height"] {
                guard let n = map[key]?.number, n.isFinite, n >= 0, n <= 100_000 else { return nil }
                values.append(n)
            }
            return .ready(AyumiBridgeRect(x: values[0], y: values[1], width: values[2], height: values[3]))
        case "click":
            var label: String?
            switch map["label"] {
            case nil, .null?: label = nil
            case .string(let text)?:
                guard text.utf16.count <= 64 else { return nil }
                label = text
            default: return nil
            }
            var link: Int?
            switch map["link"] {
            case nil, .null?: link = nil
            case .number(let n)?:
                guard n.isFinite, n == n.rounded(.towardZero), n >= 0, n < Double(linkCount) else { return nil }
                link = Int(n)
            default: return nil
            }
            return .click(label: label, link: link)
        default:
            return nil
        }
    }

    static func hasUnsafeCharacter(_ url: String) -> Bool {
        url.utf16.contains { $0 <= 0x20 || $0 == 0x5C || ($0 >= 0x7F && $0 <= 0x9F) }
    }

    static func mayFollowLink(_ url: String, linkSchemes: [String], allowHttpLinks: Bool) -> Bool {
        let units = Array(url.utf16)
        guard units.count <= 2048, !hasUnsafeCharacter(url) else { return false }
        guard let colon = units.firstIndex(of: 0x3A), colon >= 1 else { return false }
        let schemeUnits = units[0..<colon]
        guard let first = schemeUnits.first, isLetter(first),
            schemeUnits.allSatisfy({ isLetter($0) || isDigit($0) || $0 == 0x2B || $0 == 0x2E || $0 == 0x2D })
        else { return false }
        let scheme = String(decoding: schemeUnits, as: UTF16.self).lowercased()
        if neverFollowed.contains(scheme) { return false }
        if scheme == "https" || scheme == "http" {
            if scheme == "http" && !allowHttpLinks { return false }
            let rest = Array(units[(colon + 1)...])
            guard rest.count >= 2, rest[0] == 0x2F, rest[1] == 0x2F else { return false }
            let authority = rest[2...].prefix { $0 != 0x2F && $0 != 0x3F && $0 != 0x23 }
            return !authority.isEmpty && !authority.contains(0x40)
        }
        if scheme == "mailto" || scheme == "tel" { return true }
        if neverListed.contains(scheme) { return false }
        return linkSchemes.contains { $0.lowercased() == scheme }
    }

    // MARK: sessions and transport (§4.6, §14.2, CL-07)

    static func startsSession(lastEventAtMs: Int64?, nowMs: Int64, eventType: String) -> Bool {
        if neverStartsSession.contains(eventType) { return false }
        guard let last = lastEventAtMs else { return true }
        return nowMs - last >= sessionTimeoutMs
    }

    static func buildBatch(_ queue: [AyumiBatchItem], nowMs: Int64) -> (expired: [Int], take: Int) {
        var expired: [Int] = []
        var alive: [AyumiBatchItem] = []
        for (index, entry) in queue.enumerated() {
            if nowMs - entry.createdAtMs > weekMs { expired.append(index) } else { alive.append(entry) }
        }
        var take = 0
        var bytes = 0
        for entry in alive {
            if take == batchEvents { break }
            if take > 0 && (entry.visitorId != alive[0].visitorId || bytes + entry.bytes > batchBytes) { break }
            take += 1
            bytes += entry.bytes
        }
        return (expired, take)
    }

    static func isProtectedEvent(_ type: String) -> Bool {
        type == "user_link" || type == "push_open" || type.hasPrefix("campaign_")
    }

    static func overflowIndex(_ types: [String]) -> Int {
        types.firstIndex { !isProtectedEvent($0) } ?? 0
    }

    // MARK: push (§14.4, CL-17)

    static let pushRefreshMs: Int64 = 30 * 24 * 60 * 60 * 1000

    static func isPushTokenUnit(_ c: UInt16) -> Bool {
        isLetter(c) || isDigit(c) || c == 0x5F || c == 0x2E || c == 0x3A || c == 0x2D
    }

    static func pushTokenValid(_ value: Any?) -> Bool {
        guard let token = value as? String else { return false }
        return allUnits(token, count: 32...4096, isPushTokenUnit)
    }

    static func isBase64UrlUnit(_ c: UInt16) -> Bool { isLetter(c) || isDigit(c) || c == 0x5F || c == 0x2D }

    static func openTokenShape(_ value: Any?) -> Bool {
        guard let token = value as? String else { return false }
        let units = Array(token.utf16)
        guard units.count <= 1024, let dot = units.firstIndex(of: 0x2E), dot > 0, dot < units.count - 1 else {
            return false
        }
        return units[..<dot].allSatisfy(isBase64UrlUnit) && units[(dot + 1)...].allSatisfy(isBase64UrlUnit)
    }

    static func pushOpenData(_ data: [String: Any], linkSchemes: [String], allowHttpLinks: Bool)
        -> (record: Bool, link: String?)
    {
        guard openTokenShape(data["ayumi"]) else { return (false, nil) }
        guard let link = data["ayumi_link"] as? String,
            mayFollowLink(link, linkSchemes: linkSchemes, allowHttpLinks: allowHttpLinks)
        else { return (true, nil) }
        return (true, link)
    }

    static func pushTokenDigest(_ token: String) -> String {
        SHA256.hash(data: Data(token.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    static func pushRefreshDue(stored: AyumiPushRecord?, digest: String?, visitorId: String, nowMs: Int64) -> String {
        guard let digest else { return stored == nil ? "none" : "remove" }
        guard let stored, stored.digest == digest, stored.visitorId == visitorId else { return "register" }
        if nowMs < stored.atMs || nowMs - stored.atMs >= pushRefreshMs { return "register" }
        return "none"
    }

    static func classifyStatus(_ status: Int) -> String {
        if (200...299).contains(status) { return "remove" }
        if status == 408 || status == 429 || (500...599).contains(status) { return "retry" }
        return "drop"
    }

    // MARK: configuration and device (§4.2, CL-11)

    static func validateEndpoint(_ url: URL) -> URL? {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
            let scheme = parts.scheme?.lowercased(), let host = parts.host, !host.isEmpty,
            parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil
        else { return nil }
        if scheme == "https" { return url }
        if scheme == "http" && isLoopbackHost(host) { return url }
        return nil
    }

    static func isLoopbackHost(_ host: String) -> Bool {
        let lower = host.lowercased()
        if lower == "localhost" || lower == "::1" || lower == "[::1]" { return true }
        let parts = lower.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4, parts[0] == "127" else { return false }
        return parts.allSatisfy { part in
            guard let n = Int(part), (0...255).contains(n) else { return false }
            return String(n) == part
        }
    }

    static func endpointURL(_ base: URL, _ path: String) -> URL? {
        guard var parts = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
        var prefix = parts.percentEncodedPath
        while prefix.hasSuffix("/") { prefix.removeLast() }
        parts.percentEncodedPath = prefix + path
        return parts.url
    }

    static func validClientKey(_ key: String) -> Bool {
        let count = key.utf16.count
        return count >= 1 && count <= 256 && !hasControl(key) && !key.utf16.contains(0x20)
    }

    static func validLocale(_ value: String?) -> String? {
        guard let value, allUnits(value, count: 1...35, { isLetter($0) || isDigit($0) || $0 == 0x2D }) else {
            return nil
        }
        return value
    }

    static func validTimezone(_ value: String?) -> String? {
        guard let value,
            allUnits(value, count: 1...64, { isLetter($0) || isDigit($0) || [0x5F, 0x2B, 0x2F, 0x2D].contains($0) })
        else { return nil }
        return value
    }

    static func validShortText(_ value: String?) -> String? {
        guard let value, (1...32).contains(value.utf16.count), !hasControl(value) else { return nil }
        return value
    }

    static func device(locale: String?, timezone: String?, appVersion: String?, osVersion: String?, tablet: Bool)
        -> [String: AyumiJSON]
    {
        var device: [String: AyumiJSON] = ["deviceType": .string(tablet ? "tablet" : "mobile")]
        if let value = validLocale(locale) { device["locale"] = .string(value) }
        if let value = validTimezone(timezone) { device["timezone"] = .string(value) }
        if let value = validShortText(appVersion) { device["appVersion"] = .string(value) }
        if let value = validShortText(osVersion) { device["osVersion"] = .string(value) }
        return device
    }

    // MARK: randomness

    static func uniform(_ upperBound: UInt64, _ random: () -> UInt64) -> UInt64 {
        let limit = UInt64.max - UInt64.max % upperBound
        while true {
            let value = random()
            if value < limit { return value % upperBound }
        }
    }

    static func unitInterval(_ random: () -> UInt64) -> Double { Double(random() >> 11) * 0x1p-53 }

    static func uuid(_ random: () -> UInt64) -> String {
        var bytes: [UInt8] = []
        for _ in 0..<2 {
            let value = random()
            for shift in stride(from: 56, through: 0, by: -8) { bytes.append(UInt8(truncatingIfNeeded: value >> UInt64(shift))) }
        }
        bytes[6] = (bytes[6] & 0x0F) | 0x40
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        let hex = bytes.map { byte -> String in
            let text = String(byte, radix: 16)
            return text.count == 1 ? "0" + text : text
        }.joined()
        let chars = Array(hex)
        return [chars[0..<8], chars[8..<12], chars[12..<16], chars[16..<20], chars[20..<32]]
            .map { String($0) }.joined(separator: "-")
    }

    static func previewCode(_ random: () -> UInt64) -> String {
        let units = (0..<10).map { _ in codeAlphabet[Int(uniform(UInt64(codeAlphabet.count), random))] }
        return String(decoding: units, as: UTF16.self)
    }

    // MARK: surface geometry (§8.6)

    static func clamp(_ rect: AyumiBridgeRect, toWidth width: Double, height: Double) -> AyumiBridgeRect {
        let left = min(rect.x, width)
        let top = min(rect.y, height)
        let right = min(rect.x + rect.width, width)
        let bottom = min(rect.y + rect.height, height)
        return AyumiBridgeRect(x: left, y: top, width: max(0, right - left), height: max(0, bottom - top))
    }
}

// MARK: - Seams (platform services, replaced by fakes in tests)

protocol AyumiCancellable: AnyObject {
    func cancel()
}

protocol AyumiStore: AnyObject {
    func load() -> Bool
    func read(_ key: String) -> String?
    func write(_ key: String, _ value: String) -> Bool
    func remove(_ key: String)
}

struct AyumiResponse: Sendable {
    let status: Int
    let retryAfter: String?
    let body: String?
}

protocol AyumiTransport: AnyObject {
    func post(_ url: URL, body: String, completion: @escaping (AyumiResponse?) -> Void)
}

struct AyumiSurfaceRequest {
    let document: String
    let modal: Bool
    let dismissOnBackdrop: Bool
}

struct AyumiSurfaceCallbacks {
    let bridge: (String) -> Void
    let failed: (String) -> Void
    let backdrop: () -> Void
}

protocol AyumiSurface: AnyObject {
    func show(_ rect: AyumiBridgeRect)
    func dispose()
}

struct AyumiEnvironment {
    let store: AyumiStore
    let transport: AyumiTransport
    let schedule: (_ delayMs: Int, _ action: @escaping () -> Void) -> AyumiCancellable
    let now: () -> Int64
    let random: () -> UInt64
    let surfaces: (AyumiSurfaceRequest, AyumiSurfaceCallbacks) -> AyumiSurface?
    let execute: (@escaping () -> Void) -> Void
    let log: (String) -> Void
    let openLink: (URL) -> Void
}

struct AyumiNavigationGuard {
    private var open = true

    mutating func decide(isMainFrame: Bool, url: URL?) -> Bool {
        let first = open
        open = false
        return first && isMainFrame && url?.absoluteString == "about:blank"
    }

    mutating func close() { open = false }
}

// MARK: - Engine

enum AyumiKeys {
    static let visitor = "ayumi.v"
    static let session = "ayumi.s"
    static let consent = "ayumi.c"
    static let queue = "ayumi.q"
    static let leave = "ayumi.l"
    static let push = "ayumi.push"
    static let pushRemoval = "ayumi.pr"
}

final class AyumiSession {
    let id: String
    var last: Int64

    init(id: String, last: Int64) {
        self.id = id
        self.last = last
    }
}

struct AyumiQueueEntry {
    let visitorId: String
    let createdAtMs: Int64
    let event: [String: AyumiJSON]
    let stored: String
    let units: Int
    let bytes: Int

    init(visitorId: String, createdAtMs: Int64, event: [String: AyumiJSON]) {
        self.visitorId = visitorId
        self.createdAtMs = createdAtMs
        self.event = event
        stored = AyumiJSON.object(["v": .string(visitorId), "t": .number(Double(createdAtMs)), "e": .object(event)])
            .encoded()
        units = stored.utf16.count
        bytes = AyumiJSON.object(event).encoded().utf8.count
    }

    var id: String { event["id"]?.string ?? "" }
    var type: String { event["type"]?.string ?? "" }

    static func parse(_ input: AyumiJSON?) -> AyumiQueueEntry? {
        guard let map = input?.objectValue, let visitorId = map["v"]?.string, AyumiRules.validClientId(visitorId),
            let created = map["t"]?.number, created == created.rounded(.towardZero), created >= 0,
            created <= AyumiRules.maxSafeInteger, let event = map["e"]?.objectValue,
            let id = event["id"]?.string, AyumiRules.validClientId(id),
            let sessionId = event["sessionId"]?.string, AyumiRules.validClientId(sessionId),
            let type = event["type"]?.string, AyumiRules.eventTypes.contains(type),
            event["timestamp"]?.string != nil
        else { return nil }
        return AyumiQueueEntry(visitorId: visitorId, createdAtMs: Int64(created), event: event)
    }
}

enum AyumiTransportState {
    case idle, sending, backoff
}

final class AyumiDecision {
    let locationSeq: Int
    var deadline: AyumiCancellable?

    init(locationSeq: Int) { self.locationSeq = locationSeq }
}

final class AyumiFlight {
    let ids: Set<String>
    let decision: AyumiDecision?
    let generation: Int
    let visitorId: String

    init(ids: Set<String>, decision: AyumiDecision?, generation: Int, visitorId: String) {
        self.ids = ids
        self.decision = decision
        self.generation = generation
        self.visitorId = visitorId
    }
}

struct AyumiTrigger {
    let type: String
    var dwellMs: Int64 = 0
    var name: String?
    var conditions: [AyumiCondition] = []
}

struct AyumiMessage {
    let campaignId: String
    let variantId: String?
    let token: String
    let exclusive: Bool
    let trigger: AyumiTrigger
    let position: String?
    let modal: Bool
    let dismissOnBackdrop: Bool
    let document: String?
    let links: [String]
    let system: Bool
}

final class AyumiArmed {
    let message: AyumiMessage
    var dwellTimer: AyumiCancellable?

    init(_ message: AyumiMessage) { self.message = message }
}

final class AyumiLocation {
    var seq: Int
    let name: String
    let leaveId: String
    let sessionId: String
    let visitorId: String
    var dwellMs: Int64 = 0
    var resumedAtMs: Int64?
    var decisionWanted = false
    var gate = AyumiGate()
    var armed: [AyumiArmed] = []
    var recent: [(name: String, properties: [String: AyumiJSON])] = []

    init(seq: Int, name: String, leaveId: String, sessionId: String, visitorId: String) {
        self.seq = seq
        self.name = name
        self.leaveId = leaveId
        self.sessionId = sessionId
        self.visitorId = visitorId
    }

    func dwell(_ now: Int64) -> Int64 {
        let running = resumedAtMs.map { max(0, now - $0) } ?? 0
        return min(AyumiRules.maxDwellMs, dwellMs + running)
    }

    func pause(_ now: Int64) {
        dwellMs = dwell(now)
        resumedAtMs = nil
    }

    func resume(_ now: Int64) {
        if resumedAtMs == nil { resumedAtMs = now }
    }
}

final class AyumiPresented {
    let location: AyumiLocation
    let message: AyumiMessage
    var surface: AyumiSurface?
    var readyTimer: AyumiCancellable?
    var ready = false
    var closed = false

    init(location: AyumiLocation, message: AyumiMessage) {
        self.location = location
        self.message = message
    }
}

final class AyumiEngine {
    static let clientVersion = "1.0.0"
    static let platform = "ios"
    static let maxResponseMessages = 12
    static let maxDocumentBytes = 163_840
    static let maxStoredUnits = AyumiRules.queueUnits * 2
    static let positions: Set<String> = ["center", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right"]

    let config: AyumiConfig
    let env: AyumiEnvironment
    let endpoint: URL

    private(set) var consent = "unset"
    private(set) var visitorId: String?
    private(set) var session: AyumiSession?
    private(set) var queue: [AyumiQueueEntry] = []
    private var queueUnits = 0
    private(set) var leave: AyumiQueueEntry?
    private(set) var isForeground = true
    private(set) var location: AyumiLocation?
    private(set) var screenName: String?
    private var locationCounter = 0
    private var generation = 0
    private(set) var pending: AyumiDecision?
    private var flight: AyumiFlight?
    private(set) var state = AyumiTransportState.idle
    private(set) var failures = 0
    private var flushRequested = false
    private var deliveryHeld = false
    private var flushHeld = false
    private var flushTimer: AyumiCancellable?
    private var backoffTimer: AyumiCancellable?
    private var persistTimer: AyumiCancellable?
    private(set) var previewCode: String?
    private(set) var presented: [AyumiPresented] = []
    private var device: [String: AyumiJSON] = [:]
    private(set) var pushToken: String?
    private var pushKnown = false
    private(set) var pushHalted = false
    private var pushAckedVisitor: String?
    private var pushInFlight = false
    private var pushFailures = 0
    private var pushTimer: AyumiCancellable?

    private init(config: AyumiConfig, env: AyumiEnvironment, endpoint: URL) {
        self.config = config
        self.env = env
        self.endpoint = endpoint
    }

    static func make(config: AyumiConfig, environment: AyumiEnvironment) -> AyumiEngine? {
        guard let endpoint = AyumiRules.validateEndpoint(config.endpoint), AyumiRules.validClientKey(config.clientKey)
        else {
            if config.debug { environment.log("Ayumi: inactive, the endpoint or the client key is invalid") }
            return nil
        }
        return AyumiEngine(config: config, env: environment, endpoint: endpoint)
    }

    var allowed: Bool { consent == "granted" || (consent == "unset" && !config.requireConsent) }

    private var now: Int64 { env.now() }

    func debug(_ message: String) {
        if config.debug { env.log("Ayumi: \(message)") }
    }

    // MARK: start-up

    func boot(device: [String: AyumiJSON], foreground: Bool) -> Bool {
        guard env.store.load() else {
            debug("inactive, the storage is not available")
            return false
        }
        self.device = device
        isForeground = foreground
        let stored = env.store.read(AyumiKeys.consent)
        consent = stored == "granted" || stored == "denied" ? stored ?? "unset" : "unset"
        if !allowed {
            purgePersistedState()
            keepPushRemoval()
            if !deliveryHeld { pushCheck() }
            return true
        }
        loadState()
        if let leave {
            self.leave = nil
            env.store.remove(AyumiKeys.leave)
            enqueue(leave)
        }
        if isForeground && config.autoLifecycle { recordStartingSession("app_foreground", [:]) }
        if !deliveryHeld { pushCheck() }
        return true
    }

    private func loadState() {
        if let visitor = env.store.read(AyumiKeys.visitor), AyumiRules.validClientId(visitor) {
            visitorId = visitor
        } else {
            newVisitor()
        }
        session = Self.parseSession(env.store.read(AyumiKeys.session))
        queue.removeAll()
        queueUnits = 0
        if case .array(let items)? = AyumiJSON.parse(env.store.read(AyumiKeys.queue), maxUnits: Self.maxStoredUnits) {
            for item in items {
                guard let entry = AyumiQueueEntry.parse(item) else { continue }
                queue.append(entry)
                queueUnits += entry.units
            }
        }
        enforceBounds()
        leave = AyumiQueueEntry.parse(AyumiJSON.parse(env.store.read(AyumiKeys.leave), maxUnits: Self.maxStoredUnits))
    }

    static func parseSession(_ text: String?) -> AyumiSession? {
        guard let map = AyumiJSON.parse(text, maxUnits: 4096)?.objectValue, let id = map["id"]?.string,
            AyumiRules.validClientId(id), let last = map["last"]?.number, last == last.rounded(.towardZero), last >= 0,
            last <= AyumiRules.maxSafeInteger
        else { return nil }
        return AyumiSession(id: id, last: Int64(last))
    }

    private func purgePersistedState() {
        for key in [AyumiKeys.visitor, AyumiKeys.session, AyumiKeys.queue, AyumiKeys.leave] { env.store.remove(key) }
    }

    // MARK: public commands

    func record(_ name: String, _ properties: [String: AyumiJSON]) {
        guard AyumiRules.validateEventName(name) else {
            debug("event dropped: invalid name")
            return
        }
        guard let valid = AyumiRules.validateProperties(.object(properties)) else {
            debug("event dropped: invalid properties")
            return
        }
        guard allowed else { return }
        var fields: [String: AyumiJSON] = ["name": .string(name)]
        if !valid.isEmpty { fields["properties"] = .object(valid) }
        recordStartingSession("custom", fields)
        guard let location else { return }
        location.recent.append((name, valid))
        if location.recent.count > 20 { location.recent.removeFirst() }
        if isForeground { fireEventTriggers(location, name: name, properties: valid) }
    }

    func setUser(_ userId: String, _ proof: String?, _ profile: [String: AyumiJSON]) {
        guard let id = AyumiRules.validateUserId(userId) else {
            debug("user dropped: invalid user id")
            return
        }
        if let proof, !AyumiRules.validProof(proof) {
            debug("user dropped: invalid proof")
            return
        }
        guard let validProfile = AyumiRules.validateProfile(.object(profile)) else {
            debug("user dropped: invalid profile")
            return
        }
        guard allowed else { return }
        var fields: [String: AyumiJSON] = ["userId": .string(id)]
        if let proof { fields["proof"] = .string(proof) }
        if !validProfile.isEmpty { fields["profile"] = .object(validProfile) }
        recordStartingSession("user_link", fields)
    }

    func setProfile(_ profile: [String: AyumiJSON]) {
        guard let valid = AyumiRules.validateProfile(.object(profile)), !valid.isEmpty else {
            debug("profile dropped: invalid or empty")
            return
        }
        guard allowed else { return }
        recordStartingSession("profile_set", ["profile": .object(valid)])
    }

    func screen(_ name: String) {
        guard name != screenName else { return }
        screenName = name
        guard allowed else { return }
        let now = self.now
        let timedOut = AyumiRules.startsSession(lastEventAtMs: session?.last, nowMs: now, eventType: "screen_view")
        endLocation(now, emitLeave: true, closeReason: "navigation")
        if timedOut { beginSession(now) }
        startLocation(name, now)
    }

    func reset() {
        generation += 1
        removeAllMessages()
        clearPending()
        guard allowed else { return }
        let now = self.now
        endLocation(now, emitLeave: true, closeReason: nil)
        clearLeave()
        newVisitor()
        session = nil
        env.store.remove(AyumiKeys.session)
        if let screenName { startLocation(screenName, now) }
        debug("reset")
    }

    func optOut() {
        consent = "denied"
        _ = env.store.write(AyumiKeys.consent, "denied")
        generation += 1
        removeAllMessages()
        clearPending()
        location = nil
        for timer in [flushTimer, persistTimer, backoffTimer] { timer?.cancel() }
        flushTimer = nil
        persistTimer = nil
        backoffTimer = nil
        if state == .backoff { state = .idle }
        failures = 0
        flushRequested = false
        flushHeld = false
        queue.removeAll()
        queueUnits = 0
        session = nil
        visitorId = nil
        leave = nil
        previewCode = nil
        purgePersistedState()
        pushTimer?.cancel()
        pushTimer = nil
        pushFailures = 0
        keepPushRemoval()
        pushCheck()
        debug("opted out")
    }

    func optIn() {
        let wasAllowed = allowed
        consent = "granted"
        _ = env.store.write(AyumiKeys.consent, "granted")
        guard !wasAllowed else { return }
        loadState()
        if let screenName { startLocation(screenName, now) }
        debug("opted in")
    }

    func flush() { requestFlush() }

    func preview(_ on: Bool) {
        if on {
            guard previewCode == nil else { return }
            if !allowed { env.log("Ayumi: preview mode needs consent; no request is made") }
            previewCode = AyumiRules.previewCode(env.random)
        } else {
            guard previewCode != nil else { return }
            previewCode = nil
        }
        refreshLocation()
    }

    // MARK: lifecycle (§14.4)

    func background() {
        guard isForeground else { return }
        isForeground = false
        guard allowed else { return }
        let now = self.now
        if config.autoLifecycle, let session { append("app_background", [:], now, sessionId: session.id) }
        if let location {
            location.pause(now)
            cancelDwellTimers(location)
            let entry = leaveEntry(location, now)
            leave = entry
            _ = env.store.write(AyumiKeys.leave, entry.stored)
        }
        persistQueueNow()
        requestFlush()
    }

    func foreground() {
        guard !isForeground else { return }
        isForeground = true
        guard allowed else { return }
        let now = self.now
        let timedOut = AyumiRules.startsSession(lastEventAtMs: session?.last, nowMs: now, eventType: "app_foreground")
        if !timedOut {
            clearLeave()
            if config.autoLifecycle { append("app_foreground", [:], now) }
            if let location {
                location.resume(now)
                if location.decisionWanted { makePending(location) }
                evaluateArmed(location, arrival: false)
            } else if let screenName {
                startLocation(screenName, now)
            }
            persistQueueNow()
            return
        }
        let current = location
        if let leave {
            self.leave = nil
            env.store.remove(AyumiKeys.leave)
            enqueue(leave)
        } else if let current {
            appendLeave(current, now)
        }
        if let current {
            closeMessages(current, reason: "navigation")
            disarm(current)
            clearPending(for: current)
            location = nil
        }
        beginSession(now)
        if config.autoLifecycle { append("app_foreground", [:], now) }
        if let screenName { startLocation(screenName, now) }
        persistQueueNow()
    }

    // MARK: sessions and locations (§4.6)

    private func recordStartingSession(_ type: String, _ fields: [String: AyumiJSON]) {
        let now = self.now
        if AyumiRules.startsSession(lastEventAtMs: session?.last, nowMs: now, eventType: type) {
            if let current = location, session != nil {
                endLocation(now, emitLeave: true, closeReason: "navigation")
                beginSession(now)
                startLocation(current.name, now)
            } else {
                beginSession(now)
            }
        }
        append(type, fields, now)
    }

    private func beginSession(_ now: Int64) {
        session = AyumiSession(id: AyumiRules.uuid(env.random), last: now)
        append("session_start", [:], now)
        writeSession()
    }

    private func writeSession() {
        guard let session, allowed else { return }
        let text = AyumiJSON.object(["id": .string(session.id), "last": .number(Double(session.last))]).encoded()
        _ = env.store.write(AyumiKeys.session, text)
    }

    private func startLocation(_ name: String, _ now: Int64) {
        if AyumiRules.startsSession(lastEventAtMs: session?.last, nowMs: now, eventType: "screen_view") {
            beginSession(now)
        }
        guard let session, let visitorId else { return }
        locationCounter += 1
        let started = AyumiLocation(
            seq: locationCounter, name: name, leaveId: AyumiRules.uuid(env.random), sessionId: session.id,
            visitorId: visitorId)
        location = started
        append("screen_view", ["screen": .object(["name": .string(name)])], now)
        if isForeground {
            started.resume(now)
            makePending(started)
        } else {
            started.decisionWanted = true
        }
    }

    private func endLocation(_ now: Int64, emitLeave: Bool, closeReason: String?) {
        guard let current = location else { return }
        if leave?.id == current.leaveId { clearLeave() }
        if emitLeave { appendLeave(current, now) }
        if let closeReason {
            closeMessages(current, reason: closeReason)
        } else {
            removeAllMessages()
        }
        disarm(current)
        clearPending(for: current)
        location = nil
    }

    private func appendLeave(_ current: AyumiLocation, _ now: Int64) {
        append(
            "screen_leave",
            ["screen": .object(["name": .string(current.name)]), "dwellMs": .number(Double(current.dwell(now)))],
            now, sessionId: current.sessionId, visitorId: current.visitorId, id: current.leaveId)
    }

    private func refreshLocation() {
        removeAllMessages()
        guard let current = location else { return }
        disarm(current)
        clearPending(for: current)
        locationCounter += 1
        current.seq = locationCounter
        current.gate = AyumiGate()
        if isForeground {
            makePending(current)
        } else {
            current.decisionWanted = true
        }
    }

    private func leaveEntry(_ current: AyumiLocation, _ now: Int64) -> AyumiQueueEntry {
        let event: [String: AyumiJSON] = [
            "id": .string(current.leaveId),
            "timestamp": .string(AyumiRules.formatTimestamp(now)),
            "sessionId": .string(current.sessionId),
            "type": .string("screen_leave"),
            "screen": .object(["name": .string(current.name)]),
            "dwellMs": .number(Double(current.dwell(now))),
        ]
        return AyumiQueueEntry(visitorId: current.visitorId, createdAtMs: now, event: event)
    }

    private func clearLeave() {
        guard leave != nil else { return }
        leave = nil
        env.store.remove(AyumiKeys.leave)
    }

    private func newVisitor() {
        let id = AyumiRules.uuid(env.random)
        visitorId = id
        _ = env.store.write(AyumiKeys.visitor, id)
    }

    // MARK: queue (CL-07)

    private func append(
        _ type: String, _ fields: [String: AyumiJSON], _ now: Int64, sessionId: String? = nil,
        visitorId: String? = nil, id: String? = nil
    ) {
        guard let sid = sessionId ?? session?.id, let vid = visitorId ?? self.visitorId else { return }
        var event = fields
        event["id"] = .string(id ?? AyumiRules.uuid(env.random))
        event["timestamp"] = .string(AyumiRules.formatTimestamp(now))
        event["sessionId"] = .string(sid)
        event["type"] = .string(type)
        session?.last = now
        enqueue(AyumiQueueEntry(visitorId: vid, createdAtMs: now, event: event))
    }

    private func enqueue(_ entry: AyumiQueueEntry) {
        queue.append(entry)
        queueUnits += entry.units
        enforceBounds()
        debug("queued \(entry.type)")
        schedulePersist()
        if AyumiRules.isProtectedEvent(entry.type) || queue.count >= AyumiRules.batchEvents {
            requestFlush()
        } else if flushTimer == nil {
            flushTimer = env.schedule(5000) { [weak self] in
                self?.flushTimer = nil
                self?.requestFlush()
            }
        }
    }

    private func enforceBounds() {
        while !queue.isEmpty
            && (queue.count > AyumiRules.queueEvents || queueUnits + queue.count + 1 > AyumiRules.queueUnits)
        {
            evictOne()
        }
    }

    private func evictOne() {
        let index = AyumiRules.overflowIndex(queue.map(\.type))
        queueUnits -= queue.remove(at: index).units
    }

    private func removeIds(_ ids: Set<String>) {
        queue.removeAll { entry in
            guard ids.contains(entry.id) else { return false }
            queueUnits -= entry.units
            return true
        }
        schedulePersist()
    }

    private func schedulePersist() {
        guard persistTimer == nil else { return }
        persistTimer = env.schedule(1000) { [weak self] in
            self?.persistTimer = nil
            self?.persistQueueNow()
        }
    }

    private func persistQueueNow() {
        persistTimer?.cancel()
        persistTimer = nil
        guard allowed else { return }
        writeSession()
        writeQueue()
    }

    private func serializedQueue() -> String { "[" + queue.map(\.stored).joined(separator: ",") + "]" }

    private func writeQueue() {
        if env.store.write(AyumiKeys.queue, serializedQueue()) { return }
        guard let newest = queue.last else { return }
        evictOne()
        if env.store.write(AyumiKeys.queue, serializedQueue()) { return }
        if let index = queue.lastIndex(where: { $0.id == newest.id }) {
            queueUnits -= queue.remove(at: index).units
        }
        debug("event dropped: the queue could not be stored")
    }

    // MARK: delivery (§14.2)

    func holdDelivery() { deliveryHeld = true }

    func releaseDelivery() {
        deliveryHeld = false
        pushCheck()
        guard flushHeld else { return }
        flushHeld = false
        requestFlush()
    }

    private func requestFlush() {
        guard allowed else { return }
        if deliveryHeld {
            flushHeld = true
            return
        }
        switch state {
        case .idle: send()
        case .sending: flushRequested = true
        case .backoff: break
        }
    }

    private func send() {
        guard state == .idle, allowed else { return }
        let now = self.now
        let batch = AyumiRules.buildBatch(
            queue.map { AyumiBatchItem(visitorId: $0.visitorId, createdAtMs: $0.createdAtMs, bytes: $0.bytes) },
            nowMs: now)
        if !batch.expired.isEmpty {
            for index in batch.expired.reversed() { queueUnits -= queue.remove(at: index).units }
            schedulePersist()
        }
        let decision = pending
        if queue.isEmpty && decision == nil { return }
        let events = Array(queue.prefix(batch.take))
        guard let batchVisitor = events.first?.visitorId ?? visitorId else { return }
        var decide = false
        if let decision, let location, location.seq == decision.locationSeq, session != nil {
            decide = events.isEmpty || (batch.take == queue.count && batchVisitor == visitorId)
        }
        if events.isEmpty && !decide { return }
        var envelope: [String: AyumiJSON] = [
            "clientKey": .string(config.clientKey),
            "visitorId": .string(batchVisitor),
            "platform": .string(Self.platform),
            "clientVersion": .string(Self.clientVersion),
            "clientTime": .string(AyumiRules.formatTimestamp(now)),
            "events": .array(events.map { .object($0.event) }),
        ]
        if !device.isEmpty { envelope["device"] = .object(device) }
        if decide, let session, let location {
            envelope["sessionId"] = .string(session.id)
            envelope["location"] = .object(["kind": .string("screen"), "screen": .object(["name": .string(location.name)])])
            if let previewCode { envelope["previewCode"] = .string(previewCode) }
        }
        let path = decide ? "/v1/decide" : "/v1/events"
        guard let url = AyumiRules.endpointURL(endpoint, path) else { return }
        let current = AyumiFlight(
            ids: Set(events.map(\.id)), decision: decide ? decision : nil, generation: generation,
            visitorId: batchVisitor)
        flight = current
        state = .sending
        debug("request \(path) with \(events.count) event(s)")
        let execute = env.execute
        env.transport.post(url, body: AyumiJSON.object(envelope).encoded()) { [weak self] response in
            execute { self?.onResponse(current, response) }
        }
    }

    private func onResponse(_ answered: AyumiFlight, _ response: AyumiResponse?) {
        guard answered === flight else { return }
        flight = nil
        state = .idle
        let outcome = response.map { AyumiRules.classifyStatus($0.status) } ?? "retry"
        debug("response \(response.map { String($0.status) } ?? "network error") (\(outcome))")
        if outcome == "retry" {
            failures += 1
            let delay = AyumiRules.backoffDelayMs(
                failures: failures, retryAfter: response?.retryAfter, random: AyumiRules.unitInterval(env.random))
            guard allowed else { return }
            state = .backoff
            backoffTimer = env.schedule(delay) { [weak self] in
                guard let self else { return }
                self.backoffTimer = nil
                self.state = .idle
                self.send()
            }
            return
        }
        removeIds(answered.ids)
        failures = 0
        if outcome == "remove" && !answered.ids.isEmpty { pushAckedVisitor = answered.visitorId }
        if let decision = answered.decision, decision === pending {
            clearPending()
            if outcome == "remove", answered.generation == generation, let location,
                location.seq == decision.locationSeq
            {
                applyDecision(location, response?.body)
            }
        }
        if flushRequested || queue.count >= AyumiRules.batchEvents || pending != nil {
            flushRequested = false
            send()
        }
        pushCheck()
    }

    // MARK: push registration (§14.4, CL-17)

    func setPushToken(_ token: String?) {
        if let token, !AyumiRules.pushTokenValid(token) {
            debug("push token ignored: invalid")
            return
        }
        pushToken = token
        pushKnown = true
        pushCheck()
    }

    func pushOpened(_ token: String) {
        guard allowed else { return }
        recordStartingSession("push_open", ["token": .string(token)])
    }

    func storedPush() -> AyumiPushRecord? {
        guard let map = AyumiJSON.parse(env.store.read(AyumiKeys.push), maxUnits: 4096)?.objectValue,
            let digest = map["d"]?.string, digest.utf16.count == 16, let visitor = map["v"]?.string,
            AyumiRules.validClientId(visitor), let at = map["t"]?.number, at == at.rounded(.towardZero), at >= 0,
            at <= AyumiRules.maxSafeInteger
        else { return nil }
        return AyumiPushRecord(digest: digest, visitorId: visitor, atMs: Int64(at))
    }

    func pendingRemoval() -> String? {
        guard env.store.read(AyumiKeys.pushRemoval) != nil else { return nil }
        guard let map = AyumiJSON.parse(env.store.read(AyumiKeys.pushRemoval), maxUnits: 4096)?.objectValue,
            let visitor = map["v"]?.string, AyumiRules.validClientId(visitor), let at = map["t"]?.number,
            at == at.rounded(.towardZero), at >= 0, at <= AyumiRules.maxSafeInteger
        else {
            env.store.remove(AyumiKeys.pushRemoval)
            return nil
        }
        if now - Int64(at) > AyumiRules.weekMs {
            env.store.remove(AyumiKeys.pushRemoval)
            debug("push removal dropped after 7 days")
            return nil
        }
        return visitor
    }

    private func writePushRemoval(_ visitorId: String) {
        let text = AyumiJSON.object([
            "v": .string(visitorId), "p": .string(Self.platform), "t": .number(Double(now)),
        ]).encoded()
        _ = env.store.write(AyumiKeys.pushRemoval, text)
    }

    private func keepPushRemoval() {
        if let stored = storedPush() { writePushRemoval(stored.visitorId) }
        env.store.remove(AyumiKeys.push)
    }

    private func pushCheck() {
        guard !pushInFlight, pushTimer == nil else { return }
        if let visitor = pendingRemoval() {
            sendPush(.removal(visitorId: visitor))
            return
        }
        guard allowed, pushKnown, !pushHalted, state == .idle, flight == nil, let visitorId,
            pushAckedVisitor == visitorId
        else { return }
        let stored = storedPush()
        let digest = pushToken.map(AyumiRules.pushTokenDigest)
        switch AyumiRules.pushRefreshDue(stored: stored, digest: digest, visitorId: visitorId, nowMs: now) {
        case "register":
            guard let token = pushToken, let digest else { return }
            sendPush(.register(token: token, digest: digest, visitorId: visitorId))
        case "remove":
            guard let stored else { return }
            sendPush(.remove(visitorId: stored.visitorId))
        default:
            return
        }
    }

    private func sendPush(_ request: AyumiPushRequest) {
        guard let url = AyumiRules.endpointURL(endpoint, "/v1/push/devices") else { return }
        var token = AyumiJSON.null
        if case .register(let value, _, _) = request { token = .string(value) }
        let body = AyumiJSON.object([
            "clientKey": .string(config.clientKey), "visitorId": .string(request.visitorId),
            "platform": .string(Self.platform), "token": token,
        ]).encoded()
        pushInFlight = true
        debug(token.isNull ? "push removal request" : "push registration request")
        let execute = env.execute
        env.transport.post(url, body: body) { [weak self] response in
            execute { self?.onPushResponse(request, response) }
        }
    }

    private func onPushResponse(_ request: AyumiPushRequest, _ response: AyumiResponse?) {
        pushInFlight = false
        let outcome = response.map { AyumiRules.classifyStatus($0.status) } ?? "retry"
        debug("push response \(response.map { String($0.status) } ?? "network error") (\(outcome))")
        if outcome == "retry" {
            pushFailures += 1
            let delay = AyumiRules.backoffDelayMs(
                failures: pushFailures, retryAfter: response?.retryAfter, random: AyumiRules.unitInterval(env.random))
            pushTimer = env.schedule(delay) { [weak self] in
                self?.pushTimer = nil
                self?.pushCheck()
            }
            return
        }
        pushFailures = 0
        switch request {
        case .removal:
            env.store.remove(AyumiKeys.pushRemoval)
        case .register(_, let digest, let visitor):
            if outcome != "remove" {
                haltPush(response?.status ?? 0)
            } else if allowed {
                let text = AyumiJSON.object([
                    "d": .string(digest), "v": .string(visitor), "t": .number(Double(now)),
                ]).encoded()
                _ = env.store.write(AyumiKeys.push, text)
            } else {
                writePushRemoval(visitor)
            }
        case .remove:
            if outcome == "remove" { env.store.remove(AyumiKeys.push) } else { haltPush(response?.status ?? 0) }
        }
        pushCheck()
    }

    private func haltPush(_ status: Int) {
        pushHalted = true
        switch status {
        case 404: debug("push is not configured; registration stops for this run")
        case 409: debug("push registration waits for the next start")
        default: debug("push registration dropped")
        }
    }

    private func makePending(_ current: AyumiLocation) {
        clearPending()
        let decision = AyumiDecision(locationSeq: current.seq)
        decision.deadline = env.schedule(30000) { [weak self, weak decision] in
            guard let self, let decision, decision === self.pending else { return }
            self.pending = nil
            self.debug("decision expired without an answer")
        }
        pending = decision
        current.decisionWanted = false
        requestFlush()
    }

    private func clearPending() {
        pending?.deadline?.cancel()
        pending = nil
    }

    private func clearPending(for current: AyumiLocation) {
        if pending?.locationSeq == current.seq { clearPending() }
    }

    // MARK: decisions and triggers (§9.3)

    private func applyDecision(_ current: AyumiLocation, _ body: String?) {
        let messages = Self.parseMessages(body)
        debug("decision with \(messages.count) message(s)")
        disarm(current)
        current.armed.append(contentsOf: messages.map(AyumiArmed.init))
        evaluateArmed(current, arrival: true)
    }

    static func parseMessages(_ body: String?) -> [AyumiMessage] {
        guard let map = AyumiJSON.parse(body, maxUnits: 1_048_576)?.objectValue,
            case .array(let list)? = map["messages"]
        else { return [] }
        return list.prefix(maxResponseMessages).compactMap(parseMessage)
    }

    static func parseMessage(_ item: AyumiJSON) -> AyumiMessage? {
        guard let map = item.objectValue, let campaignId = map["campaignId"]?.string,
            AyumiRules.validOpaqueId(campaignId)
        else { return nil }
        var system = false
        switch map["system"] {
        case nil, .null?: system = false
        case .string("pairing")?, .string("preview")?: system = true
        default: return nil
        }
        let coexistence = map["coexistence"]?.string
        guard coexistence == "exclusive" || coexistence == "parallel",
            let trigger = parseTrigger(map["trigger"])
        else { return nil }
        let token = map["token"]?.string ?? ""
        var variantId: String?
        if !system {
            guard AyumiRules.validToken(token) else { return nil }
            switch map["variantId"] {
            case nil, .null?: variantId = nil
            case .string(let id)? where AyumiRules.validOpaqueId(id): variantId = id
            default: return nil
            }
            if variantId == nil {
                return AyumiMessage(
                    campaignId: campaignId, variantId: nil, token: token, exclusive: coexistence == "exclusive",
                    trigger: trigger, position: nil, modal: false, dismissOnBackdrop: false, document: nil, links: [],
                    system: false)
            }
        }
        guard let layout = map["layout"]?.objectValue, let content = map["content"]?.objectValue,
            let position = layout["position"]?.string, positions.contains(position),
            case .bool(let backdrop)? = layout["backdrop"], case .bool(let dismissOnBackdrop)? = layout["dismissOnBackdrop"],
            let document = content["document"]?.string, !document.isEmpty,
            document.utf16.count <= maxDocumentBytes, document.utf8.count <= maxDocumentBytes,
            case .array(let rawLinks)? = content["links"], rawLinks.count <= 1000
        else { return nil }
        var links: [String] = []
        for link in rawLinks {
            guard let text = link.string, text.utf16.count <= 4096 else { return nil }
            links.append(text)
        }
        return AyumiMessage(
            campaignId: campaignId, variantId: system ? nil : variantId, token: system ? "" : token,
            exclusive: !system && coexistence == "exclusive", trigger: system ? AyumiTrigger(type: "immediate") : trigger,
            position: position, modal: backdrop, dismissOnBackdrop: dismissOnBackdrop, document: document, links: links,
            system: system)
    }

    static func parseTrigger(_ input: AyumiJSON?) -> AyumiTrigger? {
        guard let map = input?.objectValue else { return nil }
        switch map["type"]?.string {
        case "immediate":
            return AyumiTrigger(type: "immediate")
        case "dwell":
            guard let seconds = map["seconds"]?.number, seconds == seconds.rounded(.towardZero), seconds >= 1,
                seconds <= 3600
            else { return nil }
            return AyumiTrigger(type: "dwell", dwellMs: Int64(seconds) * 1000)
        case "event":
            guard let name = map["name"]?.string, AyumiRules.validateEventName(name),
                let conditions = AyumiRules.parseConditions(map["conditions"])
            else { return nil }
            return AyumiTrigger(type: "event", name: name, conditions: conditions)
        default:
            return nil
        }
    }

    private func evaluateArmed(_ current: AyumiLocation, arrival: Bool) {
        guard isForeground else { return }
        let now = self.now
        for armed in current.armed {
            guard location === current else { return }
            guard current.armed.contains(where: { $0 === armed }) else { continue }
            let trigger = armed.message.trigger
            switch trigger.type {
            case "immediate":
                fire(current, armed)
            case "dwell":
                let remaining = trigger.dwellMs - current.dwell(now)
                if remaining <= 0 {
                    fire(current, armed)
                } else {
                    armed.dwellTimer?.cancel()
                    armed.dwellTimer = env.schedule(Int(remaining)) { [weak self, weak armed, weak current] in
                        guard let self, let current else { return }
                        armed?.dwellTimer = nil
                        self.evaluateArmed(current, arrival: false)
                    }
                }
            case "event":
                guard arrival else { break }
                let matched = current.recent.contains { recent in
                    recent.name == trigger.name && AyumiRules.evaluateConditions(trigger.conditions, recent.properties)
                }
                if matched { fire(current, armed) }
            default:
                break
            }
        }
    }

    private func fireEventTriggers(_ current: AyumiLocation, name: String, properties: [String: AyumiJSON]) {
        for armed in current.armed {
            guard location === current else { return }
            let trigger = armed.message.trigger
            guard trigger.type == "event", trigger.name == name, current.armed.contains(where: { $0 === armed })
            else { continue }
            if AyumiRules.evaluateConditions(trigger.conditions, properties) { fire(current, armed) }
        }
    }

    private func cancelDwellTimers(_ current: AyumiLocation) {
        for armed in current.armed {
            armed.dwellTimer?.cancel()
            armed.dwellTimer = nil
        }
    }

    private func disarm(_ current: AyumiLocation) {
        cancelDwellTimers(current)
        current.armed.removeAll()
    }

    private func fire(_ current: AyumiLocation, _ armed: AyumiArmed) {
        current.armed.removeAll { $0 === armed }
        armed.dwellTimer?.cancel()
        armed.dwellTimer = nil
        let message = armed.message
        let outcome = current.gate.fire(
            campaignId: message.campaignId, variantId: message.variantId, exclusive: message.exclusive,
            position: message.position, system: message.system, renders: nil)
        debug("trigger fired: \(outcome.rawValue)")
        switch outcome {
        case .system, .impression:
            present(current, message)
        case .exposure:
            campaignEvent(current, "campaign_exposure", message, [:])
        case .occupied:
            campaignEvent(current, "campaign_exposure", message, ["renderError": .string("occupied")])
        case .failed, .discard, .ignore:
            break
        }
    }

    private func campaignEvent(
        _ current: AyumiLocation, _ type: String, _ message: AyumiMessage, _ fields: [String: AyumiJSON]
    ) {
        guard !message.system else { return }
        var event = fields
        event["token"] = .string(message.token)
        append(type, event, now, sessionId: current.sessionId, visitorId: current.visitorId)
    }

    // MARK: presentation (§8.6)

    private func present(_ current: AyumiLocation, _ message: AyumiMessage) {
        let shown = AyumiPresented(location: current, message: message)
        let execute = env.execute
        let callbacks = AyumiSurfaceCallbacks(
            bridge: { [weak self, weak shown] json in
                execute {
                    guard let self, let shown else { return }
                    self.bridgeMessage(shown, json)
                }
            },
            failed: { [weak self, weak shown] renderError in
                execute {
                    guard let self, let shown else { return }
                    self.renderFailed(shown, renderError)
                }
            },
            backdrop: { [weak self, weak shown] in
                execute {
                    guard let self, let shown else { return }
                    self.backdropTap(shown)
                }
            })
        var surface: AyumiSurface?
        if let document = message.document {
            surface = env.surfaces(
                AyumiSurfaceRequest(document: document, modal: message.modal, dismissOnBackdrop: message.dismissOnBackdrop),
                callbacks)
        }
        guard let surface else {
            shown.closed = true
            if !message.system {
                _ = current.gate.close(message.campaignId)
                campaignEvent(current, "campaign_exposure", message, ["renderError": .string("unsupported")])
            }
            return
        }
        shown.surface = surface
        presented.append(shown)
        shown.readyTimer = env.schedule(5000) { [weak self, weak shown] in
            guard let self, let shown else { return }
            shown.readyTimer = nil
            self.renderFailed(shown, "timeout")
        }
    }

    func bridgeMessage(_ shown: AyumiPresented, _ json: String) {
        guard !shown.closed else { return }
        guard let parsed = AyumiRules.validateBridgeMessage(json, linkCount: shown.message.links.count) else {
            debug("bridge message ignored")
            return
        }
        switch parsed {
        case .ready(let rect): ready(shown, rect)
        case .click(let label, let link): click(shown, label: label, link: link)
        case .dismiss: userClose(shown)
        }
    }

    private func ready(_ shown: AyumiPresented, _ rect: AyumiBridgeRect) {
        shown.surface?.show(rect)
        guard !shown.ready else { return }
        shown.ready = true
        shown.readyTimer?.cancel()
        shown.readyTimer = nil
        campaignEvent(shown.location, "campaign_impression", shown.message, [:])
    }

    private func click(_ shown: AyumiPresented, label: String?, link: Int?) {
        let message = shown.message
        guard !message.system, shown.ready else { return }
        var fields: [String: AyumiJSON] = [:]
        if let label { fields["label"] = .string(label) }
        campaignEvent(shown.location, "campaign_click", message, fields)
        guard let link, message.links.indices.contains(link) else { return }
        dismantle(shown)
        let target = message.links[link]
        guard AyumiRules.mayFollowLink(target, linkSchemes: config.linkSchemes, allowHttpLinks: config.allowHttpLinks),
            let url = URL(string: target)
        else {
            debug("link not followed")
            return
        }
        env.openLink(url)
    }

    private func backdropTap(_ shown: AyumiPresented) {
        guard !shown.closed, shown.message.modal, shown.message.dismissOnBackdrop else { return }
        userClose(shown)
    }

    private func userClose(_ shown: AyumiPresented) {
        guard !shown.closed else { return }
        if shown.message.system {
            leavePairing()
            return
        }
        guard shown.ready else { return }
        dismantle(shown)
        campaignEvent(shown.location, "campaign_dismiss", shown.message, ["reason": .string("user")])
    }

    func renderFailed(_ shown: AyumiPresented, _ renderError: String) {
        guard !shown.closed else { return }
        let wasReady = shown.ready
        dismantle(shown)
        if wasReady || shown.message.system {
            debug("surface removed after a failure")
            return
        }
        campaignEvent(shown.location, "campaign_exposure", shown.message, ["renderError": .string(renderError)])
    }

    private func leavePairing() {
        previewCode = nil
        refreshLocation()
    }

    private func dismantle(_ shown: AyumiPresented) {
        guard !shown.closed else { return }
        shown.closed = true
        shown.readyTimer?.cancel()
        shown.readyTimer = nil
        presented.removeAll { $0 === shown }
        if !shown.message.system { _ = shown.location.gate.close(shown.message.campaignId) }
        shown.surface?.dispose()
    }

    private func closeMessages(_ current: AyumiLocation, reason: String) {
        for shown in presented {
            let message = shown.message
            let wasReady = shown.ready
            dismantle(shown)
            if message.system || shown.location !== current { continue }
            if wasReady {
                campaignEvent(current, "campaign_dismiss", message, ["reason": .string(reason)])
            } else {
                campaignEvent(current, "campaign_exposure", message, ["renderError": .string("timeout")])
            }
        }
    }

    private func removeAllMessages() {
        for shown in presented { dismantle(shown) }
        if let location { disarm(location) }
    }
}

// MARK: - Platform services

final class AyumiConfined<Value>: @unchecked Sendable {
    // Invariant: the value is created on one executor and only used again on that executor or on the main thread
    // for a call that immediately hops back; it is never read concurrently.
    let value: Value

    init(_ value: Value) { self.value = value }
}

final class AyumiDispatchTimer: AyumiCancellable, @unchecked Sendable {
    // Invariant: `cancelled` is read and written only on the engine queue.
    private var cancelled = false

    func cancel() { cancelled = true }

    var isCancelled: Bool { cancelled }
}

enum AyumiPlatform {
    static func environment(owner: Ayumi, queue: DispatchQueue, debug: Bool) -> AyumiEnvironment {
        AyumiEnvironment(
            store: AyumiFileStore(),
            transport: AyumiURLSessionTransport(),
            schedule: { delayMs, action in
                let timer = AyumiDispatchTimer()
                let confined = AyumiConfined(action)
                queue.asyncAfter(deadline: .now() + .milliseconds(max(0, delayMs))) {
                    if !timer.isCancelled { confined.value() }
                }
                return timer
            },
            now: { Int64((Date().timeIntervalSince1970 * 1000).rounded(.down)) },
            random: {
                var generator = SystemRandomNumberGenerator()
                return generator.next()
            },
            surfaces: { request, callbacks in AyumiSurfaceHandle.make(request: request, callbacks: callbacks) },
            execute: { action in
                let confined = AyumiConfined(action)
                queue.async { confined.value() }
            },
            log: { line in NSLog("%@", line) },
            openLink: { url in
                DispatchQueue.main.async {
                    MainActor.assumeIsolated {
                        if let handler = owner.currentLinkHandler(), handler(url) { return }
                        UIApplication.shared.open(url, options: [:], completionHandler: nil)
                    }
                }
            })
    }

    @MainActor
    static func device(appVersion: String?) -> [String: AyumiJSON] {
        let bundleVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        return AyumiRules.device(
            locale: Locale.preferredLanguages.first, timezone: TimeZone.current.identifier,
            appVersion: appVersion ?? bundleVersion, osVersion: UIDevice.current.systemVersion,
            tablet: UIDevice.current.userInterfaceIdiom == .pad)
    }

    @MainActor
    static func observeLifecycle(owner: Ayumi) {
        let center = NotificationCenter.default
        _ = center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { _ in
            owner.lifecycle(foreground: true)
        }
        _ = center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { _ in
            owner.lifecycle(foreground: false)
        }
    }
}

@MainActor
final class AyumiProtectedDataGate {
    private let center: NotificationCenter
    private let action: @MainActor () -> Void
    private var token: NSObjectProtocol?

    private init(center: NotificationCenter, action: @escaping @MainActor () -> Void) {
        self.center = center
        self.action = action
    }

    static func run(available: Bool, center: NotificationCenter, _ action: @escaping @MainActor () -> Void) {
        if available {
            action()
            return
        }
        let gate = AyumiProtectedDataGate(center: center, action: action)
        gate.token = center.addObserver(
            forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated { gate.open() }
        }
    }

    private func open() {
        guard let token else { return }
        center.removeObserver(token)
        self.token = nil
        action()
    }
}

final class AyumiFileStore: AyumiStore {
    private let suiteName: String
    private let directory: URL?
    private var defaults: UserDefaults?

    init(suiteName: String = "ayumi", directory: URL? = nil) {
        self.suiteName = suiteName
        self.directory =
            directory
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
            .appendingPathComponent("ayumi", isDirectory: true)
    }

    private var queueFile: URL? { directory?.appendingPathComponent("queue.json", isDirectory: false) }

    func load() -> Bool {
        guard let defaults = UserDefaults(suiteName: suiteName), var directory else { return false }
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try directory.setResourceValues(values)
        } catch {
            return false
        }
        self.defaults = defaults
        return true
    }

    func read(_ key: String) -> String? {
        guard key == AyumiKeys.queue else { return defaults?.string(forKey: key) }
        guard let file = queueFile,
            let attributes = try? FileManager.default.attributesOfItem(atPath: file.path),
            let size = attributes[.size] as? NSNumber, size.intValue <= AyumiEngine.maxStoredUnits * 3,
            let data = try? Data(contentsOf: file)
        else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func write(_ key: String, _ value: String) -> Bool {
        guard key == AyumiKeys.queue else {
            guard let defaults else { return false }
            defaults.set(value, forKey: key)
            return true
        }
        guard var file = queueFile else { return false }
        do {
            try Data(value.utf8).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try file.setResourceValues(values)
            return true
        } catch {
            return false
        }
    }

    func remove(_ key: String) {
        guard key == AyumiKeys.queue else {
            defaults?.removeObject(forKey: key)
            return
        }
        if let file = queueFile { try? FileManager.default.removeItem(at: file) }
    }
}

final class AyumiURLSessionTransport: NSObject, AyumiTransport, URLSessionDataDelegate, @unchecked Sendable {
    // Invariant: `exchanges` is touched only on `delegateQueue`, which runs one operation at a time.
    static let timeout: TimeInterval = 10
    static let maxResponseBytes = 1_048_576

    private final class Exchange {
        let completion: (AyumiResponse?) -> Void
        var status: Int?
        var retryAfter: String?
        var body = Data()
        var tooLarge = false

        init(completion: @escaping (AyumiResponse?) -> Void) { self.completion = completion }
    }

    private let delegateQueue: OperationQueue
    private var session: URLSession?
    private var exchanges: [Int: Exchange] = [:]

    init(protocolClasses: [AnyClass]? = nil) {
        delegateQueue = OperationQueue()
        delegateQueue.maxConcurrentOperationCount = 1
        super.init()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.urlCredentialStorage = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        configuration.timeoutIntervalForRequest = Self.timeout
        configuration.timeoutIntervalForResource = Self.timeout
        configuration.waitsForConnectivity = false
        configuration.httpMaximumConnectionsPerHost = 1
        if let protocolClasses { configuration.protocolClasses = protocolClasses }
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: delegateQueue)
    }

    static func request(url: URL, body: String) -> URLRequest {
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = Data(body.utf8)
        return request
    }

    func post(_ url: URL, body: String, completion: @escaping (AyumiResponse?) -> Void) {
        let request = Self.request(url: url, body: body)
        let confined = AyumiConfined(completion)
        delegateQueue.addOperation { [weak self] in
            guard let self, let session = self.session else {
                confined.value(nil)
                return
            }
            let task = session.dataTask(with: request)
            self.exchanges[task.taskIdentifier] = Exchange(completion: confined.value)
            task.resume()
        }
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    func urlSession(
        _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
        completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void
    ) {
        guard let exchange = exchanges[dataTask.taskIdentifier], let http = response as? HTTPURLResponse else {
            completionHandler(.cancel)
            return
        }
        exchange.status = http.statusCode
        exchange.retryAfter = http.value(forHTTPHeaderField: "Retry-After")
        if http.expectedContentLength > Int64(Self.maxResponseBytes) {
            exchange.tooLarge = true
            completionHandler(.cancel)
            return
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let exchange = exchanges[dataTask.taskIdentifier], !exchange.tooLarge else { return }
        if exchange.body.count + data.count > Self.maxResponseBytes {
            exchange.tooLarge = true
            exchange.body = Data()
            dataTask.cancel()
            return
        }
        exchange.body.append(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let exchange = exchanges.removeValue(forKey: task.taskIdentifier) else { return }
        guard let status = exchange.status, error == nil || exchange.tooLarge else {
            exchange.completion(nil)
            return
        }
        let body = exchange.tooLarge ? nil : String(data: exchange.body, encoding: .utf8)
        exchange.completion(AyumiResponse(status: status, retryAfter: exchange.retryAfter, body: body))
    }
}

// MARK: - Message surface (§8.6, §8.7)

final class AyumiMainBox: @unchecked Sendable {
    // Invariant: every property is read and written only on the main thread.
    var overlay: AyumiOverlay?
    var disposed = false
}

final class AyumiSurfaceHandle: AyumiSurface {
    private let box = AyumiMainBox()

    static func make(request: AyumiSurfaceRequest, callbacks: AyumiSurfaceCallbacks) -> AyumiSurface {
        let handle = AyumiSurfaceHandle()
        let box = handle.box
        let confined = AyumiConfined((request, callbacks))
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                guard !box.disposed else { return }
                let (request, callbacks) = confined.value
                guard let overlay = AyumiOverlay.make(request: request, callbacks: callbacks) else {
                    callbacks.failed("unsupported")
                    return
                }
                box.overlay = overlay
                overlay.load()
            }
        }
        return handle
    }

    func show(_ rect: AyumiBridgeRect) {
        let box = self.box
        DispatchQueue.main.async {
            MainActor.assumeIsolated { box.overlay?.show(rect) }
        }
    }

    func dispose() {
        let box = self.box
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                box.disposed = true
                box.overlay?.dispose()
                box.overlay = nil
            }
        }
    }
}

final class AyumiOverlayWindow: UIWindow {
    weak var overlay: AyumiOverlay?

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard let overlay, overlay.isShown else { return nil }
        if overlay.region.contains(point) { return super.hitTest(point, with: event) }
        return overlay.modal ? overlay.dimView : nil
    }
}

final class AyumiOverlayController: UIViewController {
    override func loadView() {
        let root = UIView()
        root.backgroundColor = .clear
        view = root
    }
}

@MainActor
final class AyumiScriptHandler: NSObject, WKScriptMessageHandler {
    weak var content: AyumiWebContent?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let body = message.body as? String else { return }
        content?.received(body, from: message.webView)
    }
}

@MainActor
final class AyumiWebContent: NSObject, WKNavigationDelegate {
    static let handlerName = "ayumiBridge"

    let webView: WKWebView
    private let handler: AyumiScriptHandler
    private let onMessage: (String) -> Void
    private let onFailure: (String) -> Void
    private var navigationGuard = AyumiNavigationGuard()
    private var initialNavigation: WKNavigation?
    private(set) var cancelledNavigations = 0
    private var disposed = false

    static func configuration(handler: WKScriptMessageHandler) -> WKWebViewConfiguration {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(handler, name: handlerName)
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.preferences.isFraudulentWebsiteWarningEnabled = false
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.dataDetectorTypes = []
        configuration.allowsInlineMediaPlayback = false
        configuration.allowsAirPlayForMediaPlayback = false
        configuration.allowsPictureInPictureMediaPlayback = false
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        return configuration
    }

    init(frame: CGRect, onMessage: @escaping (String) -> Void, onFailure: @escaping (String) -> Void) {
        handler = AyumiScriptHandler()
        webView = WKWebView(frame: frame, configuration: Self.configuration(handler: handler))
        self.onMessage = onMessage
        self.onFailure = onFailure
        super.init()
        handler.content = self
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.allowsLinkPreview = false
        webView.allowsBackForwardNavigationGestures = false
        webView.navigationDelegate = self
    }

    func load(_ document: String) {
        initialNavigation = webView.loadHTMLString(document, baseURL: nil)
    }

    func dispose() {
        guard !disposed else { return }
        disposed = true
        webView.configuration.userContentController.removeScriptMessageHandler(forName: Self.handlerName)
        webView.navigationDelegate = nil
        webView.stopLoading()
        webView.removeFromSuperview()
    }

    func received(_ body: String, from source: WKWebView?) {
        guard !disposed, source === webView else { return }
        onMessage(body)
    }

    private func fail(_ renderError: String) {
        guard !disposed else { return }
        onFailure(renderError)
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        let isMainFrame = navigationAction.targetFrame?.isMainFrame ?? false
        let allowed = navigationGuard.decide(isMainFrame: isMainFrame, url: navigationAction.request.url)
        if !allowed { cancelledNavigations += 1 }
        decisionHandler(allowed ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        navigationGuard.close()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if navigation === initialNavigation { fail("load_failed") }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if navigation === initialNavigation { fail("load_failed") }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        fail("load_failed")
    }
}

@MainActor
final class AyumiOverlay: NSObject {
    let modal: Bool
    let dimView = UIView()
    private(set) var region = CGRect.zero
    private(set) var isShown = false
    private let window: AyumiOverlayWindow
    private let content: AyumiWebContent
    private let frameRect: CGRect
    private let document: String
    private let callbacks: AyumiSurfaceCallbacks
    private var disposed = false

    static func make(request: AyumiSurfaceRequest, callbacks: AyumiSurfaceCallbacks) -> AyumiOverlay? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard
            let scene = scenes.first(where: { $0.activationState == .foregroundActive })
                ?? scenes.first(where: { $0.activationState == .foregroundInactive }),
            let keyWindow = scene.windows.first(where: { $0.isKeyWindow }) ?? scene.windows.first
        else { return nil }
        let frame = keyWindow.bounds.inset(by: keyWindow.safeAreaInsets)
        guard frame.width > 0, frame.height > 0 else { return nil }
        return AyumiOverlay(
            scene: scene, bounds: keyWindow.bounds, level: keyWindow.windowLevel, frame: frame, request: request,
            callbacks: callbacks)
    }

    private init(
        scene: UIWindowScene, bounds: CGRect, level: UIWindow.Level, frame: CGRect, request: AyumiSurfaceRequest,
        callbacks: AyumiSurfaceCallbacks
    ) {
        modal = request.modal
        frameRect = frame
        document = request.document
        self.callbacks = callbacks
        window = AyumiOverlayWindow(windowScene: scene)
        content = AyumiWebContent(frame: frame, onMessage: callbacks.bridge, onFailure: callbacks.failed)
        super.init()
        window.overlay = self
        window.frame = bounds
        window.windowLevel = level + 1
        window.backgroundColor = .clear
        let controller = AyumiOverlayController()
        window.rootViewController = controller
        dimView.frame = bounds
        dimView.backgroundColor = UIColor.black.withAlphaComponent(0.4)
        dimView.isHidden = true
        dimView.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(backdropTapped)))
        content.webView.alpha = 0
        content.webView.isUserInteractionEnabled = false
        controller.view.addSubview(dimView)
        controller.view.addSubview(content.webView)
        controller.view.accessibilityViewIsModal = modal
        window.isHidden = false
    }

    func load() {
        content.load(document)
    }

    func show(_ rect: AyumiBridgeRect) {
        guard !disposed else { return }
        let clamped = AyumiRules.clamp(rect, toWidth: Double(frameRect.width), height: Double(frameRect.height))
        region = CGRect(
            x: frameRect.minX + clamped.x, y: frameRect.minY + clamped.y, width: clamped.width, height: clamped.height)
        content.webView.alpha = 1
        content.webView.isUserInteractionEnabled = true
        dimView.isHidden = !modal
        guard !isShown else { return }
        isShown = true
        if modal { UIAccessibility.post(notification: .screenChanged, argument: content.webView) }
    }

    func dispose() {
        guard !disposed else { return }
        disposed = true
        content.dispose()
        window.isHidden = true
        window.rootViewController = nil
        if isShown && modal { UIAccessibility.post(notification: .screenChanged, argument: nil) }
    }

    @objc private func backdropTapped() {
        guard !disposed else { return }
        callbacks.backdrop()
    }
}

// MARK: - Automatic screens (§14.4)

@MainActor
final class AyumiScreenTracker {
    static let shared = AyumiScreenTracker()

    private var installed = false
    var enabled = false
    private var appearances = 0
    private weak var current: UIViewController?
    var report: (String) -> Void = { Ayumi.shared.screen($0) }
    var isAppClass: (AnyClass) -> Bool = { Bundle(for: $0) == Bundle.main }

    func enable() {
        enabled = true
        guard !installed else { return }
        installed = true
        Self.exchange(#selector(UIViewController.viewDidAppear(_:)), #selector(UIViewController.ayumi_viewDidAppear(_:)))
        Self.exchange(
            #selector(UIViewController.viewDidDisappear(_:)), #selector(UIViewController.ayumi_viewDidDisappear(_:)))
        reportTopmost()
    }

    private static func exchange(_ original: Selector, _ replacement: Selector) {
        guard let originalMethod = class_getInstanceMethod(UIViewController.self, original),
            let replacementMethod = class_getInstanceMethod(UIViewController.self, replacement)
        else { return }
        method_exchangeImplementations(originalMethod, replacementMethod)
    }

    static let containers: [UIViewController.Type] = [
        UINavigationController.self, UITabBarController.self, UISplitViewController.self, UIPageViewController.self,
    ]

    static func isContainer(_ controller: UIViewController) -> Bool {
        containers.contains { type(of: controller).isSubclass(of: $0) }
    }

    func screenName(for controller: UIViewController) -> String? {
        if Self.isContainer(controller) || controller is AyumiOverlayController { return nil }
        if let parent = controller.parent, !Self.isContainer(parent) { return nil }
        var cls: AnyClass? = type(of: controller)
        while let current = cls {
            if NSStringFromClass(current).contains("UIHostingController") { return nil }
            cls = class_getSuperclass(current)
        }
        guard isAppClass(type(of: controller)) else { return nil }
        let name: String?
        if let naming = controller as? AyumiScreenNaming {
            name = naming.ayumiScreenName
        } else {
            name = String(describing: type(of: controller))
        }
        return name.flatMap(AyumiRules.validateScreenName)
    }

    func didAppear(_ controller: UIViewController) {
        guard enabled, let name = screenName(for: controller) else { return }
        appearances += 1
        current = controller
        report(name)
    }

    func didDisappear(_ controller: UIViewController) {
        guard enabled, controller === current else { return }
        let mark = appearances
        DispatchQueue.main.async {
            MainActor.assumeIsolated { self.afterDisappearance(mark) }
        }
    }

    func afterDisappearance(_ mark: Int) {
        guard appearances == mark else { return }
        reportTopmost()
    }

    func reportTopmost() {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let keyWindow = scenes.flatMap(\.windows).first { $0.isKeyWindow }
        guard let top = Self.topmost(keyWindow?.rootViewController), let name = screenName(for: top) else { return }
        current = top
        report(name)
    }

    static func topmost(_ root: UIViewController?) -> UIViewController? {
        var candidate = root
        for _ in 0..<64 {
            guard let controller = candidate else { return nil }
            if let presented = controller.presentedViewController, !presented.isBeingDismissed {
                candidate = presented
            } else if let navigation = controller as? UINavigationController, let top = navigation.topViewController {
                candidate = top
            } else if let tabs = controller as? UITabBarController, let selected = tabs.selectedViewController {
                candidate = selected
            } else if let split = controller as? UISplitViewController, let last = split.viewControllers.last {
                candidate = last
            } else if let pages = controller as? UIPageViewController, let first = pages.viewControllers?.first {
                candidate = first
            } else {
                return controller
            }
        }
        return nil
    }
}

extension UIViewController {
    @objc dynamic func ayumi_viewDidAppear(_ animated: Bool) {
        ayumi_viewDidAppear(animated)
        AyumiScreenTracker.shared.didAppear(self)
    }

    @objc dynamic func ayumi_viewDidDisappear(_ animated: Bool) {
        ayumi_viewDidDisappear(animated)
        AyumiScreenTracker.shared.didDisappear(self)
    }
}
