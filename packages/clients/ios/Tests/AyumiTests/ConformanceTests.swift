import Foundation
import XCTest

@testable import Ayumi

final class ConformanceTests: XCTestCase {
    struct Vector {
        let name: String
        let scope: String?
        let input: [String: AyumiJSON]
        let expected: AyumiJSON
    }

    static let directory = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .appendingPathComponent("conformance", isDirectory: true)

    static let files = [
        "validation", "trigger-conditions", "timestamps", "backoff", "transport", "sessions", "gate", "links",
        "bridge-messages", "url-hygiene", "push",
    ]

    func load(_ file: String) throws -> [Vector] {
        let url = Self.directory.appendingPathComponent("\(file).json")
        let text = try String(contentsOf: url, encoding: .utf8)
        guard case .array(let items)? = AyumiJSON.parse(text, maxUnits: 10_000_000) else {
            XCTFail("\(file).json is not a JSON array")
            return []
        }
        return try items.map { item in
            let map = try XCTUnwrap(item.objectValue, "\(file): entry is not an object")
            return Vector(
                name: try XCTUnwrap(map["name"]?.string),
                scope: map["scope"]?.string,
                input: try XCTUnwrap(map["input"]?.objectValue),
                expected: try XCTUnwrap(map["expected"]))
        }
    }

    func run(_ file: String, _ check: (Vector) throws -> Void) throws {
        let vectors = try load(file)
        XCTAssertFalse(vectors.isEmpty, "\(file).json has no entries")
        var consumed = 0
        for vector in vectors {
            try check(vector)
            consumed += 1
        }
        XCTAssertEqual(consumed, vectors.count, "\(file).json has entries the suite did not consume")
    }

    func testEveryVectorFileIsCovered() throws {
        let present = try FileManager.default.contentsOfDirectory(atPath: Self.directory.path)
            .filter { $0.hasSuffix(".json") }
            .map { String($0.dropLast(5)) }
        XCTAssertEqual(Set(present), Set(Self.files))
    }

    func testValidation() throws {
        var scopes = Set<String>()
        try run("validation") { vector in
            scopes.insert(vector.scope ?? "")
            let value = vector.input["value"] ?? .null
            let expected = try XCTUnwrap(vector.expected.objectValue)
            let valid = expected["valid"] == .bool(true)
            switch vector.input["kind"]?.string {
            case "eventName":
                let name = try XCTUnwrap(value.string)
                XCTAssertEqual(AyumiRules.validateEventName(name), valid, vector.name)
            case "properties":
                let result = AyumiRules.validateProperties(value)
                XCTAssertEqual(result.map { AyumiJSON.object($0) }, valid ? expected["value"] : nil, vector.name)
            case "profile":
                let result = AyumiRules.validateProfile(value)
                XCTAssertEqual(result.map { AyumiJSON.object($0) }, valid ? expected["value"] : nil, vector.name)
            case "userId":
                let result = AyumiRules.validateUserId(try XCTUnwrap(value.string))
                XCTAssertEqual(result, valid ? expected["value"]?.string : nil, vector.name)
            case "screenName":
                let result = AyumiRules.validateScreenName(try XCTUnwrap(value.string))
                XCTAssertEqual(result, valid ? expected["value"]?.string : nil, vector.name)
            case "title":
                XCTAssertTrue(valid, vector.name)
                XCTAssertEqual(AyumiRules.truncateTitle(try XCTUnwrap(value.string)), expected["value"]?.string, vector.name)
            default:
                XCTFail("unknown kind in \(vector.name)")
            }
        }
        XCTAssertEqual(scopes, ["all", "apps"])
    }

    func testTriggerConditions() throws {
        try run("trigger-conditions") { vector in
            let conditions = try XCTUnwrap(AyumiRules.parseConditions(vector.input["conditions"]), vector.name)
            let properties = try XCTUnwrap(vector.input["properties"]?.objectValue)
            XCTAssertEqual(.bool(AyumiRules.evaluateConditions(conditions, properties)), vector.expected, vector.name)
        }
    }

    func testTimestamps() throws {
        try run("timestamps") { vector in
            let epoch = try XCTUnwrap(vector.input["epochMs"]?.number)
            XCTAssertEqual(AyumiRules.formatTimestamp(Int64(epoch)), vector.expected.string, vector.name)
        }
    }

    func testBackoff() throws {
        try run("backoff") { vector in
            let failures = Int(try XCTUnwrap(vector.input["failures"]?.number))
            let random = try XCTUnwrap(vector.input["random"]?.number)
            let expected = try XCTUnwrap(vector.expected.objectValue?["delayMs"]?.number)
            let delay = AyumiRules.backoffDelayMs(
                failures: failures, retryAfter: vector.input["retryAfter"]?.string, random: random)
            XCTAssertLessThanOrEqual(abs(Double(delay) - expected), 1, vector.name)
        }
    }

    func testTransport() throws {
        try run("transport") { vector in
            switch vector.input["kind"]?.string {
            case "batch":
                let now = Int64(try XCTUnwrap(vector.input["nowMs"]?.number))
                guard case .array(let rawQueue)? = vector.input["queue"] else { return XCTFail(vector.name) }
                let queue = try rawQueue.map { item -> AyumiBatchItem in
                    let map = try XCTUnwrap(item.objectValue)
                    return AyumiBatchItem(
                        visitorId: try XCTUnwrap(map["visitorId"]?.string),
                        createdAtMs: Int64(try XCTUnwrap(map["createdAtMs"]?.number)),
                        bytes: Int(try XCTUnwrap(map["bytes"]?.number)))
                }
                let result = AyumiRules.buildBatch(queue, nowMs: now)
                let expected = try XCTUnwrap(vector.expected.objectValue)
                XCTAssertEqual(.array(result.expired.map { .number(Double($0)) }), expected["expired"], vector.name)
                XCTAssertEqual(.number(Double(result.take)), expected["take"], vector.name)
            case "overflow":
                guard case .array(let types)? = vector.input["queue"] else { return XCTFail(vector.name) }
                let index = AyumiRules.overflowIndex(types.compactMap(\.string))
                XCTAssertEqual(.number(Double(index)), vector.expected, vector.name)
            case "status":
                let status = Int(try XCTUnwrap(vector.input["status"]?.number))
                XCTAssertEqual(.string(AyumiRules.classifyStatus(status)), vector.expected, vector.name)
            default:
                XCTFail("unknown kind in \(vector.name)")
            }
        }
    }

    func testSessions() throws {
        try run("sessions") { vector in
            let last = vector.input["lastEventAtMs"]?.number.map { Int64($0) }
            let now = Int64(try XCTUnwrap(vector.input["nowMs"]?.number))
            let type = try XCTUnwrap(vector.input["eventType"]?.string)
            XCTAssertEqual(
                .bool(AyumiRules.startsSession(lastEventAtMs: last, nowMs: now, eventType: type)), vector.expected,
                vector.name)
        }
    }

    func testGate() throws {
        try run("gate") { vector in
            guard case .array(let steps)? = vector.input["steps"], case .array(let expected) = vector.expected else {
                return XCTFail(vector.name)
            }
            let gate = AyumiGate()
            var outcomes: [AyumiJSON] = []
            for step in steps {
                let map = try XCTUnwrap(step.objectValue)
                if map["op"]?.string == "close" {
                    let closed = gate.close(try XCTUnwrap(map["campaignId"]?.string))
                    outcomes.append(.string(closed ? "closed" : "none"))
                    continue
                }
                let message = try XCTUnwrap(map["message"]?.objectValue)
                var renders: Bool?
                if case .bool(let flag)? = map["renders"] { renders = flag }
                let outcome = gate.fire(
                    campaignId: try XCTUnwrap(message["campaignId"]?.string),
                    variantId: message["variantId"]?.string,
                    exclusive: message["coexistence"]?.string == "exclusive",
                    position: message["position"]?.string,
                    system: message["system"] == .bool(true),
                    renders: renders)
                outcomes.append(.string(outcome.rawValue))
            }
            XCTAssertEqual(outcomes, expected, vector.name)
        }
    }

    func testLinks() throws {
        try run("links") { vector in
            let url = try XCTUnwrap(vector.input["url"]?.string)
            guard case .array(let schemes)? = vector.input["linkSchemes"],
                case .bool(let allowHttp)? = vector.input["allowHttpLinks"]
            else { return XCTFail(vector.name) }
            let result = AyumiRules.mayFollowLink(
                url, linkSchemes: schemes.compactMap(\.string), allowHttpLinks: allowHttp)
            XCTAssertEqual(.bool(result), vector.expected, vector.name)
        }
    }

    static func plain(_ value: AyumiJSON) -> Any {
        switch value {
        case .null: return NSNull()
        case .bool(let flag): return flag
        case .number(let number): return number
        case .string(let text): return text
        case .array(let items): return items.map(plain)
        case .object(let map): return map.mapValues(plain)
        }
    }

    func testPush() throws {
        var kinds: Set<String> = []
        try run("push") { vector in
            let kind = try XCTUnwrap(vector.input["kind"]?.string)
            kinds.insert(kind)
            switch kind {
            case "token":
                let value = vector.input["value"].map(Self.plain)
                XCTAssertEqual(.bool(AyumiRules.pushTokenValid(value)), vector.expected, vector.name)
            case "digest":
                let token = try XCTUnwrap(vector.input["token"]?.string)
                XCTAssertEqual(.string(AyumiRules.pushTokenDigest(token)), vector.expected, vector.name)
            case "open":
                let data = try XCTUnwrap(vector.input["data"]?.objectValue).mapValues(Self.plain)
                guard case .array(let schemes)? = vector.input["linkSchemes"],
                    case .bool(let allowHttp)? = vector.input["allowHttpLinks"]
                else { return XCTFail(vector.name) }
                let result = AyumiRules.pushOpenData(
                    data, linkSchemes: schemes.compactMap(\.string), allowHttpLinks: allowHttp)
                let expected = AyumiJSON.object([
                    "record": .bool(result.record), "link": result.link.map { .string($0) } ?? .null,
                ])
                XCTAssertEqual(expected, vector.expected, vector.name)
            case "refresh":
                var stored: AyumiPushRecord?
                if let map = vector.input["stored"]?.objectValue {
                    stored = AyumiPushRecord(
                        digest: try XCTUnwrap(map["digest"]?.string), visitorId: try XCTUnwrap(map["visitorId"]?.string),
                        atMs: Int64(try XCTUnwrap(map["atMs"]?.number)))
                }
                let result = AyumiRules.pushRefreshDue(
                    stored: stored, digest: vector.input["digest"]?.string,
                    visitorId: try XCTUnwrap(vector.input["visitorId"]?.string),
                    nowMs: Int64(try XCTUnwrap(vector.input["nowMs"]?.number)))
                XCTAssertEqual(.string(result), vector.expected, vector.name)
            default:
                XCTFail("unknown kind in \(vector.name)")
            }
        }
        XCTAssertEqual(kinds, ["token", "digest", "open", "refresh"])
    }

    func testBridgeMessages() throws {
        try run("bridge-messages") { vector in
            let json = try XCTUnwrap(vector.input["json"]?.string)
            let count = Int(try XCTUnwrap(vector.input["linkCount"]?.number))
            XCTAssertEqual(Self.encode(AyumiRules.validateBridgeMessage(json, linkCount: count)), vector.expected, vector.name)
        }
    }

    static func encode(_ message: AyumiBridgeMessage?) -> AyumiJSON {
        switch message {
        case nil:
            return .null
        case .dismiss?:
            return .object(["type": .string("dismiss")])
        case .ready(let rect)?:
            return .object([
                "type": .string("ready"), "x": .number(rect.x), "y": .number(rect.y), "width": .number(rect.width),
                "height": .number(rect.height),
            ])
        case .click(let label, let link)?:
            return .object([
                "type": .string("click"), "label": label.map { .string($0) } ?? .null,
                "link": link.map { .number(Double($0)) } ?? .null,
            ])
        }
    }

    func testUrlHygieneIsWebOnlyAndWellFormed() throws {
        try run("url-hygiene") { vector in
            XCTAssertTrue(["page", "referrer"].contains(vector.input["kind"]?.string ?? ""), vector.name)
            XCTAssertNotNil(vector.input["url"]?.string, vector.name)
            XCTAssertTrue(vector.expected.isNull || vector.expected.string != nil, vector.name)
        }
    }
}
