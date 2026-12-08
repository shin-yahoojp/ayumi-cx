package ayumi

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EngineTest {
    private val day = 24L * 60 * 60 * 1000

    @Test
    fun coldStartSendsOneDecisionRequestWithTheWholeEnvelope() {
        val h = Harness().boot()
        assertEquals(listOf("session_start", "app_foreground"), h.queuedTypes())
        assertTrue(h.transport.requests.isEmpty())
        h.engine.screen("Home")
        val request = h.transport.last
        assertEquals("https://ayumi.example.com/v1/decide", request.url)
        assertEquals(listOf("session_start", "app_foreground", "screen_view"), request.types)
        val envelope = request.envelope
        assertEquals(
            setOf("clientKey", "visitorId", "platform", "clientVersion", "clientTime", "device", "events", "sessionId", "location"),
            envelope.keys,
        )
        assertEquals(Json.Str(h.config.clientKey), envelope["clientKey"])
        assertEquals(Json.Str(h.engine.visitorId!!), envelope["visitorId"])
        assertEquals(Json.Str("android"), envelope["platform"])
        assertEquals(Json.Str("1.0.0"), envelope["clientVersion"])
        assertEquals(Json.Str("2026-12-01T09:30:00.000Z"), envelope["clientTime"])
        assertEquals(Json.Str(h.engine.session!!.id), envelope["sessionId"])
        assertEquals(Json.obj("kind" to Json.Str("screen"), "screen" to Json.obj("name" to Json.Str("Home"))), envelope["location"])
        val device = envelope["device"]!!.fieldsOrNull!!
        assertEquals(Json.Str("mobile"), device["deviceType"])
        assertEquals(Json.Str("ja-JP"), device["locale"])
        assertEquals(Json.Str("Asia/Tokyo"), device["timezone"])
        assertEquals(Json.Str("2.4.0"), device["appVersion"])
        assertEquals(Json.Str("15"), device["osVersion"])
        val ids = request.events.map { it["id"]!!.string!! }
        assertEquals(3, ids.toSet().size)
        for (event in request.events) {
            assertTrue(AyumiRules.validClientId(event["id"]!!.string!!))
            assertEquals(Json.Str(h.engine.session!!.id), event["sessionId"])
            assertEquals(Json.Str("2026-12-01T09:30:00.000Z"), event["timestamp"])
        }
        assertEquals(Json.obj("name" to Json.Str("Home")), request.events[2]["screen"])
        h.transport.respond(body = decisionBody())
        assertTrue(h.engine.queue.isEmpty())
        assertNull(h.engine.pending)
        assertEquals(1, h.transport.requests.size)
    }

    @Test
    fun theEndpointKeepsItsPathAndRejectsUnsafeForms() {
        assertEquals("https://ayumi.example.com/base", AyumiRules.validateEndpoint("https://ayumi.example.com/base//"))
        assertEquals("https://ayumi.example.com", AyumiRules.validateEndpoint("HTTPS://ayumi.example.com/"))
        assertEquals("http://127.0.0.1:8080", AyumiRules.validateEndpoint("http://127.0.0.1:8080"))
        assertEquals("http://localhost:3000", AyumiRules.validateEndpoint("http://localhost:3000"))
        assertEquals("http://[::1]:3000", AyumiRules.validateEndpoint("http://[::1]:3000"))
        for (bad in listOf(
            "http://ayumi.example.com",
            "http://127.0.0.256",
            "http://127.0.0.1.example.com",
            "https://user@ayumi.example.com",
            "https://ayumi.example.com?x=1",
            "https://ayumi.example.com#top",
            "ftp://ayumi.example.com",
            "https://",
            "https://ayumi.example.com/a b",
            "ayumi.example.com",
            "",
        )) {
            assertNull(bad, AyumiRules.validateEndpoint(bad))
        }
        val env = Harness().environment
        assertNull(AyumiEngine.make(AyumiConfig(endpoint = "http://ayumi.example.com", clientKey = "ck"), env))
        assertNull(AyumiEngine.make(AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = ""), env))
        assertNull(AyumiEngine.make(AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = "a b"), env))
        assertNotNull(AyumiEngine.make(AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = "ck_android_x"), env))
    }

    @Test
    fun anUnavailableStoreLeavesTheClientInactive() {
        val h = Harness()
        h.store.loadable = false
        assertFalse(h.engine.boot(Json.Obj(emptyMap()), true))
    }

    @Test
    fun retriesBackOffWithJitterAndSetClientTimeOnEveryAttempt() {
        val h = Harness().boot()
        h.engine.screen("Home")
        val first = h.transport.last
        h.transport.respond(503)
        assertEquals(AyumiTransportState.BACKOFF, h.engine.state)
        assertEquals(1, h.engine.failures)
        h.timers.advance(799)
        assertEquals(1, h.transport.requests.size)
        h.timers.advance(401)
        assertEquals(2, h.transport.requests.size)
        val second = h.transport.last
        assertEquals(first.events.map { it["id"] }, second.events.map { it["id"] })
        assertNotEquals(first.envelope["clientTime"], second.envelope["clientTime"])
        assertEquals("/v1/decide", second.path)
        h.transport.respond(429, retryAfter = " 7 ")
        h.timers.advance(6_999)
        assertEquals(2, h.transport.requests.size)
        h.timers.advance(1_401)
        assertEquals(3, h.transport.requests.size)
        h.transport.failNetwork()
        assertEquals(3, h.engine.failures)
        h.timers.advance(4_800)
        assertEquals(4, h.transport.requests.size)
        h.transport.respond(body = decisionBody())
        assertEquals(0, h.engine.failures)
        assertTrue(h.engine.queue.isEmpty())
    }

    @Test
    fun aRequestWithoutAnswerTimesOutAfterTenSecondsAndALateAnswerIsIgnored() {
        val h = Harness().boot()
        h.engine.screen("Home")
        val request = h.transport.last
        h.timers.advance(9_999)
        assertFalse(request.cancelled)
        h.timers.advance(1)
        assertTrue(request.cancelled)
        assertEquals(AyumiTransportState.BACKOFF, h.engine.state)
        request.completion(AyumiResponse(200, null, decisionBody(message())))
        assertEquals(AyumiTransportState.BACKOFF, h.engine.state)
        assertEquals(3, h.engine.queue.size)
        assertTrue(h.surfaces.isEmpty())
    }

    @Test
    fun statusesThatDropTheBatchClearTheDecision() {
        for (status in listOf(302, 400, 401, 403, 404, 413, 415)) {
            val h = Harness().boot()
            h.engine.screen("Home")
            h.transport.respond(status, body = decisionBody(message()))
            assertTrue("status $status", h.engine.queue.isEmpty())
            assertNull("status $status", h.engine.pending)
            assertEquals("status $status", 0, h.engine.failures)
            assertEquals("status $status", AyumiTransportState.IDLE, h.engine.state)
            assertTrue("status $status", h.surfaces.isEmpty())
        }
        for (status in listOf(408, 429, 500, 503, 599)) {
            val h = Harness().boot()
            h.engine.screen("Home")
            h.transport.respond(status)
            assertEquals("status $status", 3, h.engine.queue.size)
            assertEquals("status $status", AyumiTransportState.BACKOFF, h.engine.state)
        }
    }

    @Test
    fun flushIsRequestedByTimerByTwentyEventsByProtectedEventsAndByFlush() {
        val h = Harness().boot()
        h.engine.record("viewed", mapOf("n" to Json.Num(1.0)))
        assertTrue(h.transport.requests.isEmpty())
        h.timers.advance(5_000)
        assertEquals(1, h.transport.requests.size)
        assertEquals("/v1/events", h.transport.last.path)
        h.transport.respond()
        repeat(19) { h.engine.record("viewed", emptyMap()) }
        assertEquals(1, h.transport.requests.size)
        h.engine.record("viewed", emptyMap())
        assertEquals(2, h.transport.requests.size)
        assertEquals(20, h.transport.last.events.size)
        h.transport.respond()
        h.engine.setUser("user-42", null, emptyMap())
        assertEquals(3, h.transport.requests.size)
        assertEquals(listOf("user_link"), h.transport.last.types)
        h.transport.respond()
        h.engine.record("viewed", emptyMap())
        h.engine.flush()
        assertEquals(4, h.transport.requests.size)
    }

    @Test
    fun aFlushDuringSendingIsRememberedAndBackoffIgnoresIt() {
        val h = Harness().boot()
        h.engine.flush()
        assertEquals(1, h.transport.requests.size)
        h.engine.record("a", emptyMap())
        h.engine.flush()
        assertEquals(1, h.transport.requests.size)
        h.transport.respond()
        assertEquals(2, h.transport.requests.size)
        h.transport.respond(500)
        h.engine.record("b", emptyMap())
        h.engine.flush()
        assertEquals(2, h.transport.requests.size)
    }

    @Test
    fun theQueueKeepsAtMostOneThousandEventsAndEvictsTheOldestOrdinaryOne() {
        val h = Harness().boot()
        h.engine.setUser("user-1", null, emptyMap())
        h.transport.respond(500)
        assertEquals(AyumiTransportState.BACKOFF, h.engine.state)
        repeat(1005) { h.engine.record("tick", mapOf("seq" to Json.Num(it.toDouble()))) }
        assertEquals(1000, h.engine.queue.size)
        assertEquals("user_link", h.engine.queue[0].type)
        val firstCustom = h.engine.queue.first { it.type == "custom" }
        assertEquals(Json.obj("seq" to Json.Num(6.0)), firstCustom.event["properties"])
    }

    @Test
    fun theQueueKeepsAtMostHalfAMegaUnitOfSerializedJson() {
        val h = Harness().boot()
        h.engine.flush()
        h.transport.respond(500)
        val note = "x".repeat(1024)
        repeat(600) { h.engine.record("note", mapOf("text" to Json.Str(note))) }
        val serialized = h.engine.queue.sumOf { it.units } + h.engine.queue.size + 1
        assertTrue(serialized <= AyumiRules.QUEUE_UNITS)
        assertTrue(h.engine.queue.size in 300..500)
        h.timers.advance(1_000)
        assertTrue(h.store.values[AyumiKeys.QUEUE]!!.length <= AyumiRules.QUEUE_UNITS)
    }

    @Test
    fun whenEveryEventIsProtectedTheOldestIsDropped() {
        val h = Harness().boot()
        h.engine.flush()
        h.transport.respond(500)
        repeat(1001) { h.engine.setUser("user-$it", null, emptyMap()) }
        assertEquals(1000, h.engine.queue.size)
        assertEquals(Json.Str("user-1"), h.engine.queue.first { it.type == "user_link" }.event["userId"])
    }

    @Test
    fun aFailedQueueWriteEvictsAndWritesOnceMore() {
        val h = Harness().boot()
        h.engine.record("a", emptyMap())
        h.engine.record("b", emptyMap())
        h.store.failingWrites = 1
        h.timers.advance(1_000)
        assertEquals(3, h.engine.queue.size)
        assertEquals(h.engine.queue.map { Json.Str(it.id) }, h.store.storedQueue().map { it.fieldsOrNull!!["e"]!!.fieldsOrNull!!["id"] })
    }

    @Test
    fun aQueueThatCannotBeStoredDropsTheNewEvent() {
        val h = Harness(config = Harness().config.copy(debug = true)).boot()
        h.engine.record("a", emptyMap())
        h.engine.record("b", emptyMap())
        val newest = h.engine.queue.last().id
        h.store.failQueueWrites = true
        h.timers.advance(1_000)
        assertEquals(2, h.engine.queue.size)
        assertTrue(h.engine.queue.none { it.id == newest })
        assertTrue(h.logs.any { it.contains("the queue could not be stored") })
    }

    @Test
    fun theQueueIsPersistedAtMostOncePerSecondAndRestored() {
        val first = Harness().boot()
        first.engine.screen("Home")
        first.transport.respond(500)
        first.engine.record("added", mapOf("plan" to Json.Str("pro")))
        assertNull(first.store.values[AyumiKeys.QUEUE])
        first.timers.advance(999)
        assertNull(first.store.values[AyumiKeys.QUEUE])
        first.timers.advance(1)
        assertEquals(4, first.store.storedQueue().size)
        val ids = first.engine.queue.map { it.id }
        first.timers.advance(60_000)
        val second = Harness(store = first.store, timers = first.timers).boot()
        assertEquals(first.engine.visitorId, second.engine.visitorId)
        assertEquals(first.engine.session!!.id, second.engine.session!!.id)
        assertEquals(ids, second.engine.queue.take(4).map { it.id })
        assertEquals(listOf("app_foreground"), second.engine.queue.drop(4).map { it.type })
    }

    @Test
    fun invalidStoredStateIsIgnored() {
        val h = Harness()
        val valid = AyumiQueueEntry(
            "0f1e2d3c-4b5a-4968-8776-655443322110",
            START_MS,
            linkedMapOf(
                "id" to Json.Str("11111111-2222-4333-8444-555555555555"),
                "timestamp" to Json.Str("2026-12-01T09:30:00.000Z"),
                "sessionId" to Json.Str("22222222-2222-4333-8444-555555555555"),
                "type" to Json.Str("custom"),
                "name" to Json.Str("kept"),
            ),
        )
        h.store.values[AyumiKeys.QUEUE] = "[{\"v\":\"bad\"},7,{\"v\":\"0f1e2d3c-4b5a-4968-8776-655443322110\",\"t\":1,\"e\":{\"type\":\"nope\"}},${valid.stored}]"
        h.store.values[AyumiKeys.VISITOR] = "NOT-A-VALID-ID"
        h.store.values[AyumiKeys.SESSION] = "{\"id\":\"short\",\"last\":1}"
        h.store.values[AyumiKeys.CONSENT] = "maybe"
        h.boot()
        assertEquals("kept", h.engine.queue[0].event["name"]!!.string)
        assertEquals("unset", h.engine.consent)
        assertNotEquals("NOT-A-VALID-ID", h.engine.visitorId)
        assertEquals(listOf("custom", "session_start", "app_foreground"), h.queuedTypes())
    }

    @Test
    fun eventsOlderThanSevenDaysAreRemovedWhenABatchIsBuilt() {
        val h = Harness()
        val old = AyumiQueueEntry(
            "0f1e2d3c-4b5a-4968-8776-655443322110",
            START_MS - 7 * day - 1,
            linkedMapOf(
                "id" to Json.Str("11111111-2222-4333-8444-555555555555"),
                "timestamp" to Json.Str("2026-11-24T09:29:59.999Z"),
                "sessionId" to Json.Str("22222222-2222-4333-8444-555555555555"),
                "type" to Json.Str("custom"),
                "name" to Json.Str("stale"),
            ),
        )
        h.store.values[AyumiKeys.QUEUE] = "[${old.stored}]"
        h.boot()
        h.engine.screen("Home")
        assertEquals(listOf("session_start", "app_foreground", "screen_view"), h.transport.last.types)
        assertEquals("/v1/decide", h.transport.last.path)
    }

    @Test
    fun requireConsentKeepsEverythingOutOfStorageUntilOptIn() {
        val h = Harness(config = Harness().config.copy(requireConsent = true))
        h.store.values[AyumiKeys.VISITOR] = "0f1e2d3c-4b5a-4968-8776-655443322110"
        h.store.values[AyumiKeys.QUEUE] = "[]"
        h.boot()
        h.engine.screen("Home")
        h.engine.record("added", emptyMap())
        h.engine.setUser("user-1", null, emptyMap())
        h.engine.flush()
        h.timers.advance(60_000)
        assertTrue(h.transport.requests.isEmpty())
        assertTrue(h.store.values.isEmpty())
        assertNull(h.engine.visitorId)
        h.engine.optIn()
        assertEquals("granted", h.store.values[AyumiKeys.CONSENT])
        assertNotNull(h.engine.visitorId)
        assertEquals(listOf("session_start", "screen_view"), h.transport.last.types)
        assertEquals("/v1/decide", h.transport.last.path)
    }

    @Test
    fun optOutDeletesEverythingAndMakesTheInFlightResponseStale() {
        val h = Harness().boot()
        h.engine.screen("Home")
        h.engine.preview(true)
        h.engine.optOut()
        assertEquals(mapOf(AyumiKeys.CONSENT to "denied"), h.store.values)
        assertTrue(h.engine.queue.isEmpty())
        assertNull(h.engine.visitorId)
        assertNull(h.engine.session)
        assertNull(h.engine.previewCode)
        h.transport.respond(body = decisionBody(message()))
        assertTrue(h.surfaces.isEmpty())
        h.engine.record("after", emptyMap())
        h.engine.screen("Next")
        h.timers.advance(60_000)
        assertEquals(1, h.transport.requests.size)
        assertEquals(mapOf(AyumiKeys.CONSENT to "denied"), h.store.values)

        val restarted = Harness(store = h.store, timers = h.timers).boot()
        assertEquals("denied", restarted.engine.consent)
        assertTrue(restarted.engine.queue.isEmpty())
        restarted.engine.screen("Home")
        assertTrue(restarted.transport.requests.isEmpty())
    }

    @Test
    fun optInWhenAlreadyAllowedOnlyStoresTheConsent() {
        val h = Harness().boot()
        h.engine.screen("Home")
        h.transport.respond(body = decisionBody())
        h.engine.optIn()
        assertEquals("granted", h.store.values[AyumiKeys.CONSENT])
        assertEquals(1, h.transport.requests.size)
        assertTrue(h.engine.queue.isEmpty())
    }

    @Test
    fun resetKeepsQueuedEventsUnderTheVisitorTheyWereCreatedWith() {
        val h = Harness().boot()
        h.engine.screen("Home")
        h.transport.respond(body = decisionBody())
        val before = h.engine.visitorId!!
        val oldSession = h.engine.session!!.id
        h.engine.record("added", emptyMap())
        h.engine.reset()
        val after = h.engine.visitorId!!
        assertNotEquals(before, after)
        assertEquals(after, h.store.values[AyumiKeys.VISITOR])
        val first = h.transport.last
        assertEquals("/v1/events", first.path)
        assertEquals(Json.Str(before), first.envelope["visitorId"])
        assertEquals(listOf("custom", "screen_leave"), first.types)
        assertTrue(first.events.all { it["sessionId"] == Json.Str(oldSession) })
        h.transport.respond()
        val second = h.transport.last
        assertEquals("/v1/decide", second.path)
        assertEquals(Json.Str(after), second.envelope["visitorId"])
        assertEquals(listOf("session_start", "screen_view"), second.types)
        assertNotEquals(Json.Str(oldSession), second.envelope["sessionId"])
    }

    @Test
    fun aDecisionAnsweredAfterResetIsStaleButItsEventsAreAcknowledged() {
        val h = Harness().boot()
        h.engine.screen("Home")
        val inFlight = h.transport.last
        h.engine.reset()
        h.transport.respond(body = decisionBody(message()))
        assertTrue(inFlight.answered)
        assertTrue(h.surfaces.isEmpty())
        assertTrue(h.engine.queue.none { it.id in inFlight.events.map { e -> e["id"]!!.string } })
        assertEquals(listOf("screen_leave"), h.transport.last.types)
        h.transport.respond()
        assertEquals("/v1/decide", h.transport.last.path)
        h.transport.respond(body = decisionBody(message()))
        assertEquals(1, h.surfaces.size)
    }

    @Test
    fun aPendingDecisionExpiresAfterThirtySeconds() {
        val h = Harness().boot()
        h.engine.screen("Home")
        while (h.timers.now < START_MS + 31_000) {
            if (h.transport.open != null) h.transport.failNetwork()
            h.timers.advance(250)
        }
        assertNull(h.engine.pending)
        while (h.transport.open == null) h.timers.advance(1_000)
        assertEquals("/v1/events", h.transport.last.path)
        assertNull(h.transport.last.envelope["location"])
    }

    @Test
    fun aDecisionBehindAnotherVisitorsBatchIsSentRightAfterIt() {
        val h = Harness().boot()
        h.engine.screen("Home")
        h.transport.respond(body = decisionBody())
        h.engine.record("x", emptyMap())
        h.engine.reset()
        h.transport.respond()
        assertEquals("/v1/decide", h.transport.last.path)
    }

    @Test
    fun backgroundStoresAProvisionalLeaveAndFlushes() {
        val h = Harness().boot()
        h.engine.screen("Home")
        h.transport.respond(body = decisionBody())
        h.timers.advance(5_000)
        h.engine.background()
        assertEquals(listOf("app_background"), h.transport.last.types)
        val leave = AyumiQueueEntry.parse(Json.parse(h.store.values[AyumiKeys.LEAVE], Int.MAX_VALUE))!!
        assertEquals("screen_leave", leave.type)
        assertEquals(Json.Num(5_000.0), leave.event["dwellMs"])
        assertNotNull(h.store.values[AyumiKeys.QUEUE])
        h.engine.background()
        assertEquals(1, h.engine.queue.count { it.type == "app_background" })
    }

    @Test
    fun foregroundWithinTheTimeoutResumesWithoutAScreenView() {
        val h = Harness().boot()
        h.engine.screen("Home")
        h.transport.respond(body = decisionBody())
        h.timers.advance(5_000)
        h.engine.background()
        h.transport.respond()
        h.timers.advance(60_000)
        h.engine.foreground()
        assertNull(h.store.values[AyumiKeys.LEAVE])
        assertEquals(listOf("app_foreground"), h.queuedTypes())
        assertNull(h.engine.pending)
        h.timers.advance(5_000)
        h.transport.respond()
        h.engine.foreground()
        assertTrue(h.engine.queue.isEmpty())
        h.engine.screen("Cart")
        val leave = h.transport.last.events.first { it["type"] == Json.Str("screen_leave") }
        assertEquals(Json.Num(10_000.0), leave["dwellMs"])
    }

    @Test
    fun foregroundAfterTheTimeoutStartsANewSessionAndClosesMessages() {
        val h = Harness().boot()
        h.engine.screen("Home")
        val oldSession = h.engine.session!!.id
        h.transport.respond(body = decisionBody(message()))
        h.surfaces[0].ready()
        h.acknowledge()
        h.engine.background()
        h.acknowledge()
        h.timers.advance(31 * 60_000L)
        h.engine.foreground()
        assertTrue(h.surfaces[0].disposed)
        val request = h.transport.last
        assertEquals("/v1/events", request.path)
        assertEquals(listOf("screen_leave", "campaign_dismiss"), request.types)
        assertEquals(Json.Str("navigation"), request.events[1]["reason"])
        assertTrue(request.events.all { it["sessionId"] == Json.Str(oldSession) })
        h.transport.respond()
        val decide = h.transport.last
        assertEquals("/v1/decide", decide.path)
        assertEquals(listOf("session_start", "app_foreground", "screen_view"), decide.types)
        assertNotEquals(Json.Str(oldSession), decide.envelope["sessionId"])
    }

    @Test
    fun coldStartEnqueuesTheLeaveOfThePreviousRun() {
        val first = Harness().boot()
        first.engine.screen("Home")
        first.transport.respond(body = decisionBody())
        first.engine.background()
        first.timers.advance(60_000)
        val warm = Harness(store = first.store, timers = first.timers).boot()
        assertEquals(listOf("app_background", "screen_leave", "app_foreground"), warm.queuedTypes())
        assertNull(warm.store.values[AyumiKeys.LEAVE])

        val second = Harness().boot()
        second.engine.screen("Home")
        second.transport.respond(body = decisionBody())
        second.engine.background()
        second.transport.respond()
        second.timers.advance(60 * 60_000L)
        val cold = Harness(store = second.store, timers = second.timers).boot()
        assertEquals(listOf("screen_leave", "session_start", "app_foreground"), cold.queuedTypes())
    }

    @Test
    fun aStartInTheBackgroundEmitsNothingUntilForeground() {
        val h = Harness().boot(foreground = false)
        h.engine.screen("Home")
        assertTrue(h.engine.queue.none { it.type == "app_foreground" })
        assertNull(h.engine.pending)
        h.engine.foreground()
        assertTrue(h.engine.queue.any { it.type == "app_foreground" })
        assertNotNull(h.transport.requests.lastOrNull { it.path == "/v1/decide" })
    }

    @Test
    fun autoLifecycleOffSuppressesOnlyTheLifecycleEvents() {
        val h = Harness(config = Harness().config.copy(autoLifecycle = false)).boot()
        h.engine.screen("Home")
        assertEquals(listOf("session_start", "screen_view"), h.transport.last.types)
        h.transport.respond(body = decisionBody())
        h.engine.background()
        assertNotNull(h.store.values[AyumiKeys.LEAVE])
        h.engine.foreground()
        assertTrue(h.engine.queue.none { it.type == "app_background" || it.type == "app_foreground" })
    }

    @Test
    fun aScreenWithTheSameNameIsIgnored() {
        val h = Harness().boot()
        h.engine.screen("Home")
        h.transport.respond(body = decisionBody())
        h.timers.advance(2_000)
        h.engine.screen("Home")
        assertTrue(h.engine.queue.isEmpty())
        h.engine.screen("Cart")
        val request = h.transport.last
        assertEquals(listOf("screen_leave", "screen_view"), request.types)
        assertEquals(Json.obj("name" to Json.Str("Home")), request.events[0]["screen"])
        assertEquals(Json.Num(2_000.0), request.events[0]["dwellMs"])
        assertEquals(Json.obj("kind" to Json.Str("screen"), "screen" to Json.obj("name" to Json.Str("Cart"))), request.envelope["location"])
    }

    @Test
    fun aRecordAfterTheSessionTimeoutEndsTheLocationAndStartsANewOne() {
        val h = Harness().boot()
        h.engine.screen("Home")
        h.transport.respond(body = decisionBody())
        val oldSession = h.engine.session!!.id
        h.timers.advance(30 * 60_000L)
        h.engine.record("late", emptyMap())
        assertEquals(listOf("screen_leave", "session_start", "screen_view"), h.transport.last.types)
        assertEquals("/v1/decide", h.transport.last.path)
        assertEquals(Json.Str(oldSession), h.transport.last.events[0]["sessionId"])
        assertNotEquals(Json.Str(oldSession), h.transport.last.events[1]["sessionId"])
        assertEquals(listOf("custom"), h.queuedTypes().takeLast(1))
        h.transport.respond(body = decisionBody())
        h.timers.advance(5_000)
        assertEquals(listOf("custom"), h.transport.last.types)
    }

    @Test
    fun invalidCommandsAreDroppedBeforeQueuing() {
        val h = Harness(config = Harness().config.copy(debug = true)).boot()
        h.engine.flush()
        h.transport.respond(500)
        val before = h.engine.queue.size
        h.engine.record("ayumi_internal", emptyMap())
        h.engine.record("1bad", emptyMap())
        h.engine.record("ok", null)
        h.engine.record("ok", mapOf("nested" to Json.obj("a" to Json.Num(1.0))))
        h.engine.record("ok", mapOf("__proto__" to Json.Num(1.0)))
        h.engine.setUser("   ", null, emptyMap())
        h.engine.setUser("user-1", "has space", emptyMap())
        h.engine.setUser("user-1", null, mapOf("bad-key" to Json.Num(1.0)))
        h.engine.setProfile(emptyMap())
        h.engine.setProfile(mapOf("note" to Json.Str("y".repeat(257))))
        assertEquals(before, h.engine.queue.size)
        h.engine.setUser("  user-1  ", "proof.v1", mapOf("plan" to Json.Str("pro"), "gone" to Json.Null))
        val link = h.engine.queue.last().event
        assertEquals(Json.Str("user-1"), link["userId"])
        assertEquals(Json.Str("proof.v1"), link["proof"])
        assertEquals(Json.obj("plan" to Json.Str("pro")), link["profile"])
        h.engine.setProfile(mapOf("plan" to Json.Str("team")))
        assertEquals(Json.obj("plan" to Json.Str("team")), h.engine.queue.last().event["profile"])
    }

    @Test
    fun debugLogsNeverContainIdentifiersOrBodies() {
        val h = Harness(config = Harness().config.copy(debug = true)).boot()
        h.engine.screen("Home")
        h.engine.setUser("secret-user", "proof.v1", emptyMap())
        h.transport.respond(body = decisionBody(message()))
        h.surfaces[0].ready()
        h.acknowledge()
        assertTrue(h.logs.isNotEmpty())
        val visitor = h.engine.visitorId!!
        val session = h.engine.session!!.id
        for (line in h.logs) {
            assertFalse(line, line.contains(visitor))
            assertFalse(line, line.contains(session))
            assertFalse(line, line.contains("secret-user"))
            assertFalse(line, line.contains(h.config.clientKey))
            assertFalse(line, line.contains("tok.en"))
            assertFalse(line, line.contains("{"))
        }
        val quiet = Harness().boot()
        quiet.engine.screen("Home")
        assertTrue(quiet.logs.isEmpty())
    }

    @Test
    fun publicValuesConvertOnlyTheAcceptedNativeTypes() {
        assertEquals(
            mapOf(
                "s" to Json.Str("x"),
                "b" to Json.Bool(true),
                "i" to Json.Num(3.0),
                "l" to Json.Num(9_007_199_254_740_991.0),
                "d" to Json.Num(0.25),
            ),
            AyumiValues.scalarMap(mapOf("s" to "x", "b" to true, "i" to 3, "l" to 9_007_199_254_740_991L, "d" to 0.25)),
        )
        assertNull(AyumiValues.scalarMap(mapOf("l" to 9_007_199_254_740_992L)))
        assertNull(AyumiValues.scalarMap(mapOf("l" to Long.MIN_VALUE)))
        assertNull(AyumiValues.scalarMap(mapOf("f" to 1.5f)))
        assertNull(AyumiValues.scalarMap(mapOf("short" to 1.toShort())))
        assertNull(AyumiValues.scalarMap(mapOf("list" to listOf(1))))
        assertNull(AyumiValues.scalarMap(mapOf("map" to mapOf("a" to 1))))
        val javaMap = java.util.HashMap<String, Any?>()
        javaMap["gone"] = null
        @Suppress("UNCHECKED_CAST")
        val converted = AyumiValues.scalarMap(javaMap as Map<String, Any>)!!
        assertEquals(mapOf<String, Json>(), AyumiRules.validateProperties(Json.Obj(converted)))
        val nan = AyumiValues.scalarMap(mapOf("d" to Double.NaN))!!
        assertNull(AyumiRules.validateProperties(Json.Obj(nan)))
        val huge = AyumiValues.scalarMap(mapOf("d" to 1e300))!!
        assertNull(AyumiRules.validateProperties(Json.Obj(huge)))
    }

    @Test
    fun jsonEncodingIsValidForEveryString() {
        val text = "quote\" back\\ line\n tab\t nul\u0000 sep  lone\uD800 pair😀"
        val encoded = Json.Str(text).encoded()
        assertEquals("\"quote\\\" back\\\\ line\\n tab\\t nul\\u0000 sep\\u2028 lone\\ud800 pair😀\"", encoded)
        assertEquals(Json.Str(text), Json.parse(encoded, 1000))
        assertEquals("9007199254740991", Json.Num(9_007_199_254_740_991.0).encoded())
        assertEquals("-1.5", Json.Num(-1.5).encoded())
        assertEquals("0", Json.Num(0.0).encoded())
        assertNull(Json.parse("[".repeat(40) + "]".repeat(40), 1000))
        assertNull(Json.parse("{\"a\":1,}", 100))
        assertNull(Json.parse("01", 100))
        assertNull(Json.parse("\"\u0001\"", 100))
        assertNull(Json.parse("{\"a\":1} x", 100))
        assertNull(Json.parse("\"abc\"", 4))
        assertEquals(Json.obj("a" to Json.Num(2.0)), Json.parse("{\"a\":1,\"a\":2}", 100))
    }

    @Test
    fun theDeviceOmitsValuesThatDoNotFit() {
        val device = AyumiRules.device("x".repeat(36), "Bad Zone", "v".repeat(33), "\u0007", tablet = true)
        assertEquals(Json.obj("deviceType" to Json.Str("tablet")), device)
    }

    @Test
    fun identifiersAreLowerCaseVersionFourUuidsAndPreviewCodesUseTheAlphabet() {
        val h = Harness()
        val id = AyumiRules.uuid(h::nextRandom)
        assertTrue(Regex("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$").matches(id))
        val code = AyumiRules.previewCode(h::nextRandom)
        assertTrue(Regex("^[ABCDEFGHJKMNPQRSTVWXYZ23456789]{10}$").matches(code))
        val unit = AyumiRules.unitInterval { -1L }
        assertTrue(unit < 1.0 && unit >= 0.0)
    }
}
