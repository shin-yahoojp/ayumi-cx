import Foundation
import XCTest

@testable import Ayumi

final class EngineTests: XCTestCase {
    func onScreen(
        _ harness: Harness, messages: [String] = [], change: (inout AyumiConfig) -> Void = { _ in }
    ) -> AyumiEngine {
        let engine = harness.engine(change)
        engine.screen("Home")
        harness.transport.respond(200, body: decisionBody(messages))
        return engine
    }

    // MARK: start-up and envelope

    func testColdStartQueuesSessionAndForegroundAndWaitsForFlushTimer() {
        let harness = Harness()
        let engine = harness.engine()
        XCTAssertEqual(engine.queue.map(\.type), ["session_start", "app_foreground"])
        XCTAssertTrue(harness.transport.sent.isEmpty)
        harness.advance(5000)
        XCTAssertEqual(harness.transport.sent.count, 1)
        XCTAssertEqual(harness.transport.last?.path, "/base/v1/events")
    }

    func testScreenSendsDecisionRequestWithFullEnvelope() throws {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        let request = try XCTUnwrap(harness.transport.last)
        XCTAssertEqual(request.url.absoluteString, "https://ayumi.example.com/base/v1/decide")
        let envelope = request.envelope
        XCTAssertEqual(envelope["clientKey"], .string("ck_ios_example"))
        XCTAssertEqual(envelope["platform"], .string("ios"))
        XCTAssertEqual(envelope["clientVersion"], .string("1.0.0"))
        XCTAssertEqual(envelope["clientTime"], .string(AyumiRules.formatTimestamp(Harness.start)))
        XCTAssertEqual(envelope["visitorId"]?.string, engine.visitorId)
        XCTAssertTrue(AyumiRules.validClientId(try XCTUnwrap(engine.visitorId)))
        XCTAssertEqual(envelope["device"], .object(harness.device))
        XCTAssertEqual(envelope["sessionId"]?.string, engine.session?.id)
        XCTAssertEqual(
            envelope["location"], .object(["kind": .string("screen"), "screen": .object(["name": .string("Home")])]))
        XCTAssertNil(envelope["previewCode"])
        XCTAssertEqual(request.types, ["session_start", "app_foreground", "screen_view"])
        for event in request.events {
            XCTAssertTrue(AyumiRules.validClientId(try XCTUnwrap(event["id"]?.string)))
            XCTAssertEqual(event["sessionId"]?.string, engine.session?.id)
            XCTAssertEqual(event["timestamp"], .string(AyumiRules.formatTimestamp(Harness.start)))
        }
        XCTAssertEqual(request.events[2]["screen"], .object(["name": .string("Home")]))
        XCTAssertEqual(Set(envelope.keys), [
            "clientKey", "visitorId", "platform", "clientVersion", "clientTime", "device", "events", "sessionId",
            "location",
        ])
    }

    func testClientTimeIsSetForEveryAttempt() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        harness.transport.failNetwork()
        harness.advance(1200)
        XCTAssertEqual(harness.transport.sent.count, 2)
        XCTAssertNotEqual(harness.transport.sent[0].envelope["clientTime"], harness.transport.sent[1].envelope["clientTime"])
        XCTAssertEqual(harness.transport.sent[0].events.map { $0["id"] }, harness.transport.sent[1].events.map { $0["id"] })
    }

    func testInvalidEndpointOrKeyLeavesClientInactive() {
        let harness = Harness()
        let insecure = AyumiConfig(endpoint: URL(string: "http://ayumi.example.com")!, clientKey: "ck")
        XCTAssertNil(AyumiEngine.make(config: insecure, environment: harness.environment()))
        let withQuery = AyumiConfig(endpoint: URL(string: "https://ayumi.example.com/?a=1")!, clientKey: "ck")
        XCTAssertNil(AyumiEngine.make(config: withQuery, environment: harness.environment()))
        let withUser = AyumiConfig(endpoint: URL(string: "https://user@ayumi.example.com")!, clientKey: "ck")
        XCTAssertNil(AyumiEngine.make(config: withUser, environment: harness.environment()))
        let badKey = AyumiConfig(endpoint: URL(string: "https://ayumi.example.com")!, clientKey: "ck with space")
        XCTAssertNil(AyumiEngine.make(config: badKey, environment: harness.environment()))
        let loopback = AyumiConfig(endpoint: URL(string: "http://127.0.0.1:8080")!, clientKey: "ck")
        XCTAssertNotNil(AyumiEngine.make(config: loopback, environment: harness.environment()))
        let localhost = AyumiConfig(endpoint: URL(string: "http://localhost:8080")!, clientKey: "ck")
        XCTAssertNotNil(AyumiEngine.make(config: localhost, environment: harness.environment()))
    }

    func testStorageThatCannotLoadKeepsClientInactive() {
        let harness = Harness()
        harness.store.loadSucceeds = false
        let engine = AyumiEngine.make(config: Harness.config(), environment: harness.environment())
        XCTAssertEqual(engine?.boot(device: [:], foreground: true), false)
    }

    // MARK: validation (CL-14)

    func testInvalidInputIsDroppedBeforeQueuing() {
        let harness = Harness()
        let engine = harness.engine()
        let before = engine.queue.count
        engine.record("ayumi_internal", [:])
        engine.record("1bad", [:])
        engine.record("ok", ["bad-key": .string("x")])
        engine.record("ok", ["n": .number(.infinity)])
        engine.record("ok", ["n": AyumiValue.int(Int.max).json])
        engine.record("ok", ["__proto__": .string("x")])
        engine.setUser("   ", nil, [:])
        engine.setUser("user-1", "bad proof", [:])
        engine.setUser("user-1", nil, ["note": .string(String(repeating: "x", count: 257))])
        engine.setProfile([:])
        XCTAssertEqual(engine.queue.count, before)
        engine.record("ok", ["n": AyumiValue.int(9_007_199_254_740_991).json, "d": AyumiValue.double(0.5).json])
        engine.setUser("  user-1  ", "proof.1", ["plan": .string("pro")])
        engine.setProfile(["plan": .string("pro")])
        XCTAssertEqual(engine.queue.suffix(2).map(\.type), ["user_link", "profile_set"])
        let custom = engine.queue.first { $0.type == "custom" }
        XCTAssertEqual(custom?.event["properties"], .object(["n": .number(9_007_199_254_740_991), "d": .number(0.5)]))
        let link = engine.queue.first { $0.type == "user_link" }
        XCTAssertEqual(link?.event["userId"], .string("user-1"))
        XCTAssertEqual(link?.event["proof"], .string("proof.1"))
        XCTAssertEqual(link?.event["profile"], .object(["plan": .string("pro")]))
    }

    func testUserLinkIsSentAtOnce() {
        let harness = Harness()
        let engine = harness.engine()
        engine.setUser("user-1", nil, [:])
        XCTAssertEqual(harness.transport.last?.types.last, "user_link")
    }

    // MARK: queue bounds and persistence (CL-07)

    func testQueueKeepsAtMostOneThousandEventsAndEvictsOrdinaryEventsFirst() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        harness.transport.respond(200, body: decisionBody([message(campaign: "cmp_a", variant: nil)]))
        harness.transport.respond(503)
        XCTAssertEqual(engine.state, .backoff)
        let exposure = engine.queue.first { $0.type == "campaign_exposure" }
        XCTAssertNotNil(exposure)
        for index in 0..<1100 { engine.record("tap", ["i": .number(Double(index))]) }
        XCTAssertEqual(engine.queue.count, 1000)
        XCTAssertTrue(engine.queue.contains { $0.id == exposure?.id })
        XCTAssertEqual(engine.queue.last?.event["properties"], .object(["i": .number(1099)]))
    }

    func testQueueIsBoundedBySerializedSize() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        harness.transport.respond(503)
        let note = String(repeating: "n", count: 1024)
        for _ in 0..<600 { engine.record("tap", ["a": .string(note), "b": .string(note)]) }
        let units = engine.queue.reduce(0) { $0 + $1.units } + engine.queue.count + 1
        XCTAssertLessThanOrEqual(units, AyumiRules.queueUnits)
        XCTAssertLessThan(engine.queue.count, 600)
    }

    func testQueueIsPersistedAtMostOncePerSecondAndRestored() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        harness.transport.respond(503)
        engine.record("a", [:])
        engine.record("b", [:])
        XCTAssertFalse(harness.store.writes.contains(AyumiKeys.queue))
        harness.advance(999)
        XCTAssertFalse(harness.store.writes.contains(AyumiKeys.queue))
        harness.advance(1)
        XCTAssertEqual(harness.store.writes.filter { $0 == AyumiKeys.queue }.count, 1)
        XCTAssertEqual(harness.store.storedQueue().count, engine.queue.count)

        let next = Harness()
        next.store.values = harness.store.values
        next.clock = harness.clock
        let restored = next.engine()
        XCTAssertEqual(restored.visitorId, engine.visitorId)
        XCTAssertEqual(restored.session?.id, engine.session?.id)
        XCTAssertEqual(Array(restored.queue.prefix(engine.queue.count).map(\.id)), engine.queue.map(\.id))
    }

    func testCorruptStoredStateIsIgnored() {
        let harness = Harness()
        harness.store.values = [
            AyumiKeys.visitor: "NOT-A-VALID-ID",
            AyumiKeys.session: "{\"id\":1}",
            AyumiKeys.queue: "[{\"v\":\"x\"},5,{\"v\":\"0123456789abcdef\",\"t\":1,\"e\":{\"id\":\"0123456789abcdef\",\"type\":\"evil\",\"sessionId\":\"0123456789abcdef\",\"timestamp\":\"t\"}}]",
            AyumiKeys.leave: "not json",
        ]
        let engine = harness.engine()
        XCTAssertNotEqual(engine.visitorId, "NOT-A-VALID-ID")
        XCTAssertEqual(engine.queue.map(\.type), ["session_start", "app_foreground"])
    }

    func testFailedQueueWriteEvictsAndRetriesOnce() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        harness.transport.respond(503)
        let count = engine.queue.count
        harness.store.failingWrites = 1
        engine.record("a", [:])
        harness.advance(1000)
        XCTAssertEqual(engine.queue.count, count)
        XCTAssertEqual(harness.store.storedQueue().count, count)

        harness.store.failingWrites = 2
        engine.record("b", [:])
        let newest = engine.queue.last?.id
        harness.advance(1000)
        XCTAssertFalse(engine.queue.contains { $0.id == newest })
        XCTAssertEqual(engine.queue.count, count - 1)
    }

    // MARK: delivery state machine (§14.2)

    func testSuccessRemovesBatchAndResetsFailures() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        harness.transport.failNetwork()
        XCTAssertEqual(engine.failures, 1)
        harness.advance(1200)
        harness.transport.respond(202, body: decisionBody([]))
        XCTAssertEqual(engine.failures, 0)
        XCTAssertTrue(engine.queue.isEmpty)
        XCTAssertEqual(engine.state, .idle)
    }

    func testRetryStatusesBackOffExponentially() {
        for status in [408, 429, 500, 503, 599] {
            let harness = Harness()
            let engine = harness.engine()
            engine.screen("Home")
            harness.transport.respond(status)
            XCTAssertEqual(engine.state, .backoff, "status \(status)")
            XCTAssertEqual(engine.queue.count, 3)
            let timer = harness.activeTimers.max { $0.due < $1.due }
            let delay = (timer?.due ?? 0) - harness.clock
            XCTAssertTrue((800...1200).contains(delay) || delay == 30000, "status \(status)")
            engine.flush()
            XCTAssertEqual(harness.transport.sent.count, 1, "a flush in backoff is ignored")
            harness.advance(1200)
            XCTAssertEqual(harness.transport.sent.count, 2)
            harness.transport.respond(status)
            XCTAssertEqual(engine.failures, 2)
            harness.advance(1500)
            XCTAssertEqual(harness.transport.sent.count, 2, "second delay is at least 1.6 s")
            harness.advance(1000)
            XCTAssertEqual(harness.transport.sent.count, 3)
        }
    }

    func testRetryAfterReplacesComputedDelay() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        harness.transport.respond(429, retryAfter: "20")
        harness.advance(19_999)
        XCTAssertEqual(harness.transport.sent.count, 1)
        harness.advance(4001)
        XCTAssertEqual(harness.transport.sent.count, 2)
        XCTAssertEqual(engine.state, .sending)
    }

    func testDropStatusesDiscardTheBatchAndClearTheDecision() {
        for status in [0, 301, 302, 307, 400, 401, 403, 404, 413, 415] {
            let harness = Harness()
            let engine = harness.engine()
            engine.screen("Home")
            harness.transport.respond(status, body: decisionBody([message(campaign: "cmp_a")]))
            XCTAssertTrue(engine.queue.isEmpty, "status \(status)")
            XCTAssertNil(engine.pending, "status \(status)")
            XCTAssertEqual(engine.failures, 0)
            XCTAssertTrue(harness.surfaces.isEmpty, "status \(status)")
        }
    }

    func testOneRequestInFlightAndFlushIsRemembered() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        engine.record("a", [:])
        engine.flush()
        XCTAssertEqual(harness.transport.sent.count, 1)
        harness.transport.respond(200, body: decisionBody([]))
        XCTAssertEqual(harness.transport.sent.count, 2)
        XCTAssertEqual(harness.transport.last?.types, ["custom"])
        XCTAssertEqual(harness.transport.last?.path, "/base/v1/events")
    }

    func testBatchesHoldAtMostTwentyEvents() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        harness.transport.respond(503)
        for _ in 0..<45 { engine.record("tap", [:]) }
        harness.advance(1200)
        XCTAssertEqual(harness.transport.last?.events.count, 20)
        XCTAssertEqual(harness.transport.last?.path, "/base/v1/events")
        harness.transport.respond(200)
        XCTAssertEqual(harness.transport.last?.events.count, 20)
        harness.transport.respond(200)
        XCTAssertEqual(harness.transport.last?.path, "/base/v1/decide")
    }

    func testEventsOlderThanSevenDaysAreNotSent() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        harness.transport.respond(503)
        harness.clock += AyumiRules.weekMs + 1
        harness.advance(1300)
        XCTAssertTrue(engine.queue.isEmpty)
        XCTAssertEqual(harness.transport.sent.count, 2)
        XCTAssertEqual(harness.transport.last?.types, [])
        XCTAssertEqual(harness.transport.last?.path, "/base/v1/decide")
    }

    func testDecisionExpiresAfterThirtySecondsAndEventsUseEventsEndpoint() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        harness.transport.failNetwork()
        harness.transport.sent.removeAll()
        harness.advance(30000)
        XCTAssertNil(engine.pending)
        if harness.transport.inFlight > 0 { harness.transport.failNetwork() }
        harness.advance(300_000)
        XCTAssertEqual(harness.transport.last?.path, "/base/v1/events")
        harness.transport.respond(200, body: decisionBody([message(campaign: "cmp_a")]))
        XCTAssertTrue(harness.surfaces.isEmpty)
    }

    // MARK: visitors, reset and stale responses (§4.7)

    func testResetKeepsQueuedEventsUnderTheirVisitorAndIgnoresStaleMessages() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        let oldVisitor = engine.visitorId
        engine.record("before", [:])
        engine.reset()
        XCTAssertNotEqual(engine.visitorId, oldVisitor)
        harness.transport.respond(200, body: decisionBody([message(campaign: "cmp_a")]))
        XCTAssertTrue(harness.surfaces.isEmpty, "the stale decision shows nothing")
        let second = harness.transport.last
        XCTAssertEqual(second?.visitorId, oldVisitor)
        XCTAssertEqual(second?.path, "/base/v1/events")
        XCTAssertEqual(second?.types, ["custom", "screen_leave"])
        harness.transport.respond(200)
        let third = harness.transport.last
        XCTAssertEqual(third?.visitorId, engine.visitorId)
        XCTAssertEqual(third?.path, "/base/v1/decide")
        XCTAssertEqual(third?.types, ["session_start", "screen_view"])
        XCTAssertNotEqual(third?.envelope["sessionId"], harness.transport.sent[0].envelope["sessionId"])
        harness.transport.respond(200, body: decisionBody([message(campaign: "cmp_a")]))
        XCTAssertEqual(harness.surfaces.count, 1)
    }

    func testResetRemovesVisibleMessagesWithoutEvents() {
        let harness = Harness()
        let engine = onScreen(harness, messages: [message(campaign: "cmp_a")])
        harness.surfaces[0].ready()
        let count = harness.allSentTypes.count + engine.queue.count
        engine.reset()
        XCTAssertTrue(harness.surfaces[0].disposed)
        let types = harness.allSentTypes.suffix(from: 0) + engine.queue.map(\.type)
        XCTAssertFalse(types.contains("campaign_dismiss"))
        XCTAssertGreaterThan(types.count, count)
    }

    // MARK: consent (§4.7)

    func testRequireConsentPersistsNothingAndSendsNothing() {
        let harness = Harness()
        let engine = harness.engine { $0.requireConsent = true }
        engine.screen("Home")
        engine.record("a", [:])
        engine.setUser("u", nil, [:])
        engine.flush()
        harness.advance(10000)
        XCTAssertTrue(harness.transport.sent.isEmpty)
        XCTAssertTrue(harness.store.values.isEmpty)
        XCTAssertNil(engine.visitorId)

        engine.optIn()
        XCTAssertEqual(harness.store.values[AyumiKeys.consent], "granted")
        XCTAssertEqual(harness.transport.last?.types, ["session_start", "screen_view"])
        XCTAssertEqual(harness.transport.last?.path, "/base/v1/decide")
    }

    func testOptInWhenAlreadyAllowedDoesNothingElse() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        let sent = harness.transport.sent.count
        engine.optIn()
        XCTAssertEqual(harness.transport.sent.count, sent)
        XCTAssertEqual(harness.store.values[AyumiKeys.consent], "granted")
    }

    func testOptOutDeletesEverythingButConsentAndMakesResponsesStale() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        engine.preview(true)
        engine.optOut()
        XCTAssertEqual(harness.store.values, [AyumiKeys.consent: "denied"])
        XCTAssertNil(engine.visitorId)
        XCTAssertNil(engine.previewCode)
        XCTAssertTrue(engine.queue.isEmpty)
        harness.transport.respond(200, body: decisionBody([message(campaign: "cmp_a")]))
        XCTAssertTrue(harness.surfaces.isEmpty)
        engine.record("a", [:])
        engine.screen("Other")
        harness.advance(60000)
        XCTAssertTrue(engine.queue.isEmpty)
        XCTAssertEqual(harness.store.values, [AyumiKeys.consent: "denied"])
    }

    func testDeniedConsentAtStartPurgesEarlierState() {
        let harness = Harness()
        harness.store.values = [
            AyumiKeys.consent: "denied", AyumiKeys.visitor: "0123456789abcdef", AyumiKeys.queue: "[]",
            AyumiKeys.session: "{}", AyumiKeys.leave: "{}",
        ]
        let engine = harness.engine()
        engine.screen("Home")
        XCTAssertEqual(harness.store.values, [AyumiKeys.consent: "denied"])
        XCTAssertTrue(harness.transport.sent.isEmpty)
    }

    func testConsentMatrix() {
        let cases: [(stored: String?, require: Bool, allowed: Bool)] = [
            (nil, false, true), (nil, true, false), ("granted", false, true), ("granted", true, true),
            ("denied", false, false), ("denied", true, false), ("garbage", false, true), ("garbage", true, false),
        ]
        for item in cases {
            let harness = Harness()
            if let stored = item.stored { harness.store.values[AyumiKeys.consent] = stored }
            let engine = harness.engine { $0.requireConsent = item.require }
            XCTAssertEqual(engine.allowed, item.allowed, "\(String(describing: item.stored)) \(item.require)")
            XCTAssertEqual(engine.visitorId != nil, item.allowed)
        }
    }

    func testOptInAfterOptOutStartsAFreshVisitor() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        let first = engine.visitorId
        engine.optOut()
        harness.transport.respond(200)
        engine.optIn()
        XCTAssertNotNil(engine.visitorId)
        XCTAssertNotEqual(engine.visitorId, first)
        XCTAssertEqual(harness.transport.last?.types, ["session_start", "screen_view"])
    }

    // MARK: sessions and lifecycle (§4.6, §14.4)

    func testColdStartWithinSessionKeepsSessionAndEnqueuesProvisionalLeave() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        harness.transport.respond(200, body: decisionBody([]))
        engine.background()
        XCTAssertNotNil(harness.store.values[AyumiKeys.leave])
        let session = engine.session?.id

        let next = Harness()
        next.store.values = harness.store.values
        next.clock = harness.clock + 60000
        let restarted = next.engine()
        XCTAssertEqual(restarted.session?.id, session)
        XCTAssertNil(next.store.values[AyumiKeys.leave])
        let types = restarted.queue.map(\.type)
        XCTAssertTrue(types.contains("screen_leave"))
        XCTAssertFalse(types.contains("session_start"))
        XCTAssertTrue(types.contains("app_foreground"))
        restarted.screen("Home")
        XCTAssertEqual(next.transport.last?.path, "/base/v1/decide")
    }

    func testColdStartAfterTimeoutStartsNewSession() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        harness.transport.respond(200, body: decisionBody([]))
        let next = Harness()
        next.store.values = harness.store.values
        next.clock = harness.clock + AyumiRules.sessionTimeoutMs
        let restarted = next.engine()
        XCTAssertNotEqual(restarted.session?.id, engine.session?.id)
        XCTAssertEqual(restarted.queue.map(\.type), ["session_start", "app_foreground"])
    }

    func testBackgroundThenForegroundWithinTimeout() {
        let harness = Harness()
        let engine = onScreen(harness)
        harness.advance(10000)
        engine.background()
        XCTAssertEqual(harness.transport.last?.types.first, "app_background")
        let leave = AyumiJSON.parse(harness.store.values[AyumiKeys.leave], maxUnits: 100000)?.objectValue
        XCTAssertEqual(leave?["e"]?.objectValue?["dwellMs"], .number(10000))
        harness.transport.respond(200)
        harness.advance(60000)
        engine.foreground()
        XCTAssertNil(harness.store.values[AyumiKeys.leave])
        XCTAssertEqual(engine.queue.map(\.type), ["app_foreground"])
        XCTAssertNil(engine.pending)
        harness.advance(5000)
        engine.screen("Next")
        let leaveEvent = engine.queue.first { $0.type == "screen_leave" } ?? harness.transport.last?.events
            .first { $0["type"] == .string("screen_leave") }
            .map { AyumiQueueEntry(visitorId: "0123456789abcdef", createdAtMs: 0, event: $0) }
        XCTAssertEqual(leaveEvent?.event["dwellMs"], .number(15000), "dwell pauses in the background")
    }

    func testActivationWithoutBackgroundEmitsNothing() {
        let harness = Harness()
        let engine = onScreen(harness)
        let count = engine.queue.count + harness.transport.sent.count
        engine.foreground()
        XCTAssertEqual(engine.queue.count + harness.transport.sent.count, count)
    }

    func testForegroundAfterTimeoutClosesMessagesAndStartsNewSession() {
        let harness = Harness()
        let engine = onScreen(harness, messages: [message(campaign: "cmp_a")])
        harness.surfaces[0].ready()
        harness.transport.respond(200)
        let oldSession = engine.session?.id
        engine.background()
        harness.transport.respond(200)
        harness.advance(AyumiRules.sessionTimeoutMs)
        engine.foreground()
        XCTAssertTrue(harness.surfaces[0].disposed)
        let closing = harness.transport.last
        XCTAssertEqual(closing?.path, "/base/v1/events")
        XCTAssertEqual(closing?.types, ["screen_leave", "campaign_dismiss"])
        XCTAssertEqual(closing?.events.first?["sessionId"]?.string, oldSession)
        XCTAssertEqual(closing?.events.last?["reason"], .string("navigation"))
        harness.transport.respond(200)
        let request = harness.transport.last
        XCTAssertEqual(request?.path, "/base/v1/decide")
        XCTAssertEqual(request?.types, ["session_start", "app_foreground", "screen_view"])
        XCTAssertNotEqual(request?.events.first?["sessionId"]?.string, oldSession)
        XCTAssertEqual(request?.envelope["sessionId"], request?.events.first?["sessionId"])
    }

    func testRecordingAfterTimeoutEndsLocationAndStartsNewSession() {
        let harness = Harness()
        let engine = onScreen(harness)
        harness.advance(AyumiRules.sessionTimeoutMs)
        engine.record("late", [:])
        XCTAssertEqual(harness.transport.last?.types, ["screen_leave", "session_start", "screen_view"])
        XCTAssertEqual(harness.transport.last?.path, "/base/v1/decide")
        XCTAssertNotEqual(harness.transport.last?.events[1]["sessionId"], harness.transport.last?.events[0]["sessionId"])
        XCTAssertEqual(engine.queue.map(\.type), ["screen_leave", "session_start", "screen_view", "custom"])
        XCTAssertEqual(engine.queue.last?.event["sessionId"]?.string, engine.session?.id)
    }

    func testAutoLifecycleOffSuppressesLifecycleEventsOnly() {
        let harness = Harness()
        let engine = harness.engine { $0.autoLifecycle = false }
        XCTAssertEqual(engine.queue.map(\.type), [])
        engine.screen("Home")
        XCTAssertEqual(harness.transport.last?.types, ["session_start", "screen_view"])
        harness.transport.respond(200)
        engine.background()
        XCTAssertNotNil(harness.store.values[AyumiKeys.leave])
        engine.foreground()
        XCTAssertTrue(engine.queue.isEmpty)
    }

    func testScreenStartedInBackgroundAsksForDecisionWhenActive() {
        let harness = Harness()
        let engine = harness.engine(foreground: false)
        XCTAssertTrue(engine.queue.isEmpty)
        engine.screen("Home")
        XCTAssertNil(engine.pending)
        harness.advance(5000)
        XCTAssertEqual(harness.transport.last?.path, "/base/v1/events")
        harness.transport.respond(200)
        engine.foreground()
        XCTAssertEqual(harness.transport.last?.path, "/base/v1/decide")
    }

    // MARK: screens (§14.4)

    func testSameScreenNameIsIgnoredAndChangeEmitsLeaveAndView() {
        let harness = Harness()
        let engine = onScreen(harness)
        harness.advance(2000)
        engine.screen("Home")
        XCTAssertNil(engine.pending)
        engine.screen("Cart")
        let request = harness.transport.last
        XCTAssertEqual(request?.types, ["screen_leave", "screen_view"])
        XCTAssertEqual(request?.events[0]["dwellMs"], .number(2000))
        XCTAssertEqual(request?.events[0]["screen"], .object(["name": .string("Home")]))
        XCTAssertEqual(request?.path, "/base/v1/decide")
    }

    func testOlderPendingDecisionIsClearedAndInFlightMessagesIgnored() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        engine.screen("Cart")
        harness.transport.respond(200, body: decisionBody([message(campaign: "cmp_a")]))
        XCTAssertTrue(harness.surfaces.isEmpty)
        XCTAssertEqual(harness.transport.last?.path, "/base/v1/decide")
        XCTAssertEqual(harness.transport.last?.envelope["location"]?.objectValue?["screen"], .object(["name": .string("Cart")]))
        harness.transport.respond(200, body: decisionBody([message(campaign: "cmp_a")]))
        XCTAssertEqual(harness.surfaces.count, 1)
    }

    // MARK: triggers and gate (§7.4, §7.6, §9.3)

    func testHoldoutEmitsExposureOnly() {
        let harness = Harness()
        let engine = onScreen(harness, messages: [message(campaign: "cmp_h", variant: nil, token: "t1")])
        XCTAssertTrue(harness.surfaces.isEmpty)
        XCTAssertEqual(harness.transport.last?.types, ["campaign_exposure"])
        XCTAssertEqual(harness.transport.last?.events[0]["token"], .string("t1"))
        XCTAssertNil(harness.transport.last?.events[0]["renderError"])
        _ = engine
    }

    func testImmediateVariantRendersAndCountsImpressionOnReady() {
        let harness = Harness()
        _ = onScreen(harness, messages: [message(campaign: "cmp_a", backdrop: true, dismissOnBackdrop: true)])
        XCTAssertEqual(harness.surfaces.count, 1)
        XCTAssertEqual(harness.surfaces[0].request.modal, true)
        XCTAssertTrue(harness.surfaces[0].request.document.hasPrefix("<!doctype html>"))
        XCTAssertEqual(harness.transport.sent.count, 1)
        harness.surfaces[0].ready()
        XCTAssertEqual(harness.surfaces[0].shown, [AyumiBridgeRect(x: 10, y: 20, width: 300, height: 200)])
        XCTAssertEqual(harness.transport.last?.types, ["campaign_impression"])
        harness.surfaces[0].ready()
        XCTAssertEqual(harness.surfaces[0].shown.count, 2)
        XCTAssertEqual(harness.transport.sent.count, 2, "a second ready is no second impression")
    }

    func testGateDiscardsSecondExclusiveAndReportsOccupiedPosition() {
        let harness = Harness()
        _ = onScreen(
            harness,
            messages: [
                message(campaign: "cmp_a", coexistence: "exclusive", position: "center"),
                message(campaign: "cmp_b", coexistence: "exclusive", position: "bottom"),
                message(campaign: "cmp_c", coexistence: "parallel", position: "center"),
                message(campaign: "cmp_d", coexistence: "parallel", position: "top"),
            ])
        XCTAssertEqual(harness.surfaces.count, 2)
        harness.transport.respond(200)
        let types = harness.allSentTypes
        XCTAssertEqual(types.filter { $0 == "campaign_exposure" }.count, 1)
        let occupied = harness.transport.sent.flatMap(\.events).first { $0["renderError"] == .string("occupied") }
        XCTAssertNotNil(occupied)
    }

    func testRenderFailureReportsUnsupportedLoadFailedAndTimeout() {
        let harness = Harness()
        harness.surfacesAvailable = false
        _ = onScreen(harness, messages: [message(campaign: "cmp_a")])
        XCTAssertEqual(harness.transport.last?.events.first?["renderError"], .string("unsupported"))

        let second = Harness()
        _ = onScreen(second, messages: [message(campaign: "cmp_a")])
        second.surfaces[0].callbacks.failed("load_failed")
        XCTAssertTrue(second.surfaces[0].disposed)
        XCTAssertEqual(second.transport.last?.events.first?["renderError"], .string("load_failed"))

        let third = Harness()
        _ = onScreen(third, messages: [message(campaign: "cmp_a")])
        third.advance(4999)
        XCTAssertFalse(third.surfaces[0].disposed)
        third.advance(1)
        XCTAssertTrue(third.surfaces[0].disposed)
        XCTAssertEqual(third.transport.last?.events.first?["renderError"], .string("timeout"))
        third.surfaces[0].ready()
        XCTAssertEqual(third.transport.sent.count, 2, "messages after removal are ignored")
    }

    func testFailureAfterReadyRemovesSurfaceWithoutEvent() {
        let harness = Harness()
        _ = onScreen(harness, messages: [message(campaign: "cmp_a")])
        harness.surfaces[0].ready()
        harness.transport.respond(200)
        let sent = harness.transport.sent.count
        harness.surfaces[0].callbacks.failed("load_failed")
        harness.advance(10000)
        XCTAssertTrue(harness.surfaces[0].disposed)
        XCTAssertEqual(harness.transport.sent.count, sent)
    }

    func testDwellTriggerCountsOnlyActiveTime() {
        let harness = Harness()
        let engine = onScreen(harness, messages: [message(campaign: "cmp_a", trigger: #"{"type":"dwell","seconds":10}"#)])
        harness.advance(4000)
        engine.background()
        harness.advance(60000)
        engine.foreground()
        harness.advance(5999)
        XCTAssertTrue(harness.surfaces.isEmpty)
        harness.advance(1)
        XCTAssertEqual(harness.surfaces.count, 1)
    }

    func testDwellAlreadyElapsedFiresOnArrival() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        harness.advance(3000)
        harness.transport.respond(200, body: decisionBody([message(campaign: "cmp_a", trigger: #"{"type":"dwell","seconds":2}"#)]))
        XCTAssertEqual(harness.surfaces.count, 1)
    }

    func testEventTriggerUsesRecentEventsAndLaterRecords() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        engine.record("added", ["qty": .number(1)])
        let trigger = #"{"type":"event","name":"added","conditions":[{"property":"qty","operator":"gte","value":2}]}"#
        harness.transport.respond(
            200,
            body: decisionBody([
                message(campaign: "cmp_a", trigger: trigger),
                message(
                    campaign: "cmp_b", coexistence: "parallel", trigger: #"{"type":"event","name":"added"}"#,
                    position: "top"),
            ]))
        XCTAssertEqual(harness.surfaces.count, 1, "the recent event matches only the trigger without conditions")
        engine.record("added", ["qty": .number(3)])
        XCTAssertEqual(harness.surfaces.count, 2)
        engine.record("added", ["qty": .number(5)])
        XCTAssertEqual(harness.surfaces.count, 2, "a fired trigger does not fire twice")
    }

    func testUnknownTriggerOrOperatorOrBadMessageIsIgnored() {
        let harness = Harness()
        _ = onScreen(
            harness,
            messages: [
                message(campaign: "cmp_a", trigger: #"{"type":"scroll","percent":50}"#),
                message(campaign: "cmp_b", trigger: #"{"type":"event","name":"x","conditions":[{"property":"a","operator":"regex","value":"."}]}"#),
                message(campaign: "cmp_c", position: "middle"),
                message(campaign: "bad id with space"),
                message(campaign: "cmp_e", token: ""),
                message(campaign: "cmp_f", trigger: #"{"type":"dwell","seconds":0}"#),
            ])
        XCTAssertTrue(harness.surfaces.isEmpty)
        XCTAssertEqual(harness.transport.sent.count, 1)
    }

    func testTriggersWaitWhileInBackground() {
        let harness = Harness()
        let engine = harness.engine()
        engine.screen("Home")
        engine.background()
        harness.transport.respond(200, body: decisionBody([message(campaign: "cmp_a")]))
        XCTAssertTrue(harness.surfaces.isEmpty)
        engine.foreground()
        XCTAssertEqual(harness.surfaces.count, 1)
    }

    // MARK: interaction and links (§8.6)

    func testCloseFromContentEmitsDismissAndRejectsInvalidBridgeMessages() {
        let harness = Harness()
        _ = onScreen(harness, messages: [message(campaign: "cmp_a")])
        let surface = harness.surfaces[0]
        surface.dismiss()
        XCTAssertFalse(surface.disposed, "dismiss before ready is ignored")
        surface.ready()
        harness.transport.respond(200)
        surface.callbacks.bridge(#"{"type":"ready","x":-1,"y":0,"width":1,"height":1}"#)
        surface.callbacks.bridge(#"{"type":"click","link":0}"#)
        surface.callbacks.bridge("not json")
        XCTAssertEqual(surface.shown.count, 1)
        XCTAssertEqual(harness.transport.sent.count, 2)
        surface.dismiss()
        XCTAssertTrue(surface.disposed)
        XCTAssertEqual(harness.transport.last?.types, ["campaign_dismiss"])
        XCTAssertEqual(harness.transport.last?.events[0]["reason"], .string("user"))
    }

    func testClickWithoutLinkKeepsMessageOpen() {
        let harness = Harness()
        _ = onScreen(harness, messages: [message(campaign: "cmp_a")])
        harness.surfaces[0].ready()
        harness.transport.respond(200)
        harness.surfaces[0].click(label: "more")
        XCTAssertFalse(harness.surfaces[0].disposed)
        XCTAssertEqual(harness.transport.last?.types, ["campaign_click"])
        XCTAssertEqual(harness.transport.last?.events[0]["label"], .string("more"))
    }

    func testClickWithLinkClosesAndOpensOnlyAllowedLinks() {
        let links = ["https://shop.example.com/sale", "javascript:alert(1)", "exampleapp://open", "http://shop.example.com/"]
        let harness = Harness()
        _ = onScreen(harness, messages: [message(campaign: "cmp_a", links: links)]) { $0.linkSchemes = ["exampleapp"] }
        harness.surfaces[0].ready()
        harness.transport.respond(200)
        harness.surfaces[0].click(label: "cta", link: 0)
        XCTAssertTrue(harness.surfaces[0].disposed)
        XCTAssertEqual(harness.links, [URL(string: "https://shop.example.com/sale")!])
        XCTAssertEqual(harness.transport.last?.types, ["campaign_click"])

        for (index, expected) in [(1, false), (2, true), (3, false)] {
            let other = Harness()
            _ = onScreen(other, messages: [message(campaign: "cmp_a", links: links)]) { $0.linkSchemes = ["exampleapp"] }
            other.surfaces[0].ready()
            other.surfaces[0].click(link: index)
            XCTAssertTrue(other.surfaces[0].disposed)
            XCTAssertEqual(other.links.isEmpty, !expected, links[index])
        }
    }

    func testBackdropClosesOnlyWhenAllowed() {
        let harness = Harness()
        _ = onScreen(harness, messages: [message(campaign: "cmp_a", backdrop: true, dismissOnBackdrop: false)])
        harness.surfaces[0].ready()
        harness.surfaces[0].callbacks.backdrop()
        XCTAssertFalse(harness.surfaces[0].disposed)

        let second = Harness()
        _ = onScreen(second, messages: [message(campaign: "cmp_a", backdrop: true, dismissOnBackdrop: true)])
        second.surfaces[0].ready()
        second.transport.respond(200)
        second.surfaces[0].callbacks.backdrop()
        XCTAssertTrue(second.surfaces[0].disposed)
        XCTAssertEqual(second.transport.last?.events[0]["reason"], .string("user"))
    }

    func testScreenChangeClosesVisibleMessagesWithNavigationReason() {
        let harness = Harness()
        let engine = onScreen(harness, messages: [message(campaign: "cmp_a"), message(campaign: "cmp_b", trigger: #"{"type":"dwell","seconds":60}"#, position: "top")])
        harness.surfaces[0].ready()
        harness.transport.respond(200)
        engine.screen("Cart")
        XCTAssertTrue(harness.surfaces[0].disposed)
        XCTAssertEqual(harness.transport.last?.types, ["screen_leave", "campaign_dismiss"])
        XCTAssertEqual(harness.transport.last?.events.last?["reason"], .string("navigation"))
        harness.transport.respond(200)
        XCTAssertEqual(harness.transport.last?.types, ["screen_view"])
        harness.transport.respond(200, body: decisionBody([]))
        harness.advance(120_000)
        XCTAssertEqual(harness.surfaces.count, 1, "armed triggers of the old screen are discarded")
    }

    // MARK: preview pairing (§7.10)

    func testPreviewPairingSendsCodeAndShowsSystemMessageWithoutEvents() throws {
        let harness = Harness()
        let engine = onScreen(harness)
        engine.preview(true)
        let code = try XCTUnwrap(engine.previewCode)
        XCTAssertEqual(code.count, 10)
        XCTAssertTrue(code.allSatisfy { "ABCDEFGHJKMNPQRSTVWXYZ23456789".contains($0) })
        XCTAssertEqual(harness.transport.last?.envelope["previewCode"], .string(code))
        XCTAssertEqual(harness.transport.last?.path, "/base/v1/decide")
        harness.transport.respond(
            200, body: decisionBody([message(campaign: "ayumi:pairing", variant: "system", token: "", coexistence: "parallel", system: "pairing")]))
        XCTAssertEqual(harness.surfaces.count, 1)
        harness.surfaces[0].ready()
        harness.surfaces[0].click(label: "x")
        XCTAssertEqual(harness.transport.sent.count, 2, "system messages emit no events")
        harness.surfaces[0].dismiss()
        XCTAssertNil(engine.previewCode)
        XCTAssertTrue(harness.surfaces[0].disposed)
        XCTAssertEqual(harness.transport.last?.path, "/base/v1/decide")
        XCTAssertNil(harness.transport.last?.envelope["previewCode"])
    }

    func testPreviewWithoutConsentWarnsInEveryBuild() {
        let harness = Harness()
        let engine = harness.engine { $0.requireConsent = true }
        engine.preview(true)
        XCTAssertEqual(harness.logs.count, 1)
        XCTAssertTrue(harness.transport.sent.isEmpty)
    }

    func testDebugLogsNeverContainIdentifiersOrBodies() {
        let harness = Harness()
        let engine = onScreen(harness, messages: [message(campaign: "cmp_a")]) { $0.debug = true }
        engine.setUser("secret-user", "proof.value", ["email_band": .string("hidden")])
        XCTAssertFalse(harness.logs.isEmpty)
        let joined = harness.logs.joined(separator: "\n")
        for secret in ["secret-user", "proof.value", "hidden", engine.visitorId ?? "?", "ck_ios_example", "tok.en-1"] {
            XCTAssertFalse(joined.contains(secret), secret)
        }
    }

    func testNoLogsWithoutDebug() {
        let harness = Harness()
        let engine = onScreen(harness, messages: [message(campaign: "cmp_a")])
        engine.record("bad name", [:])
        XCTAssertTrue(harness.logs.isEmpty)
    }
}
