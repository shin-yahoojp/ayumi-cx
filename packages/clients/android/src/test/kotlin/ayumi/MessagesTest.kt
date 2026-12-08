package ayumi

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MessagesTest {
    private fun decided(vararg messages: String, config: AyumiConfig? = null): Harness {
        val h = if (config == null) Harness() else Harness(config = config)
        h.boot()
        h.engine.screen("Home")
        h.transport.respond(body = decisionBody(*messages))
        return h
    }

    private fun Harness.sentEvents(): List<Map<String, Json>> =
        (transport.requests.flatMap { it.events } + engine.queue.map { it.event }).distinctBy { it["id"] }

    private fun Harness.sent(type: String): List<Map<String, Json>> = sentEvents().filter { it["type"] == Json.Str(type) }

    @Test
    fun anImmediateVariantIsRenderedAndCountsOnceWhenReady() {
        val h = decided(message(campaignId = "cmp_a"))
        assertEquals(1, h.surfaces.size)
        val surface = h.surfaces[0]
        assertFalse(surface.request.modal)
        assertTrue(surface.request.document.contains("message cmp_a"))
        assertTrue(h.engine.queue.isEmpty())
        surface.ready(10, 20, 300, 200)
        val impression = h.transport.last
        assertEquals(listOf("campaign_impression"), impression.types)
        assertEquals(Json.Str("tok.en-1_mp_a"), impression.events[0]["token"])
        assertEquals(listOf(AyumiRect(10.0, 20.0, 300.0, 200.0)), surface.shown)
        h.transport.respond()
        surface.ready(10, 20, 300, 260)
        assertEquals(2, surface.shown.size)
        assertTrue(h.engine.queue.isEmpty())
        h.timers.advance(10_000)
        assertFalse(surface.disposed)
    }

    @Test
    fun renderingFailuresReportAnExposureWithTheirReason() {
        val timeout = decided(message())
        timeout.timers.advance(4_999)
        assertFalse(timeout.surfaces[0].disposed)
        timeout.timers.advance(1)
        assertTrue(timeout.surfaces[0].disposed)
        assertEquals(Json.Str("timeout"), timeout.sent("campaign_exposure").single()["renderError"])

        val unsupported = Harness().boot()
        unsupported.surfacesAvailable = false
        unsupported.engine.screen("Home")
        unsupported.transport.respond(body = decisionBody(message()))
        assertEquals(Json.Str("unsupported"), unsupported.sent("campaign_exposure").single()["renderError"])

        val failed = decided(message())
        failed.surfaces[0].callbacks.failed("load_failed")
        assertTrue(failed.surfaces[0].disposed)
        assertEquals(Json.Str("load_failed"), failed.sent("campaign_exposure").single()["renderError"])
        failed.surfaces[0].ready()
        assertTrue(failed.sent("campaign_impression").isEmpty())

        val afterReady = decided(message())
        afterReady.surfaces[0].ready()
        afterReady.surfaces[0].callbacks.failed("load_failed")
        afterReady.acknowledge()
        assertTrue(afterReady.surfaces[0].disposed)
        assertTrue(afterReady.sent("campaign_exposure").isEmpty())
    }

    @Test
    fun aHoldoutEmitsAnExposureAndRendersNothing() {
        val h = decided(message(variantId = null))
        assertTrue(h.surfaces.isEmpty())
        val exposure = h.sent("campaign_exposure").single()
        assertNull(exposure["renderError"])
        assertEquals(setOf("id", "timestamp", "sessionId", "type", "token"), exposure.keys)
    }

    @Test
    fun theGateDiscardsASecondExclusiveAndReportsAnOccupiedPosition() {
        val exclusive = decided(message(campaignId = "cmp_a"), message(campaignId = "cmp_b", position = "top"))
        assertEquals(1, exclusive.surfaces.size)
        exclusive.acknowledge()
        assertTrue(exclusive.sentEvents().none { it["type"]!!.string!!.startsWith("campaign_") })

        val occupied =
            decided(
                message(campaignId = "cmp_a", coexistence = "parallel"),
                message(campaignId = "cmp_b", coexistence = "parallel"),
                message(campaignId = "cmp_c", coexistence = "parallel", position = "bottom"),
            )
        assertEquals(2, occupied.surfaces.size)
        assertEquals(Json.Str("occupied"), occupied.sent("campaign_exposure").single()["renderError"])

        val holdoutFirst = decided(message(campaignId = "cmp_a", variantId = null), message(campaignId = "cmp_b", position = "top"))
        assertTrue(holdoutFirst.surfaces.isEmpty())
        assertEquals(1, holdoutFirst.sent("campaign_exposure").size)
    }

    @Test
    fun aDwellTriggerCountsOnlyForegroundTime() {
        val h = decided(message(trigger = "{\"type\":\"dwell\",\"seconds\":10}"))
        h.timers.advance(4_000)
        h.engine.background()
        h.acknowledge()
        h.timers.advance(60_000)
        assertTrue(h.surfaces.isEmpty())
        h.engine.foreground()
        h.timers.advance(5_999)
        assertTrue(h.surfaces.isEmpty())
        h.timers.advance(1)
        assertEquals(1, h.surfaces.size)
    }

    @Test
    fun aDwellThatAlreadyElapsedFiresOnArrival() {
        val h = Harness().boot()
        h.engine.screen("Home")
        h.timers.advance(12_000)
        h.transport.respond(body = decisionBody(message(trigger = "{\"type\":\"dwell\",\"seconds\":10}")))
        assertEquals(1, h.surfaces.size)
    }

    @Test
    fun anEventTriggerUsesTheRecentEventsAndLaterRecords() {
        val trigger = "{\"type\":\"event\",\"name\":\"purchase\",\"conditions\":[{\"property\":\"amount\",\"operator\":\"gte\",\"value\":100}]}"
        val early = Harness().boot()
        early.engine.screen("Home")
        early.engine.record("purchase", mapOf("amount" to Json.Num(150.0)))
        early.transport.respond(body = decisionBody(message(trigger = trigger)))
        assertEquals(1, early.surfaces.size)

        val late = decided(message(trigger = trigger))
        late.engine.record("purchase", mapOf("amount" to Json.Num(50.0)))
        late.engine.record("other", mapOf("amount" to Json.Num(500.0)))
        late.engine.record("purchase", mapOf("amount" to Json.Str("500")))
        assertTrue(late.surfaces.isEmpty())
        late.engine.record("purchase", mapOf("amount" to Json.Num(100.0)))
        assertEquals(1, late.surfaces.size)

        val rejected = decided(message(trigger = "{\"type\":\"event\",\"name\":\"purchase\"}"))
        rejected.engine.record("purchase", mapOf("bad-key" to Json.Num(1.0)))
        assertTrue(rejected.surfaces.isEmpty())
    }

    @Test
    fun onlyTheLastTwentyEventsAreEvaluatedOnArrival() {
        val h = Harness().boot()
        h.engine.screen("Home")
        h.engine.record("purchase", emptyMap())
        repeat(20) { h.engine.record("browse", emptyMap()) }
        val decide = h.transport.requests.first { it.path == "/v1/decide" }
        decide.answered = true
        decide.completion(AyumiResponse(200, null, decisionBody(message(trigger = "{\"type\":\"event\",\"name\":\"purchase\"}"))))
        assertTrue(h.surfaces.isEmpty())
    }

    @Test
    fun triggersWaitForTheForeground() {
        val h = Harness().boot()
        h.engine.screen("Home")
        h.engine.background()
        h.transport.respond(body = decisionBody(message()))
        assertTrue(h.surfaces.isEmpty())
        h.engine.foreground()
        assertEquals(1, h.surfaces.size)
    }

    @Test
    fun aDecisionForAnOlderLocationIsIgnored() {
        val h = Harness().boot()
        h.engine.screen("Home")
        h.engine.screen("Cart")
        h.transport.respond(body = decisionBody(message()))
        assertTrue(h.surfaces.isEmpty())
        val next = h.transport.last
        assertEquals("/v1/decide", next.path)
        assertEquals(Json.obj("kind" to Json.Str("screen"), "screen" to Json.obj("name" to Json.Str("Cart"))), next.envelope["location"])
        h.transport.respond(body = decisionBody(message()))
        assertEquals(1, h.surfaces.size)
    }

    @Test
    fun clicksEmitOneEventAndLinksCloseTheMessage() {
        val links = listOf("https://shop.example.com/sale", "javascript:alert(1)", "exampleapp://open/1", "http://shop.example.com/")
        val config = Harness().config.copy(linkSchemes = listOf("ExampleApp"))
        val h = decided(message(links = links), config = config)
        val surface = h.surfaces[0]
        surface.click("early", null)
        assertTrue(h.sent("campaign_click").isEmpty())
        surface.ready()
        surface.click("buy", null)
        assertFalse(surface.disposed)
        assertEquals(Json.Str("buy"), h.sent("campaign_click").single()["label"])
        surface.click(null, 7)
        assertEquals(1, h.sent("campaign_click").size)
        surface.click(null, 0)
        assertTrue(surface.disposed)
        assertEquals(listOf("https://shop.example.com/sale"), h.opened)
        h.acknowledge()
        val clicks = h.sent("campaign_click")
        assertEquals(2, clicks.size)
        assertNull(clicks[1]["label"])
        assertTrue(h.sent("campaign_dismiss").isEmpty())

        for ((index, expected) in listOf(1 to null, 2 to "exampleapp://open/1", 3 to null)) {
            val other = decided(message(links = links), config = config)
            other.surfaces[0].ready()
            other.surfaces[0].click(null, index)
            assertTrue(other.surfaces[0].disposed)
            assertEquals(listOfNotNull(expected), other.opened)
        }
    }

    @Test
    fun closeBackdropAndBackDismissWithReasonUser() {
        val h = decided(message())
        h.surfaces[0].ready()
        h.surfaces[0].dismiss()
        assertTrue(h.surfaces[0].disposed)
        h.acknowledge()
        assertEquals(Json.Str("user"), h.sent("campaign_dismiss").single()["reason"])

        val notReady = decided(message())
        notReady.surfaces[0].dismiss()
        assertFalse(notReady.surfaces[0].disposed)

        val backdrop = decided(message(backdrop = true, dismissOnBackdrop = true))
        backdrop.surfaces[0].ready()
        backdrop.surfaces[0].callbacks.backdrop()
        assertTrue(backdrop.surfaces[0].disposed)

        val fixed = decided(message(backdrop = true, dismissOnBackdrop = false))
        fixed.surfaces[0].ready()
        fixed.surfaces[0].callbacks.backdrop()
        assertFalse(fixed.surfaces[0].disposed)

        val nonModal = decided(message())
        nonModal.surfaces[0].ready()
        nonModal.surfaces[0].callbacks.back()
        assertFalse(nonModal.surfaces[0].disposed)
    }

    @Test
    fun backClosesTheMostRecentlyShownModalMessage() {
        val h =
            decided(
                message(campaignId = "cmp_a", coexistence = "parallel", backdrop = true, dismissOnBackdrop = true),
                message(campaignId = "cmp_b", coexistence = "parallel", position = "top", backdrop = true, dismissOnBackdrop = true),
            )
        val (first, second) = h.surfaces
        assertTrue(first.request.modal && second.request.modal)
        first.ready()
        second.ready()
        first.callbacks.back()
        assertTrue(second.disposed)
        assertFalse(first.disposed)
        first.callbacks.back()
        assertTrue(first.disposed)
        h.acknowledge()
        assertEquals(listOf(Json.Str("tok.en-1_mp_b"), Json.Str("tok.en-1_mp_a")), h.sent("campaign_dismiss").map { it["token"] })
    }

    @Test
    fun aNewLocationClosesVisibleMessagesWithReasonNavigation() {
        val h = decided(message(campaignId = "cmp_a", coexistence = "parallel"), message(campaignId = "cmp_b", coexistence = "parallel", position = "top"))
        val oldSession = h.engine.session!!.id
        h.surfaces[0].ready()
        h.acknowledge()
        h.engine.screen("Cart")
        assertTrue(h.surfaces.all { it.disposed })
        val first = h.transport.last
        assertEquals("/v1/events", first.path)
        assertEquals(listOf("screen_leave", "campaign_dismiss"), first.types)
        h.transport.respond()
        val second = h.transport.last
        assertEquals("/v1/decide", second.path)
        assertEquals(listOf("campaign_exposure", "screen_view"), second.types)
        val closing = first.events + second.events.take(1)
        assertEquals(Json.Str("navigation"), closing[1]["reason"])
        assertEquals(Json.Str("timeout"), closing[2]["renderError"])
        assertTrue(closing.all { it["sessionId"] == Json.Str(oldSession) })
    }

    @Test
    fun resetRemovesMessagesWithoutEvents() {
        val h = decided(message(trigger = "{\"type\":\"dwell\",\"seconds\":5}"), message(campaignId = "cmp_b", position = "top", coexistence = "parallel"))
        h.surfaces[0].ready()
        h.acknowledge()
        h.engine.reset()
        assertTrue(h.surfaces[0].disposed)
        h.acknowledge()
        h.timers.advance(10_000)
        assertEquals(1, h.surfaces.size)
        assertTrue(h.sent("campaign_dismiss").isEmpty())
    }

    @Test
    fun previewPairingShowsTheSystemMessageAndClosingItLeavesPairingMode() {
        val h = decided()
        h.engine.preview(true)
        val code = h.engine.previewCode!!
        assertTrue(Regex("^[ABCDEFGHJKMNPQRSTVWXYZ23456789]{10}$").matches(code))
        val pairing = h.transport.last
        assertEquals("/v1/decide", pairing.path)
        assertTrue(pairing.events.isEmpty())
        assertEquals(Json.Str(code), pairing.envelope["previewCode"])
        h.transport.respond(body = decisionBody(message(campaignId = "ayumi:pairing", system = "pairing", backdrop = true, dismissOnBackdrop = false)))
        val surface = h.surfaces.single()
        surface.ready()
        surface.click("x", null)
        assertTrue(h.engine.queue.isEmpty())
        assertEquals(2, h.transport.requests.size)
        h.engine.preview(true)
        assertEquals(code, h.engine.previewCode)
        assertEquals(2, h.transport.requests.size)
        h.engine.screen("Cart")
        assertTrue(surface.disposed)
        assertEquals(Json.Str(code), h.transport.last.envelope["previewCode"])
        h.transport.respond(body = decisionBody(message(campaignId = "ayumi:pairing", system = "pairing", backdrop = true, dismissOnBackdrop = false)))
        val again = h.surfaces.last()
        again.ready()
        again.callbacks.back()
        assertTrue(again.disposed)
        assertNull(h.engine.previewCode)
        val left = h.transport.last
        assertEquals("/v1/decide", left.path)
        assertNull(left.envelope["previewCode"])
        assertTrue(h.sentEvents().none { it["type"]!!.string!!.startsWith("campaign_") })
    }

    @Test
    fun previewOffRequestsANewDecisionWithoutTheCode() {
        val h = decided()
        h.engine.preview(true)
        h.transport.respond(body = decisionBody())
        h.engine.preview(false)
        assertNull(h.engine.previewCode)
        assertNull(h.transport.last.envelope["previewCode"])
        h.transport.respond(body = decisionBody())
        h.engine.preview(false)
        assertEquals(3, h.transport.requests.size)
    }

    @Test
    fun previewWithoutConsentWarnsEvenWithoutDebug() {
        val h = Harness(config = Harness().config.copy(requireConsent = true)).boot()
        h.engine.preview(true)
        assertTrue(h.logs.single().contains("preview mode needs consent"))
        assertTrue(h.transport.requests.isEmpty())
    }

    @Test
    fun malformedMessagesAreIgnored() {
        val valid = message()
        assertNotNull(AyumiEngine.parseMessage(Json.parse(valid, Int.MAX_VALUE)!!))
        val bad =
            listOf(
                message(token = "bad token"),
                message(token = ""),
                message(campaignId = "cmp a"),
                message(variantId = "var/1"),
                message(trigger = "{\"type\":\"scroll\",\"percent\":50}"),
                message(trigger = "{\"type\":\"dwell\",\"seconds\":0}"),
                message(trigger = "{\"type\":\"dwell\",\"seconds\":1.5}"),
                message(trigger = "{\"type\":\"event\",\"name\":\"ayumi_x\"}"),
                message(trigger = "{\"type\":\"event\",\"name\":\"buy\",\"conditions\":[{\"property\":\"a\",\"operator\":\"matches\",\"value\":1}]}"),
                message(trigger = "{\"type\":\"event\",\"name\":\"buy\",\"conditions\":[{\"property\":\"a\",\"operator\":\"eq\",\"value\":{\"x\":1}}]}"),
                message(position = "middle"),
                message(coexistence = "shared"),
                message(system = "other"),
                valid.replace("\"backdrop\":false", "\"backdrop\":\"no\""),
                valid.replace("\"links\":[]", "\"links\":[1]"),
                valid.replace("<!doctype html>", "x".repeat(AyumiEngine.MAX_DOCUMENT_BYTES)),
                valid.replace("<!doctype html><html><body>message cmp_01jabcdefghjkmnpqrstvwxyz0</body></html>", ""),
                "[]",
            )
        for (item in bad) assertNull(item.take(120), AyumiEngine.parseMessage(Json.parse(item, Int.MAX_VALUE)!!))
        val many = decisionBody(*Array(15) { message(campaignId = "cmp_$it") })
        assertEquals(12, AyumiEngine.parseMessages(many).size)
        assertTrue(AyumiEngine.parseMessages("{\"messages\":{}}").isEmpty())
        assertTrue(AyumiEngine.parseMessages("not json").isEmpty())
        assertTrue(AyumiEngine.parseMessages(null).isEmpty())
        val system = AyumiEngine.parseMessage(Json.parse(message(campaignId = "ayumi:preview", system = "preview", trigger = "{\"type\":\"dwell\",\"seconds\":5}"), Int.MAX_VALUE)!!)!!
        assertTrue(system.system)
        assertNull(system.variantId)
        assertEquals("immediate", system.trigger.type)
        assertFalse(system.exclusive)
        val extra = valid.replaceFirst("{", "{\"future\":{\"nested\":[1,2,3]},")
        assertNotNull(AyumiEngine.parseMessage(Json.parse(extra, Int.MAX_VALUE)!!))
    }

    @Test
    fun invalidBridgeMessagesAreIgnored() {
        val h = decided(message(links = listOf("https://shop.example.com/")))
        val surface = h.surfaces[0]
        for (json in listOf("", "null", "[]", "{\"type\":\"ready\"}", "{\"type\":\"ready\",\"x\":-1,\"y\":0,\"width\":1,\"height\":1}", "{\"type\":\"other\"}", "x".repeat(5000))) {
            surface.callbacks.bridge(json)
        }
        assertTrue(surface.shown.isEmpty())
        assertTrue(h.engine.queue.isEmpty())
        h.timers.advance(5_000)
        assertEquals(Json.Str("timeout"), h.sent("campaign_exposure").single()["renderError"])
    }
}
