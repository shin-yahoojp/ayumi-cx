package ayumi

import android.os.Bundle
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class PushTest {
    private val token = "device-example:" + "A1b2_C3d4.".repeat(4)
    private val otherToken = "device-example:" + "Z9y8-X7w6.".repeat(4)
    private val day = 24L * 60 * 60 * 1000
    private val clientKey = "ck_android_0123456789abcdef0123456789abcdef"
    private val direct = java.util.concurrent.Executor { it.run() }

    private fun config(debug: Boolean = false, requireConsent: Boolean = false, linkSchemes: List<String> = emptyList()) =
        AyumiConfig(
            endpoint = "https://ayumi.example.com",
            clientKey = clientKey,
            debug = debug,
            requireConsent = requireConsent,
            linkSchemes = linkSchemes,
        )

    private fun harness(debug: Boolean = false, requireConsent: Boolean = false, store: FakeStore = FakeStore(), now: Long = START_MS) =
        Harness(config = config(debug, requireConsent), store = store, timers = FakeTimers().apply { this.now = now })

    private fun acknowledged(debug: Boolean = false, store: FakeStore = FakeStore()): Harness {
        val harness = harness(debug = debug, store = store).boot()
        harness.timers.advance(5000)
        harness.transport.respond()
        return harness
    }

    private fun Harness.pushRequests(): List<FakeRequest> = transport.requests.filter { it.path == "/v1/push/devices" }

    private fun Harness.stored(key: String): Map<String, Json>? = Json.parse(store.values[key], 4096)?.fieldsOrNull

    private fun Harness.respondPush(status: Int = 204, retryAfter: String? = null) = transport.respond(status, null, retryAfter)

    private fun record(digest: String, visitor: String, at: Long): String =
        Json.obj("d" to Json.Str(digest), "v" to Json.Str(visitor), "t" to Json.Num(at.toDouble())).encoded()

    // Registration (SPEC §14.4)

    @Test
    fun registrationWaitsForAnAcknowledgedBatchAndStoresTheDigest() {
        val harness = harness().boot()
        harness.engine.setPushToken(token)
        assertTrue(harness.transport.requests.isEmpty())
        harness.timers.advance(5000)
        assertEquals(1, harness.transport.requests.size)
        assertTrue(harness.pushRequests().isEmpty())
        harness.transport.respond()
        val request = harness.pushRequests().single()
        assertEquals("https://ayumi.example.com/v1/push/devices", request.url)
        assertEquals(
            mapOf(
                "clientKey" to Json.Str(clientKey),
                "visitorId" to Json.Str(harness.engine.visitorId!!),
                "platform" to Json.Str("android"),
                "token" to Json.Str(token),
            ),
            request.envelope,
        )
        harness.respondPush()
        val stored = harness.stored(AyumiKeys.PUSH)!!
        assertEquals(Json.Str(AyumiRules.pushTokenDigest(token)), stored["d"])
        assertEquals(harness.engine.visitorId, stored["v"]?.string)
        assertEquals(Json.Num(harness.timers.now.toDouble()), stored["t"])
        assertFalse(harness.store.values[AyumiKeys.PUSH]!!.contains(token))
        harness.timers.advance(60_000)
        assertEquals(1, harness.pushRequests().size)
    }

    @Test
    fun tokenSetAfterTheAcknowledgementIsSentAtOnce() {
        val harness = acknowledged()
        assertTrue(harness.pushRequests().isEmpty())
        harness.engine.setPushToken(token)
        assertEquals(1, harness.pushRequests().size)
    }

    @Test
    fun registrationWaitsWhileTheTransportIsSending() {
        val harness = acknowledged()
        harness.engine.record("a", emptyMap())
        harness.engine.flush()
        assertNotNull(harness.transport.open)
        harness.engine.setPushToken(token)
        assertTrue(harness.pushRequests().isEmpty())
        harness.transport.respond()
        assertEquals(1, harness.pushRequests().size)
    }

    @Test
    fun storedRegistrationIsRefreshedOnlyAfterThirtyDays() {
        val digest = AyumiRules.pushTokenDigest(token)
        val fresh = FakeStore()
        fresh.values[AyumiKeys.VISITOR] = "0123456789abcdef"
        fresh.values[AyumiKeys.PUSH] = record(digest, "0123456789abcdef", START_MS - 29 * day)
        val recent = acknowledged(store = fresh)
        recent.engine.setPushToken(token)
        assertTrue(recent.pushRequests().isEmpty())

        val old = FakeStore()
        old.values[AyumiKeys.VISITOR] = "0123456789abcdef"
        old.values[AyumiKeys.PUSH] = record(digest, "0123456789abcdef", START_MS - 30 * day)
        val due = acknowledged(store = old)
        due.engine.setPushToken(token)
        assertEquals(1, due.pushRequests().size)
    }

    @Test
    fun changedTokenRegistersAgainAndNullRemoves() {
        val harness = acknowledged()
        harness.engine.setPushToken(token)
        harness.respondPush()
        harness.engine.setPushToken(token)
        assertEquals(1, harness.pushRequests().size)
        harness.engine.setPushToken(otherToken)
        assertEquals(Json.Str(otherToken), harness.pushRequests().last().envelope["token"])
        harness.respondPush()
        assertEquals(Json.Str(AyumiRules.pushTokenDigest(otherToken)), harness.stored(AyumiKeys.PUSH)!!["d"])
        harness.engine.setPushToken(null)
        val removal = harness.pushRequests().last()
        assertEquals(Json.Null, removal.envelope["token"])
        assertEquals(harness.engine.visitorId, removal.envelope["visitorId"]?.string)
        harness.respondPush()
        assertNull(harness.store.values[AyumiKeys.PUSH])
        harness.engine.setPushToken(null)
        assertEquals(3, harness.pushRequests().size)
    }

    @Test
    fun nullWithoutAStoredRegistrationSendsNothing() {
        val harness = acknowledged()
        harness.engine.setPushToken(null)
        harness.timers.advance(60_000)
        assertTrue(harness.pushRequests().isEmpty())
    }

    @Test
    fun invalidTokensAreIgnoredWithALogThatOmitsThem() {
        val harness = acknowledged(debug = true)
        val invalid = listOf("a".repeat(31), "a".repeat(4097), "a".repeat(40) + " ", "a".repeat(40) + "/", "é".repeat(40))
        for (value in invalid) harness.engine.setPushToken(value)
        harness.timers.advance(60_000)
        assertTrue(harness.pushRequests().isEmpty())
        assertEquals(invalid.size, harness.logs.count { it.contains("push token ignored") })
        for (value in invalid) assertTrue(harness.logs.none { it.contains(value) })
        harness.engine.setPushToken(token)
        harness.engine.setPushToken("a".repeat(31))
        harness.respondPush()
        assertEquals(1, harness.pushRequests().size)
        assertEquals(Json.Str(AyumiRules.pushTokenDigest(token)), harness.stored(AyumiKeys.PUSH)!!["d"])
    }

    // Statuses

    @Test
    fun notFoundStopsPushForTheRun() {
        val harness = acknowledged(debug = true)
        harness.engine.setPushToken(token)
        harness.respondPush(404)
        harness.engine.setPushToken(otherToken)
        harness.engine.record("a", emptyMap())
        harness.timers.advance(5000)
        harness.acknowledge()
        harness.timers.advance(60_000)
        assertEquals(1, harness.pushRequests().size)
        assertNull(harness.store.values[AyumiKeys.PUSH])
        assertTrue(harness.logs.any { it.contains("stops for this run") })

        val next = FakeStore()
        next.values.putAll(harness.store.values)
        val again = acknowledged(store = next)
        again.engine.setPushToken(token)
        assertEquals(1, again.pushRequests().size)
    }

    @Test
    fun conflictWaitsForTheNextStart() {
        val harness = acknowledged(debug = true)
        harness.engine.setPushToken(token)
        harness.respondPush(409)
        harness.engine.setPushToken(otherToken)
        harness.timers.advance(60_000)
        assertEquals(1, harness.pushRequests().size)
        assertTrue(harness.logs.any { it.contains("waits for the next start") })
    }

    @Test
    fun otherStatusesDropWithALog() {
        for (status in listOf(400, 401, 403, 413, 422)) {
            val harness = acknowledged(debug = true)
            harness.engine.setPushToken(token)
            harness.respondPush(status)
            harness.timers.advance(60_000)
            assertEquals("$status", 1, harness.pushRequests().size)
            assertNull("$status", harness.store.values[AyumiKeys.PUSH])
            assertTrue("$status", harness.logs.any { it.contains("push registration dropped") })
        }
    }

    @Test
    fun retryableAnswersAreRetriedWithTheTransportDelays() {
        val harness = acknowledged()
        harness.engine.setPushToken(token)
        harness.transport.failNetwork()
        harness.timers.advance(1200)
        assertEquals(2, harness.pushRequests().size)
        harness.respondPush(429, retryAfter = "10")
        harness.timers.advance(9999)
        assertEquals(2, harness.pushRequests().size)
        harness.timers.advance(2001)
        assertEquals(3, harness.pushRequests().size)
        harness.respondPush(503)
        harness.timers.advance(4800)
        assertEquals(4, harness.pushRequests().size)
        harness.respondPush(408)
        harness.timers.advance(9600)
        assertEquals(5, harness.pushRequests().size)
        harness.respondPush()
        assertNotNull(harness.store.values[AyumiKeys.PUSH])
        assertTrue(harness.pushRequests().all { it.envelope["token"] == Json.Str(token) })
    }

    @Test
    fun anUnansweredRequestTimesOutAndIsRetried() {
        val harness = acknowledged()
        harness.engine.setPushToken(token)
        harness.timers.advance(10_000)
        assertTrue(harness.pushRequests().first().cancelled)
        harness.timers.advance(1200)
        assertEquals(2, harness.pushRequests().size)
    }

    // Consent (SPEC §4.7)

    @Test
    fun nothingIsSentWithoutConsent() {
        val harness = harness(requireConsent = true).boot()
        harness.engine.setPushToken(token)
        harness.timers.advance(60_000)
        assertTrue(harness.transport.requests.isEmpty())
        harness.engine.optIn()
        harness.engine.record("a", emptyMap())
        harness.timers.advance(5000)
        assertTrue(harness.pushRequests().isEmpty())
        harness.transport.respond()
        assertEquals(1, harness.pushRequests().size)
    }

    @Test
    fun optOutSendsOneRemovalEvenWhileNotAllowed() {
        val harness = acknowledged()
        val visitor = harness.engine.visitorId!!
        harness.engine.setPushToken(token)
        harness.respondPush()
        harness.engine.optOut()
        assertEquals(2, harness.pushRequests().size)
        assertEquals(
            mapOf(
                "clientKey" to Json.Str(clientKey),
                "visitorId" to Json.Str(visitor),
                "platform" to Json.Str("android"),
                "token" to Json.Null,
            ),
            harness.pushRequests().last().envelope,
        )
        assertNull(harness.store.values[AyumiKeys.PUSH])
        assertEquals(
            mapOf("v" to Json.Str(visitor), "p" to Json.Str("android"), "t" to Json.Num(harness.timers.now.toDouble())),
            harness.stored(AyumiKeys.PUSH_REMOVAL),
        )
        harness.respondPush()
        assertEquals(mapOf(AyumiKeys.CONSENT to "denied"), harness.store.values.toMap())
        harness.engine.setPushToken(otherToken)
        harness.timers.advance(60_000)
        assertEquals(2, harness.pushRequests().size)
    }

    @Test
    fun optOutWithoutARegistrationSendsNothing() {
        val harness = acknowledged()
        harness.engine.setPushToken(null)
        harness.engine.optOut()
        harness.timers.advance(60_000)
        assertTrue(harness.pushRequests().isEmpty())
        assertEquals(mapOf(AyumiKeys.CONSENT to "denied"), harness.store.values.toMap())
    }

    @Test
    fun removalThatCannotBeSentIsSentAtALaterStart() {
        val harness = acknowledged()
        val visitor = harness.engine.visitorId!!
        harness.engine.setPushToken(token)
        harness.respondPush()
        harness.engine.optOut()
        harness.transport.failNetwork()

        val store = FakeStore()
        store.values.putAll(harness.store.values)
        val later = harness(store = store, now = START_MS + 6 * day).boot()
        val removal = later.pushRequests().single()
        assertEquals(Json.Str(visitor), removal.envelope["visitorId"])
        assertEquals(Json.Null, removal.envelope["token"])
        later.respondPush()
        assertEquals(mapOf(AyumiKeys.CONSENT to "denied"), later.store.values.toMap())
    }

    @Test
    fun removalIsDroppedAfterSevenDays() {
        val store = FakeStore()
        store.values[AyumiKeys.CONSENT] = "denied"
        store.values[AyumiKeys.PUSH_REMOVAL] =
            Json.obj(
                "v" to Json.Str("0123456789abcdef"),
                "p" to Json.Str("android"),
                "t" to Json.Num((START_MS - 7 * day - 1).toDouble()),
            ).encoded()
        val harness = harness(store = store).boot()
        harness.timers.advance(60_000)
        assertTrue(harness.transport.requests.isEmpty())
        assertEquals(mapOf(AyumiKeys.CONSENT to "denied"), harness.store.values.toMap())
    }

    @Test
    fun malformedRemovalIsDropped() {
        val store = FakeStore()
        store.values[AyumiKeys.CONSENT] = "denied"
        store.values[AyumiKeys.PUSH_REMOVAL] = "{\"v\":\"bad id\",\"t\":1}"
        val harness = harness(store = store).boot()
        assertTrue(harness.transport.requests.isEmpty())
        assertNull(harness.store.values[AyumiKeys.PUSH_REMOVAL])
    }

    @Test
    fun optOutDuringARegistrationRemovesItOnceItIsStored() {
        val harness = acknowledged()
        val visitor = harness.engine.visitorId!!
        harness.engine.setPushToken(token)
        harness.engine.optOut()
        assertEquals(1, harness.pushRequests().size)
        harness.respondPush()
        assertNull(harness.store.values[AyumiKeys.PUSH])
        assertEquals(2, harness.pushRequests().size)
        assertEquals(Json.Str(visitor), harness.pushRequests().last().envelope["visitorId"])
        assertEquals(Json.Null, harness.pushRequests().last().envelope["token"])
    }

    @Test
    fun keptOptOutBeforeStartSendsTheRemovalOnceDeliveryIsReleased() {
        val previous = acknowledged()
        previous.engine.setPushToken(token)
        previous.respondPush()

        val store = FakeStore()
        store.values.putAll(previous.store.values)
        val commands = AyumiCommands(direct)
        commands.optOut()
        val harness = harness(store = store)
        val device = AyumiRules.device("ja-JP", "Asia/Tokyo", "2.4.0", "15", tablet = false)
        commands.start(harness.engine, device, foreground = true)
        assertEquals(1, harness.transport.requests.size)
        assertEquals(Json.Null, harness.pushRequests().single().envelope["token"])
    }

    // Reset

    @Test
    fun resetKeepsTheTokenAndMovesItToTheNewVisitor() {
        val harness = acknowledged()
        harness.engine.setPushToken(token)
        harness.respondPush()
        val first = harness.engine.visitorId!!
        harness.engine.reset()
        val second = harness.engine.visitorId!!
        assertNotEquals(first, second)
        assertEquals(1, harness.pushRequests().size)
        harness.engine.record("a", emptyMap())
        harness.timers.advance(5000)
        harness.transport.respond()
        assertEquals(2, harness.pushRequests().size)
        assertEquals(Json.Str(second), harness.pushRequests().last().envelope["visitorId"])
        assertEquals(Json.Str(token), harness.pushRequests().last().envelope["token"])
        harness.respondPush()
        assertEquals(Json.Str(second), harness.stored(AyumiKeys.PUSH)!!["v"])
    }

    // Opens (SPEC §14.9)

    @Test
    fun openIsRecordedWithItsTokenAndSentAtOnce() {
        val harness = acknowledged()
        harness.engine.pushOpened("aB3_-x.Yz9")
        val request = harness.transport.last
        assertEquals("/v1/events", request.path)
        assertEquals(listOf("push_open"), request.types)
        assertEquals(Json.Str("aB3_-x.Yz9"), request.events.first()["token"])
    }

    @Test
    fun openAfterTheSessionTimedOutStartsASession() {
        val harness = acknowledged()
        val first = harness.engine.session?.id
        harness.timers.now += 2 * 60 * 60 * 1000
        harness.engine.pushOpened("aB3.Yz9")
        assertNotEquals(first, harness.engine.session?.id)
        assertEquals(listOf("session_start", "push_open"), harness.transport.last.types)
    }

    @Test
    fun openIsProtectedWhenTheQueueOverflows() {
        assertTrue(AyumiRules.isProtectedEvent("push_open"))
        assertEquals(1, AyumiRules.overflowIndex(listOf("push_open", "page_view", "custom")))
    }

    @Test
    fun openWithoutConsentIsNotRecorded() {
        val harness = harness(requireConsent = true).boot()
        harness.engine.pushOpened("aB3.Yz9")
        assertTrue(harness.engine.queue.isEmpty())
        assertTrue(harness.transport.requests.isEmpty())
    }

    @Test
    fun openRulesFollowTheLinkRules() {
        val data = mapOf("ayumi" to "aB3.Yz9", "ayumi_link" to "exampleapp://offer/1")
        assertEquals("exampleapp://offer/1", AyumiRules.pushOpenData(data, listOf("exampleapp"), false).link)
        assertNull(AyumiRules.pushOpenData(data, emptyList(), false).link)
        assertTrue(AyumiRules.pushOpenData(data, emptyList(), false).record)
        val other = mapOf("title" to "x", "ayumi_link" to "exampleapp://offer/1")
        assertFalse(AyumiRules.pushOpenData(other, listOf("exampleapp"), false).record)
        for (bad in listOf<Any?>("", "abc", "a.b.c", ".b", "a.", "a b.c", "a+b.c", 42, null)) {
            assertFalse("$bad", AyumiRules.pushOpenData(mapOf("ayumi" to bad), emptyList(), false).record)
        }
        val long = "a".repeat(512) + "." + "b".repeat(512)
        assertFalse(AyumiRules.pushOpenData(mapOf("ayumi" to long), emptyList(), false).record)
    }

    @Test
    fun openBeforeStartReturnsNoLinkButKeepsTheCall() {
        val commands = AyumiCommands(direct)
        val data = mapOf("ayumi" to "aB3.Yz9", "ayumi_link" to "exampleapp://offer/1")
        assertNull(commands.pushOpened(data))
        assertNull(commands.pushOpened(mapOf("title" to "x")))
        val harness = Harness(config = config(linkSchemes = listOf("exampleapp"))).boot()
        commands.activate(harness.engine)
        assertEquals(1, harness.queuedTypes().count { it == "push_open" })
        assertEquals("exampleapp://offer/1", commands.pushOpened(data))
        assertNull(commands.pushOpened(mapOf("ayumi" to "aB3.Yz9", "ayumi_link" to "javascript:alert(1)")))
        assertNull(commands.pushOpened(mapOf("ayumi" to "not a token", "ayumi_link" to "exampleapp://offer/1")))
        assertTrue(harness.opened.isEmpty())
    }

    @Test
    fun publicOpenIgnoresDataThatIsNotAyumis() {
        assertNull(Ayumi.pushOpened(null as Bundle?))
        assertNull(Ayumi.pushOpened(Bundle()))
        assertNull(Ayumi.pushOpened(Bundle().apply { putInt("ayumi", 7) }))
        assertNull(Ayumi.pushOpened(Bundle().apply { putString("ayumi", "a.b.c") }))
        assertNull(Ayumi.pushOpened(mapOf("title" to "x", "ayumi_link" to "https://shop.example.com/offer")))
    }

    // Log hygiene

    @Test
    fun logsNeverContainTokensDigestsOrVisitorIds() {
        val harness = acknowledged(debug = true)
        val visitor = harness.engine.visitorId!!
        harness.engine.setPushToken(token)
        harness.transport.failNetwork()
        harness.timers.advance(2000)
        harness.respondPush()
        harness.engine.pushOpened("openTok3n.s1gnature")
        harness.transport.respond()
        harness.engine.setPushToken(otherToken)
        harness.respondPush(500)
        harness.timers.advance(5000)
        harness.respondPush(409)
        harness.engine.optOut()
        harness.respondPush()
        assertTrue(harness.logs.isNotEmpty())
        val secrets =
            listOf(
                token,
                otherToken,
                AyumiRules.pushTokenDigest(token),
                AyumiRules.pushTokenDigest(otherToken),
                "openTok3n",
                "s1gnature",
                visitor,
            )
        for (line in harness.logs) for (secret in secrets) assertFalse(line, line.contains(secret))
    }
}
