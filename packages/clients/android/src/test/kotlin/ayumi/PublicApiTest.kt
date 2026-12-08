package ayumi

import android.app.Application
import android.net.Uri
import android.os.Looper
import android.webkit.WebView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

class Purchase(amount: Int) : AyumiEvent {
    override val name: String = "purchase"
    override val properties: Map<String, Any> = mapOf("amount" to amount, "currency_kind" to "points")
}

@RunWith(RobolectricTestRunner::class)
class PublicApiTest {
    private fun waitFor(what: String, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 15_000
        while (!condition()) {
            if (System.currentTimeMillis() > deadline) throw AssertionError("timed out waiting for $what")
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
    }

    private fun events(request: RecordedRequest): List<Map<String, Json>> =
        (Json.parse(request.body, Int.MAX_VALUE)!!.fieldsOrNull!!["events"] as Json.Arr).items.map { it.fieldsOrNull!! }

    @Test
    fun theSingletonRunsEndToEndAgainstALoopbackEndpoint() {
        val document = "<!doctype html><html><body><a href=\"#\" data-ayumi-link=\"0\">Sale</a></body></html>"
        val decision =
            "{\"accepted\":3,\"rejected\":[],\"warnings\":[],\"messages\":[" +
                message(campaignId = "cmp_e2e", links = listOf("https://shop.example.com/sale"))
                    .replace("<!doctype html><html><body>message cmp_e2e</body></html>", document.replace("\"", "\\\"")) +
                "]}"
        LoopbackServer { request ->
            val body = if (request.path == "/v1/decide") decision else "{\"accepted\":1,\"rejected\":[],\"warnings\":[]}"
            ScriptedResponse(200, listOf("Content-Type" to "application/json"), body.toByteArray())
        }.use { server ->
            Ayumi.record("before_start", mapOf("n" to 1))
            Ayumi.record("bad name", mapOf("n" to 1))
            Ayumi.record("float_value", mapOf("f" to 1.5f))
            val links = ArrayList<Uri>()
            Ayumi.onLink = { uri ->
                links.add(uri)
                true
            }
            val app: Application = RuntimeEnvironment.getApplication()
            Ayumi.start(app, AyumiConfig(endpoint = server.origin, clientKey = "ck_android_0123456789abcdef0123456789abcdef", appVersion = "9.9.9"))
            Ayumi.start(app, AyumiConfig(endpoint = "https://other.example.com", clientKey = "ck_other"))
            val controller = Robolectric.buildActivity(TestActivity::class.java).setup()

            waitFor("the decision request") { server.requests.any { it.path == "/v1/decide" } }
            val decide = server.requests.first { it.path == "/v1/decide" }
            val envelope = Json.parse(decide.body, Int.MAX_VALUE)!!.fieldsOrNull!!
            assertEquals(Json.Str("android"), envelope["platform"])
            assertEquals(Json.Str("1.0.0"), envelope["clientVersion"])
            assertEquals(Json.Str("9.9.9"), envelope["device"]!!.fieldsOrNull!!["appVersion"])
            assertEquals(
                Json.obj("kind" to Json.Str("screen"), "screen" to Json.obj("name" to Json.Str("TestActivity"))),
                envelope["location"],
            )
            val sent = server.requests.flatMap { events(it) }
            val types = sent.map { it["type"]!!.string }
            assertTrue(types.toString(), types.containsAll(listOf("session_start", "app_foreground", "custom", "screen_view")))
            assertEquals(listOf(Json.Str("before_start")), sent.filter { it["type"] == Json.Str("custom") }.map { it["name"] })
            assertTrue(server.requests.all { it.headers["cookie"] == null })

            val activity = controller.get()
            val content = activity.findViewById<android.view.ViewGroup>(android.R.id.content)
            waitFor("the message surface") {
                (0 until content.childCount).any { content.getChildAt(it) is AyumiOverlayView }
            }
            val overlay = (0 until content.childCount).map { content.getChildAt(it) }.filterIsInstance<AyumiOverlayView>().single()
            val web = overlay.getChildAt(0) as WebView
            waitFor("the document") { shadowOf(web).lastLoadDataWithBaseURL != null }
            assertEquals(document, shadowOf(web).lastLoadDataWithBaseURL.data)
            val bridge = shadowOf(web).getJavascriptInterface("AyumiBridge") as AyumiBridge
            bridge.postMessage("{\"type\":\"ready\",\"x\":0,\"y\":0,\"width\":200,\"height\":100}")
            waitFor("the impression") { server.requests.flatMap { events(it) }.any { it["type"] == Json.Str("campaign_impression") } }
            waitFor("the visible message") { overlay.shown }
            bridge.postMessage("{\"type\":\"click\",\"label\":\"sale\",\"link\":0}")
            waitFor("the link") { links.isNotEmpty() }
            assertEquals(Uri.parse("https://shop.example.com/sale"), links.single())
            waitFor("the removal") { overlay.parent == null }
            waitFor("the click") { server.requests.flatMap { events(it) }.any { it["type"] == Json.Str("campaign_click") } }
            val click = server.requests.flatMap { events(it) }.single { it["type"] == Json.Str("campaign_click") }
            assertEquals(Json.Str("sale"), click["label"])

            Ayumi.record(Purchase(120))
            Ayumi.setUser("member-7", profile = mapOf("plan" to "pro"))
            waitFor("the user link") { server.requests.flatMap { events(it) }.any { it["type"] == Json.Str("user_link") } }
            Ayumi.flush()
            waitFor("the purchase") { server.requests.flatMap { events(it) }.any { it["name"] == Json.Str("purchase") } }
            val purchase = server.requests.flatMap { events(it) }.single { it["name"] == Json.Str("purchase") }
            assertEquals(Json.obj("amount" to Json.Num(120.0), "currency_kind" to Json.Str("points")), purchase["properties"])

            controller.pause().stop()
            waitFor("the background") { server.requests.flatMap { events(it) }.any { it["type"] == Json.Str("app_background") } }
            Ayumi.optOut()
            Ayumi.onLink = null
            val preferences = app.getSharedPreferences("ayumi", android.content.Context.MODE_PRIVATE)
            waitFor("the opt-out") { preferences.getString("ayumi.c", null) == "denied" && preferences.getString("ayumi.v", null) == null }
            val before = server.requests.size
            Ayumi.record("signup")
            Ayumi.record("signup", mapOf("plan" to "pro", "seats" to 3, "big" to 9_007_199_254_740_991L, "ratio" to 0.5, "trial" to false))
            Ayumi.record(Purchase(1))
            Ayumi.setUser("user-1")
            Ayumi.setUser("user-1", "proof", mapOf("tier" to 2))
            Ayumi.setProfile(mapOf("plan" to "team"))
            Ayumi.screen("Settings")
            Ayumi.screen("")
            Ayumi.reset()
            Ayumi.flush()
            Ayumi.preview(true)
            Ayumi.preview(false)
            Thread.sleep(300)
            assertEquals(before, server.requests.size)
            assertNotNull(server.requests.firstOrNull())
        }
    }

    private val direct = java.util.concurrent.Executor { it.run() }

    @Test
    fun aFullStartUpBufferNeverDropsOptOut() {
        val commands = AyumiCommands(direct)
        repeat(AyumiCommands.MAX_BUFFERED_COMMANDS) { commands.record("before_start", mapOf("n" to it)) }
        commands.optOut()
        val harness = Harness().boot(foreground = false)
        commands.activate(harness.engine)
        assertEquals(mapOf(AyumiKeys.CONSENT to "denied"), harness.store.values)
        assertTrue(harness.engine.queue.isEmpty())
        val sent = harness.transport.requests.size
        harness.acknowledge()
        harness.timers.advance(60_000)
        assertEquals(sent, harness.transport.requests.size)
        assertEquals(mapOf(AyumiKeys.CONSENT to "denied"), harness.store.values)
    }

    @Test
    fun aFullStartUpBufferKeepsOptInAndResetInOrderAndDropsTheRest() {
        val config =
            AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = "ck_android_0123456789abcdef0123456789abcdef", requireConsent = true)
        val commands = AyumiCommands(direct)
        repeat(AyumiCommands.MAX_BUFFERED_COMMANDS) { commands.record("before_consent", mapOf("n" to it)) }
        commands.optIn()
        commands.record("after_opt_in", emptyMap())
        commands.reset()
        commands.screen("Home")
        val harness = Harness(config = config).boot()
        assertTrue(harness.store.writes.isEmpty())
        commands.activate(harness.engine)
        assertEquals("granted", harness.store.values[AyumiKeys.CONSENT])
        assertEquals(AyumiKeys.CONSENT, harness.store.writes.first())
        assertEquals(2, harness.store.writes.count { it == AyumiKeys.VISITOR })
        assertTrue(harness.queuedTypes().toString(), harness.queuedTypes().none { it == "custom" || it == "screen_view" })
    }

    private fun offlineRun(): Harness {
        val previous = Harness().boot()
        previous.engine.screen("Home")
        repeat(16) { previous.engine.record("offline_$it", emptyMap()) }
        previous.engine.background()
        assertEquals(20, (Json.parse(previous.store.values[AyumiKeys.QUEUE], 1_000_000) as? Json.Arr)?.items?.size)
        assertNotNull(previous.store.values[AyumiKeys.LEAVE])
        return previous
    }

    @Test
    fun aKeptOptOutStopsTheQueueTheLastRunLeftBeforeAnythingIsSent() {
        val previous = offlineRun()
        val harness = Harness(store = previous.store)
        val commands = AyumiCommands(direct)
        commands.optOut()
        commands.start(harness.engine, AyumiRules.device("ja-JP", "Asia/Tokyo", "2.4.0", "15", tablet = false), true)
        assertTrue(harness.transport.requests.isEmpty())
        assertEquals(mapOf(AyumiKeys.CONSENT to "denied"), harness.store.values)
        harness.timers.advance(60_000)
        assertTrue(harness.transport.requests.isEmpty())
    }

    @Test
    fun deliveryHeldDuringReplayStartsOnceTheKeptCallsRan() {
        val previous = offlineRun()
        val harness = Harness(store = previous.store)
        val commands = AyumiCommands(direct)
        commands.record("kept", emptyMap())
        commands.start(harness.engine, AyumiRules.device("ja-JP", "Asia/Tokyo", "2.4.0", "15", tablet = false), true)
        assertEquals(1, harness.transport.requests.size)
    }

    @Test
    fun aFailedBootDiscardsTheKeptCalls() {
        val harness = Harness()
        harness.store.loadable = false
        val commands = AyumiCommands(direct)
        commands.optOut()
        commands.start(harness.engine, AyumiRules.device("ja-JP", "Asia/Tokyo", "2.4.0", "15", tablet = false), true)
        commands.record("after_failure", emptyMap())
        assertTrue(harness.store.values.isEmpty())
        assertTrue(harness.transport.requests.isEmpty())
    }

    @Test
    fun commandsAfterActivationRunAtOnceAndDiscardEmptiesTheBuffer() {
        val commands = AyumiCommands(direct)
        commands.record("dropped_on_discard", emptyMap())
        commands.discard()
        val harness = Harness().boot()
        commands.activate(harness.engine)
        assertTrue(harness.queuedTypes().none { it == "custom" })
        commands.record("live", emptyMap())
        assertEquals(1, harness.queuedTypes().count { it == "custom" })
    }
}
