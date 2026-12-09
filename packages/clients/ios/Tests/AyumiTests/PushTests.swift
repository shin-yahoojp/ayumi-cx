import Foundation
import XCTest

@testable import Ayumi

final class PushTests: XCTestCase {
    static let token = "device-example:" + String(repeating: "A1b2_C3d4.", count: 4)
    static let otherToken = "device-example:" + String(repeating: "Z9y8-X7w6.", count: 4)
    static let day: Int64 = 24 * 60 * 60 * 1000

    func acknowledged(_ harness: Harness, _ change: (inout AyumiConfig) -> Void = { _ in }) -> AyumiEngine {
        let engine = harness.engine(change)
        harness.advance(5000)
        harness.transport.respond(200)
        return engine
    }

    func pushRequests(_ harness: Harness) -> [SentRequest] {
        harness.transport.sent.filter { $0.path == "/base/v1/push/devices" }
    }

    func stored(_ harness: Harness, _ key: String) -> [String: AyumiJSON]? {
        AyumiJSON.parse(harness.store.values[key], maxUnits: 4096)?.objectValue
    }

    // MARK: registration (§14.4)

    func testRegistrationWaitsForAnAcknowledgedBatchAndStoresTheDigest() throws {
        let harness = Harness()
        let engine = harness.engine()
        engine.setPushToken(Self.token)
        XCTAssertTrue(harness.transport.sent.isEmpty)
        harness.advance(5000)
        XCTAssertEqual(harness.transport.sent.count, 1)
        XCTAssertTrue(pushRequests(harness).isEmpty)
        harness.transport.respond(200)
        let request = try XCTUnwrap(pushRequests(harness).first)
        XCTAssertEqual(request.url.absoluteString, "https://ayumi.example.com/base/v1/push/devices")
        XCTAssertEqual(request.envelope, [
            "clientKey": .string("ck_ios_example"), "visitorId": .string(try XCTUnwrap(engine.visitorId)),
            "platform": .string("ios"), "token": .string(Self.token),
        ])
        harness.transport.respond(204)
        let record = try XCTUnwrap(stored(harness, AyumiKeys.push))
        XCTAssertEqual(record["d"], .string(AyumiRules.pushTokenDigest(Self.token)))
        XCTAssertEqual(record["v"]?.string, engine.visitorId)
        XCTAssertEqual(record["t"], .number(Double(harness.clock)))
        XCTAssertFalse(harness.store.values[AyumiKeys.push]?.contains(Self.token) ?? true)
        harness.advance(60000)
        XCTAssertEqual(pushRequests(harness).count, 1)
    }

    func testTokenSetAfterTheAcknowledgementIsSentAtOnce() {
        let harness = Harness()
        let engine = acknowledged(harness)
        XCTAssertTrue(pushRequests(harness).isEmpty)
        engine.setPushToken(Self.token)
        XCTAssertEqual(pushRequests(harness).count, 1)
    }

    func testRegistrationWaitsWhileTheTransportIsSending() {
        let harness = Harness()
        let engine = acknowledged(harness)
        engine.record("a", [:])
        engine.flush()
        XCTAssertEqual(harness.transport.inFlight, 1)
        engine.setPushToken(Self.token)
        XCTAssertTrue(pushRequests(harness).isEmpty)
        harness.transport.respond(200)
        XCTAssertEqual(pushRequests(harness).count, 1)
    }

    func testStoredRegistrationIsRefreshedOnlyAfterThirtyDays() {
        let fresh = Harness()
        fresh.store.values[AyumiKeys.visitor] = "0123456789abcdef"
        fresh.store.values[AyumiKeys.push] = AyumiJSON.object([
            "d": .string(AyumiRules.pushTokenDigest(Self.token)), "v": .string("0123456789abcdef"),
            "t": .number(Double(Harness.start - 29 * Self.day)),
        ]).encoded()
        acknowledged(fresh).setPushToken(Self.token)
        XCTAssertTrue(pushRequests(fresh).isEmpty)

        let old = Harness()
        old.store.values = fresh.store.values
        old.store.values[AyumiKeys.push] = AyumiJSON.object([
            "d": .string(AyumiRules.pushTokenDigest(Self.token)), "v": .string("0123456789abcdef"),
            "t": .number(Double(Harness.start - 30 * Self.day)),
        ]).encoded()
        acknowledged(old).setPushToken(Self.token)
        XCTAssertEqual(pushRequests(old).count, 1)
    }

    func testChangedTokenRegistersAgainAndNilRemoves() throws {
        let harness = Harness()
        let engine = acknowledged(harness)
        engine.setPushToken(Self.token)
        harness.transport.respond(204)
        engine.setPushToken(Self.token)
        XCTAssertEqual(pushRequests(harness).count, 1)
        engine.setPushToken(Self.otherToken)
        XCTAssertEqual(pushRequests(harness).last?.envelope["token"], .string(Self.otherToken))
        harness.transport.respond(204)
        XCTAssertEqual(stored(harness, AyumiKeys.push)?["d"], .string(AyumiRules.pushTokenDigest(Self.otherToken)))
        engine.setPushToken(nil)
        let removal = try XCTUnwrap(pushRequests(harness).last)
        XCTAssertEqual(removal.envelope["token"], .null)
        XCTAssertEqual(removal.envelope["visitorId"]?.string, engine.visitorId)
        harness.transport.respond(204)
        XCTAssertNil(harness.store.values[AyumiKeys.push])
        engine.setPushToken(nil)
        XCTAssertEqual(pushRequests(harness).count, 3)
    }

    func testNilWithoutAStoredRegistrationSendsNothing() {
        let harness = Harness()
        let engine = acknowledged(harness)
        engine.setPushToken(nil)
        harness.advance(60000)
        XCTAssertTrue(pushRequests(harness).isEmpty)
    }

    func testInvalidTokensAreIgnoredWithALogThatOmitsThem() {
        let harness = Harness()
        let engine = acknowledged(harness) { $0.debug = true }
        let invalid = [
            String(repeating: "a", count: 31), String(repeating: "a", count: 4097),
            String(repeating: "a", count: 40) + " ", String(repeating: "a", count: 40) + "/",
            String(repeating: "é", count: 40),
        ]
        for token in invalid { engine.setPushToken(token) }
        harness.advance(60000)
        XCTAssertTrue(pushRequests(harness).isEmpty)
        XCTAssertEqual(harness.logs.filter { $0.contains("push token ignored") }.count, invalid.count)
        for token in invalid { XCTAssertFalse(harness.logs.contains { $0.contains(token) }) }
        engine.setPushToken(Self.token)
        engine.setPushToken(String(repeating: "a", count: 31))
        harness.transport.respond(204)
        XCTAssertEqual(pushRequests(harness).count, 1)
        XCTAssertEqual(stored(harness, AyumiKeys.push)?["d"], .string(AyumiRules.pushTokenDigest(Self.token)))
    }

    // MARK: statuses

    func testNotFoundStopsPushForTheRun() {
        let harness = Harness()
        let engine = acknowledged(harness) { $0.debug = true }
        engine.setPushToken(Self.token)
        harness.transport.respond(404)
        engine.setPushToken(Self.otherToken)
        engine.record("a", [:])
        harness.advance(60000)
        harness.transport.respond(200)
        XCTAssertEqual(pushRequests(harness).count, 1)
        XCTAssertNil(harness.store.values[AyumiKeys.push])
        XCTAssertTrue(harness.logs.contains { $0.contains("stops for this run") })

        let next = Harness()
        next.store.values = harness.store.values
        acknowledged(next).setPushToken(Self.token)
        XCTAssertEqual(pushRequests(next).count, 1)
    }

    func testConflictWaitsForTheNextStart() {
        let harness = Harness()
        let engine = acknowledged(harness) { $0.debug = true }
        engine.setPushToken(Self.token)
        harness.transport.respond(409)
        engine.setPushToken(Self.otherToken)
        harness.advance(60000)
        XCTAssertEqual(pushRequests(harness).count, 1)
        XCTAssertTrue(harness.logs.contains { $0.contains("waits for the next start") })
    }

    func testOtherStatusesDropWithALog() {
        for status in [400, 401, 403, 413, 422] {
            let harness = Harness()
            let engine = acknowledged(harness) { $0.debug = true }
            engine.setPushToken(Self.token)
            harness.transport.respond(status)
            harness.advance(60000)
            XCTAssertEqual(pushRequests(harness).count, 1, "\(status)")
            XCTAssertNil(harness.store.values[AyumiKeys.push], "\(status)")
            XCTAssertTrue(harness.logs.contains { $0.contains("push registration dropped") }, "\(status)")
        }
    }

    func testRetryableAnswersAreRetriedWithTheTransportDelays() {
        let harness = Harness()
        let engine = acknowledged(harness)
        engine.setPushToken(Self.token)
        harness.transport.failNetwork()
        XCTAssertEqual(pushRequests(harness).count, 1)
        harness.advance(1200)
        XCTAssertEqual(pushRequests(harness).count, 2)
        harness.transport.respond(429, retryAfter: "10")
        harness.advance(9999)
        XCTAssertEqual(pushRequests(harness).count, 2)
        harness.advance(2001)
        XCTAssertEqual(pushRequests(harness).count, 3)
        harness.transport.respond(503)
        harness.advance(4800)
        XCTAssertEqual(pushRequests(harness).count, 4)
        harness.transport.respond(408)
        harness.advance(9600)
        XCTAssertEqual(pushRequests(harness).count, 5)
        harness.transport.respond(204)
        XCTAssertNotNil(harness.store.values[AyumiKeys.push])
        XCTAssertTrue(pushRequests(harness).allSatisfy { $0.envelope["token"] == .string(Self.token) })
    }

    // MARK: consent (§4.7)

    func testNothingIsSentWithoutConsent() {
        let harness = Harness()
        let engine = harness.engine { $0.requireConsent = true }
        engine.setPushToken(Self.token)
        harness.advance(60000)
        XCTAssertTrue(harness.transport.sent.isEmpty)
        engine.optIn()
        engine.record("a", [:])
        harness.advance(5000)
        XCTAssertTrue(pushRequests(harness).isEmpty)
        harness.transport.respond(200)
        XCTAssertEqual(pushRequests(harness).count, 1)
    }

    func testOptOutSendsOneRemovalEvenWhileNotAllowed() throws {
        let harness = Harness()
        let engine = acknowledged(harness)
        let visitor = try XCTUnwrap(engine.visitorId)
        engine.setPushToken(Self.token)
        harness.transport.respond(204)
        engine.optOut()
        let removal = try XCTUnwrap(pushRequests(harness).last)
        XCTAssertEqual(pushRequests(harness).count, 2)
        XCTAssertEqual(removal.envelope, [
            "clientKey": .string("ck_ios_example"), "visitorId": .string(visitor), "platform": .string("ios"),
            "token": .null,
        ])
        XCTAssertNil(harness.store.values[AyumiKeys.push])
        let pending = try XCTUnwrap(stored(harness, AyumiKeys.pushRemoval))
        XCTAssertEqual(pending, ["v": .string(visitor), "p": .string("ios"), "t": .number(Double(harness.clock))])
        harness.transport.respond(204)
        XCTAssertEqual(harness.store.values, [AyumiKeys.consent: "denied"])
        engine.setPushToken(Self.otherToken)
        harness.advance(60000)
        XCTAssertEqual(pushRequests(harness).count, 2)
    }

    func testOptOutWithoutARegistrationSendsNothing() {
        let harness = Harness()
        let engine = acknowledged(harness)
        engine.setPushToken(nil)
        engine.optOut()
        harness.advance(60000)
        XCTAssertTrue(pushRequests(harness).isEmpty)
        XCTAssertEqual(harness.store.values, [AyumiKeys.consent: "denied"])
    }

    func testRemovalThatCannotBeSentIsSentAtALaterStart() throws {
        let harness = Harness()
        let engine = acknowledged(harness)
        let visitor = try XCTUnwrap(engine.visitorId)
        engine.setPushToken(Self.token)
        harness.transport.respond(204)
        engine.optOut()
        harness.transport.failNetwork()

        let later = Harness()
        later.store.values = harness.store.values
        later.clock = Harness.start + 6 * Self.day
        _ = later.engine()
        let removal = try XCTUnwrap(pushRequests(later).first)
        XCTAssertEqual(removal.envelope["visitorId"], .string(visitor))
        XCTAssertEqual(removal.envelope["token"], .null)
        later.transport.respond(204)
        XCTAssertEqual(later.store.values, [AyumiKeys.consent: "denied"])
    }

    func testRemovalIsDroppedAfterSevenDays() {
        let harness = Harness()
        harness.store.values = [
            AyumiKeys.consent: "denied",
            AyumiKeys.pushRemoval: AyumiJSON.object([
                "v": .string("0123456789abcdef"), "p": .string("ios"),
                "t": .number(Double(Harness.start - 7 * Self.day - 1)),
            ]).encoded(),
        ]
        _ = harness.engine()
        harness.advance(60000)
        XCTAssertTrue(harness.transport.sent.isEmpty)
        XCTAssertEqual(harness.store.values, [AyumiKeys.consent: "denied"])
    }

    func testMalformedRemovalIsDropped() {
        let harness = Harness()
        harness.store.values = [AyumiKeys.consent: "denied", AyumiKeys.pushRemoval: #"{"v":"bad id","t":1}"#]
        _ = harness.engine()
        XCTAssertTrue(harness.transport.sent.isEmpty)
        XCTAssertNil(harness.store.values[AyumiKeys.pushRemoval])
    }

    func testOptOutDuringARegistrationRemovesItOnceItIsStored() throws {
        let harness = Harness()
        let engine = acknowledged(harness)
        let visitor = try XCTUnwrap(engine.visitorId)
        engine.setPushToken(Self.token)
        engine.optOut()
        XCTAssertEqual(pushRequests(harness).count, 1)
        harness.transport.respond(204)
        XCTAssertNil(harness.store.values[AyumiKeys.push])
        let removal = try XCTUnwrap(pushRequests(harness).last)
        XCTAssertEqual(pushRequests(harness).count, 2)
        XCTAssertEqual(removal.envelope["visitorId"], .string(visitor))
        XCTAssertEqual(removal.envelope["token"], .null)
    }

    func testKeptOptOutBeforeStartSendsTheRemovalOnceDeliveryIsReleased() throws {
        let previous = Harness()
        let engine = acknowledged(previous)
        engine.setPushToken(Self.token)
        previous.transport.respond(204)

        let client = Ayumi()
        let harness = Harness()
        harness.store.values = previous.store.values
        client.optOut()
        let next = try XCTUnwrap(AyumiEngine.make(config: Harness.config(), environment: harness.environment()))
        harness.engines.append(next)
        client.queue.sync { client.boot(next, device: harness.device, foreground: true) }
        XCTAssertEqual(harness.transport.sent.count, 1)
        XCTAssertEqual(pushRequests(harness).first?.envelope["token"], .null)
    }

    // MARK: reset

    func testResetKeepsTheTokenAndMovesItToTheNewVisitor() throws {
        let harness = Harness()
        let engine = acknowledged(harness)
        engine.setPushToken(Self.token)
        harness.transport.respond(204)
        let first = try XCTUnwrap(engine.visitorId)
        engine.reset()
        let second = try XCTUnwrap(engine.visitorId)
        XCTAssertNotEqual(first, second)
        XCTAssertEqual(pushRequests(harness).count, 1)
        engine.record("a", [:])
        harness.advance(5000)
        harness.transport.respond(200)
        let moved = try XCTUnwrap(pushRequests(harness).last)
        XCTAssertEqual(pushRequests(harness).count, 2)
        XCTAssertEqual(moved.envelope["visitorId"], .string(second))
        XCTAssertEqual(moved.envelope["token"], .string(Self.token))
        harness.transport.respond(204)
        XCTAssertEqual(stored(harness, AyumiKeys.push)?["v"], .string(second))
    }

    // MARK: opens (§14.9)

    func testOpenIsRecordedWithItsTokenAndSentAtOnce() throws {
        let harness = Harness()
        let engine = acknowledged(harness)
        engine.pushOpened("aB3_-x.Yz9")
        let request = try XCTUnwrap(harness.transport.last)
        XCTAssertEqual(request.path, "/base/v1/events")
        XCTAssertEqual(request.types, ["push_open"])
        XCTAssertEqual(request.events.first?["token"], .string("aB3_-x.Yz9"))
    }

    func testOpenAfterTheSessionTimedOutStartsASession() {
        let harness = Harness()
        let engine = acknowledged(harness)
        let first = engine.session?.id
        harness.clock += 2 * 60 * 60 * 1000
        engine.pushOpened("aB3.Yz9")
        XCTAssertNotEqual(engine.session?.id, first)
        XCTAssertEqual(harness.transport.last?.types, ["session_start", "push_open"])
    }

    func testOpenIsProtectedWhenTheQueueOverflows() {
        XCTAssertTrue(AyumiRules.isProtectedEvent("push_open"))
        XCTAssertEqual(AyumiRules.overflowIndex(["push_open", "page_view", "custom"]), 1)
    }

    func testOpenWithoutConsentIsNotRecorded() {
        let harness = Harness()
        let engine = harness.engine { $0.requireConsent = true }
        engine.pushOpened("aB3.Yz9")
        XCTAssertTrue(engine.queue.isEmpty)
        XCTAssertTrue(harness.transport.sent.isEmpty)
    }

    func testOpenRulesFollowTheLinkRules() {
        let data: [String: Any] = ["ayumi": "aB3.Yz9", "ayumi_link": "exampleapp://offer/1"]
        XCTAssertEqual(AyumiRules.pushOpenData(data, linkSchemes: ["exampleapp"], allowHttpLinks: false).link,
            "exampleapp://offer/1")
        XCTAssertNil(AyumiRules.pushOpenData(data, linkSchemes: [], allowHttpLinks: false).link)
        XCTAssertTrue(AyumiRules.pushOpenData(data, linkSchemes: [], allowHttpLinks: false).record)
        let other: [String: Any] = ["title": "x", "ayumi_link": "exampleapp://offer/1"]
        XCTAssertFalse(AyumiRules.pushOpenData(other, linkSchemes: ["exampleapp"], allowHttpLinks: false).record)
        for bad in ["", "abc", "a.b.c", ".b", "a.", "a b.c", "a+b.c", 42] as [Any] {
            XCTAssertFalse(AyumiRules.pushOpenData(["ayumi": bad], linkSchemes: [], allowHttpLinks: false).record)
        }
        let long = String(repeating: "a", count: 512) + "." + String(repeating: "b", count: 512)
        XCTAssertFalse(AyumiRules.pushOpenData(["ayumi": long], linkSchemes: [], allowHttpLinks: false).record)
    }

    func testPublicOpenReturnsNoLinkBeforeStartButKeepsTheCall() throws {
        let client = Ayumi()
        let info: [AnyHashable: Any] = ["ayumi": "aB3.Yz9", "ayumi_link": "exampleapp://offer/1", 7: "ignored"]
        XCTAssertNil(client.pushOpened(info))
        XCTAssertNil(client.pushOpened(["aps": ["alert": "x"]]))
        let harness = Harness()
        let config = Harness.config { $0.linkSchemes = ["exampleapp"] }
        let engine = try XCTUnwrap(AyumiEngine.make(config: config, environment: harness.environment()))
        harness.engines.append(engine)
        client.queue.sync { client.boot(engine, device: harness.device, foreground: true) }
        XCTAssertEqual(engine.queue.map(\.type).filter { $0 == "push_open" }.count, 1)
        XCTAssertEqual(client.pushOpened(info), URL(string: "exampleapp://offer/1"))
        XCTAssertNil(client.pushOpened(["ayumi": "aB3.Yz9", "ayumi_link": "javascript:alert(1)"]))
        XCTAssertNil(client.pushOpened(["ayumi": "not a token", "ayumi_link": "exampleapp://offer/1"]))
        client.queue.sync {}
        XCTAssertEqual(harness.allSentTypes.filter { $0 == "push_open" }.count, 1)
        XCTAssertTrue(harness.links.isEmpty)
    }

    // MARK: log hygiene

    func testLogsNeverContainTokensDigestsOrVisitorIds() throws {
        let harness = Harness()
        let engine = acknowledged(harness) { $0.debug = true }
        let visitor = try XCTUnwrap(engine.visitorId)
        engine.setPushToken(Self.token)
        harness.transport.failNetwork()
        harness.advance(2000)
        harness.transport.respond(204)
        engine.pushOpened("openTok3n.s1gnature")
        harness.transport.respond(200)
        engine.setPushToken(Self.otherToken)
        harness.transport.respond(500)
        harness.advance(5000)
        harness.transport.respond(409)
        engine.optOut()
        harness.transport.respond(204)
        XCTAssertFalse(harness.logs.isEmpty)
        let secrets = [
            Self.token, Self.otherToken, AyumiRules.pushTokenDigest(Self.token),
            AyumiRules.pushTokenDigest(Self.otherToken), "openTok3n", "s1gnature", visitor,
        ]
        for line in harness.logs {
            for secret in secrets { XCTAssertFalse(line.contains(secret), line) }
        }
    }
}
