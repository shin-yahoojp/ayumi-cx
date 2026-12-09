package ayumi

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ConformanceTest {
    private class Case(val name: String, val input: Map<String, Json>, val expected: Json, val scope: String?)

    private fun load(file: String): List<Case> {
        val directory = System.getProperty("ayumi.conformance")
        assertNotNull("the build passes the conformance directory", directory)
        val text = File(directory, file).readText(Charsets.UTF_8)
        val parsed = Json.parse(text, Int.MAX_VALUE) as Json.Arr
        assertTrue("$file has entries", parsed.items.isNotEmpty())
        return parsed.items.map { item ->
            val fields = item.fieldsOrNull!!
            Case(fields["name"]!!.string!!, fields["input"]!!.fieldsOrNull!!, fields["expected"]!!, fields["scope"]?.string)
        }
    }

    private fun run(file: String, check: (Case) -> Unit) {
        val cases = load(file)
        var consumed = 0
        for (case in cases) {
            check(case)
            consumed += 1
        }
        assertEquals("every entry of $file is consumed", cases.size, consumed)
    }

    @Test
    fun validation() {
        var apps = 0
        run("validation.json") { case ->
            if (case.scope == "apps") apps += 1
            assertTrue(case.name, case.scope == "all" || case.scope == "apps")
            val value = case.input["value"]!!
            val expected = case.expected.fieldsOrNull!!
            val valid = expected["valid"] == Json.Bool(true)
            when (case.input["kind"]!!.string) {
                "eventName" -> assertEquals(case.name, valid, AyumiRules.validateEventName(value.string!!))
                "properties" -> assertEquals(case.name, expected["value"], AyumiRules.validateProperties(value)?.let { Json.Obj(it) })
                "profile" -> assertEquals(case.name, expected["value"], AyumiRules.validateProfile(value)?.let { Json.Obj(it) })
                "userId" -> assertEquals(case.name, expected["value"]?.string, AyumiRules.validateUserId(value.string!!))
                "screenName" -> assertEquals(case.name, expected["value"]?.string, AyumiRules.validateScreenName(value.string!!))
                "title" -> assertEquals(case.name, expected["value"]?.string, AyumiRules.truncateTitle(value.string!!))
                else -> throw AssertionError("unknown kind in ${case.name}")
            }
            if (!valid) assertEquals(case.name, null, expected["value"])
        }
        assertTrue("the apps scope is present", apps > 0)
    }

    @Test
    fun triggerConditions() {
        run("trigger-conditions.json") { case ->
            val conditions = AyumiRules.parseConditions(case.input["conditions"])
            assertNotNull(case.name, conditions)
            val properties = case.input["properties"]!!.fieldsOrNull!!
            assertEquals(case.name, case.expected, Json.Bool(AyumiRules.evaluateConditions(conditions!!, properties)))
        }
    }

    @Test
    fun timestamps() {
        run("timestamps.json") { case ->
            val epochMs = case.input["epochMs"]!!.number!!.toLong()
            assertEquals(case.name, case.expected.string, AyumiRules.formatTimestamp(epochMs))
        }
    }

    @Test
    fun backoff() {
        run("backoff.json") { case ->
            val failures = case.input["failures"]!!.number!!.toInt()
            val retryAfter = case.input["retryAfter"]?.string
            val random = case.input["random"]!!.number!!
            val expected = case.expected.fieldsOrNull!!["delayMs"]!!.number!!
            val actual = AyumiRules.backoffDelayMs(failures, retryAfter, random).toDouble()
            assertTrue("${case.name}: expected $expected, got $actual", Math.abs(expected - actual) <= 1.0)
        }
    }

    @Test
    fun transport() {
        run("transport.json") { case ->
            when (case.input["kind"]!!.string) {
                "batch" -> {
                    val nowMs = case.input["nowMs"]!!.number!!.toLong()
                    val queue = (case.input["queue"] as Json.Arr).items.map { item ->
                        val fields = item.fieldsOrNull!!
                        AyumiBatchItem(
                            fields["visitorId"]!!.string!!,
                            fields["createdAtMs"]!!.number!!.toLong(),
                            fields["bytes"]!!.number!!.toInt(),
                        )
                    }
                    val batch = AyumiRules.buildBatch(queue, nowMs)
                    val expected = case.expected.fieldsOrNull!!
                    val expectedExpired = (expected["expired"] as Json.Arr).items.map { it.number!!.toInt() }
                    assertEquals(case.name, expectedExpired, batch.expired)
                    assertEquals(case.name, expected["take"]!!.number!!.toInt(), batch.take)
                }
                "overflow" -> {
                    val types = (case.input["queue"] as Json.Arr).items.map { it.string!! }
                    assertEquals(case.name, case.expected.number!!.toInt(), AyumiRules.overflowIndex(types))
                }
                "status" -> {
                    val status = case.input["status"]!!.number!!.toInt()
                    assertEquals(case.name, case.expected.string, AyumiRules.classifyStatus(status))
                }
                else -> throw AssertionError("unknown kind in ${case.name}")
            }
        }
    }

    @Test
    fun sessions() {
        run("sessions.json") { case ->
            val last = case.input["lastEventAtMs"]?.number?.toLong()
            val now = case.input["nowMs"]!!.number!!.toLong()
            val type = case.input["eventType"]!!.string!!
            assertEquals(case.name, case.expected, Json.Bool(AyumiRules.startsSession(last, now, type)))
        }
    }

    @Test
    fun gate() {
        run("gate.json") { case ->
            val gate = AyumiGate()
            val outcomes = (case.input["steps"] as Json.Arr).items.map { step ->
                val fields = step.fieldsOrNull!!
                when (fields["op"]!!.string) {
                    "fire" -> {
                        val message = fields["message"]!!.fieldsOrNull!!
                        val renders = (fields["renders"] as? Json.Bool)?.value
                        gate.fire(
                            campaignId = message["campaignId"]!!.string!!,
                            variantId = message["variantId"]?.string,
                            exclusive = message["coexistence"]!!.string == "exclusive",
                            position = message["position"]?.string,
                            system = message["system"] == Json.Bool(true),
                            renders = renders,
                        ).wire
                    }
                    "close" -> if (gate.close(fields["campaignId"]!!.string!!)) "closed" else "none"
                    else -> throw AssertionError("unknown op in ${case.name}")
                }
            }
            assertEquals(case.name, (case.expected as Json.Arr).items.map { it.string }, outcomes)
        }
    }

    @Test
    fun links() {
        run("links.json") { case ->
            val url = case.input["url"]!!.string!!
            val schemes = (case.input["linkSchemes"] as Json.Arr).items.map { it.string!! }
            val allowHttp = case.input["allowHttpLinks"] == Json.Bool(true)
            assertEquals(case.name, case.expected, Json.Bool(AyumiRules.mayFollowLink(url, schemes, allowHttp)))
        }
    }

    private fun plain(value: Json?): Any? =
        when (value) {
            null, Json.Null -> null
            is Json.Bool -> value.value
            is Json.Num -> value.value
            is Json.Str -> value.value
            is Json.Arr -> value.items.map { plain(it) }
            is Json.Obj -> value.fields.mapValues { plain(it.value) }
        }

    @Test
    fun push() {
        val kinds = HashSet<String>()
        run("push.json") { case ->
            val kind = case.input["kind"]!!.string!!
            kinds.add(kind)
            when (kind) {
                "token" -> assertEquals(case.name, case.expected, Json.Bool(AyumiRules.pushTokenValid(plain(case.input["value"]))))
                "digest" -> assertEquals(case.name, case.expected.string, AyumiRules.pushTokenDigest(case.input["token"]!!.string!!))
                "open" -> {
                    val data = case.input["data"]!!.fieldsOrNull!!.mapValues { plain(it.value) }
                    val schemes = (case.input["linkSchemes"] as Json.Arr).items.map { it.string!! }
                    val allowHttp = case.input["allowHttpLinks"] == Json.Bool(true)
                    val result = AyumiRules.pushOpenData(data, schemes, allowHttp)
                    val actual = Json.obj("record" to Json.Bool(result.record), "link" to (result.link?.let { Json.Str(it) } ?: Json.Null))
                    assertEquals(case.name, case.expected, actual)
                }
                "refresh" -> {
                    val stored =
                        case.input["stored"]?.fieldsOrNull?.let {
                            AyumiPushRecord(it["digest"]!!.string!!, it["visitorId"]!!.string!!, it["atMs"]!!.number!!.toLong())
                        }
                    val result =
                        AyumiRules.pushRefreshDue(
                            stored,
                            case.input["digest"]?.string,
                            case.input["visitorId"]!!.string!!,
                            case.input["nowMs"]!!.number!!.toLong(),
                        )
                    assertEquals(case.name, case.expected.string, result)
                }
                else -> throw AssertionError("unknown kind in ${case.name}")
            }
        }
        assertEquals(setOf("token", "digest", "open", "refresh"), kinds)
    }

    @Test
    fun bridgeMessages() {
        run("bridge-messages.json") { case ->
            val json = case.input["json"]!!.string!!
            val linkCount = case.input["linkCount"]!!.number!!.toInt()
            assertEquals(case.name, case.expected, encode(AyumiRules.validateBridgeMessage(json, linkCount)))
        }
    }

    @Test
    fun urlHygieneIsReadButNotSentByTheAndroidClient() {
        run("url-hygiene.json") { case ->
            val kind = case.input["kind"]!!.string
            assertTrue(case.name, kind == "page" || kind == "referrer")
            assertNotNull(case.name, case.input["url"]?.string)
            assertTrue(case.name, case.expected is Json.Str || case.expected.isNull)
        }
    }

    private fun encode(message: AyumiBridgeMessage?): Json =
        when (message) {
            null -> Json.Null
            AyumiBridgeMessage.Dismiss -> Json.obj("type" to Json.Str("dismiss"))
            is AyumiBridgeMessage.Ready ->
                Json.obj(
                    "type" to Json.Str("ready"),
                    "x" to Json.Num(message.rect.x),
                    "y" to Json.Num(message.rect.y),
                    "width" to Json.Num(message.rect.width),
                    "height" to Json.Num(message.rect.height),
                )
            is AyumiBridgeMessage.Click ->
                Json.obj(
                    "type" to Json.Str("click"),
                    "label" to (message.label?.let { Json.Str(it) } ?: Json.Null),
                    "link" to (message.link?.let { Json.Num(it.toDouble()) } ?: Json.Null),
                )
        }
}
