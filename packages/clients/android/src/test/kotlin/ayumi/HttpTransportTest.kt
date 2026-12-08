package ayumi

import java.io.ByteArrayOutputStream
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import java.util.zip.GZIPOutputStream
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HttpTransportTest {
    private val network = Executors.newSingleThreadExecutor()
    private val transport = AyumiHttpTransport(network)

    @After
    fun stop() {
        network.shutdownNow()
        network.awaitTermination(5, TimeUnit.SECONDS)
    }

    private class Outcome {
        val latch = CountDownLatch(1)
        val response = AtomicReference<AyumiResponse?>()
        var called = false
    }

    private fun post(url: String, body: String = "{\"events\":[]}"): Outcome {
        val outcome = Outcome()
        transport.post(url, body) { response ->
            outcome.called = true
            outcome.response.set(response)
            outcome.latch.countDown()
        }
        assertTrue("the transport answers", outcome.latch.await(15, TimeUnit.SECONDS))
        return outcome
    }

    @Test
    fun postsJsonWithoutCookiesAndReadsTheBody() {
        LoopbackServer { ScriptedResponse(200, listOf("Content-Type" to "application/json"), "{\"accepted\":1}".toByteArray()) }.use { server ->
            val body = "{\"clientKey\":\"ck\",\"events\":[{\"name\":\"買う\"}]}"
            val response = post(server.origin + "/base/v1/events", body).response.get()
            assertNotNull(response)
            assertEquals(200, response!!.status)
            assertEquals("{\"accepted\":1}", response.body)
            val request = server.requests.single()
            assertEquals("POST", request.method)
            assertEquals("/base/v1/events", request.path)
            assertEquals("application/json; charset=utf-8", request.headers["content-type"])
            assertNull(request.headers["cookie"])
            assertNull(request.headers["authorization"])
            assertEquals(body, request.body)
        }
    }

    @Test
    fun aRedirectIsReturnedAndNeverFollowed() {
        LoopbackServer { request ->
            if (request.path == "/v1/events") ScriptedResponse(302, listOf("Location" to "/elsewhere")) else ScriptedResponse(200)
        }.use { server ->
            val response = post(server.origin + "/v1/events").response.get()
            assertEquals(302, response!!.status)
            Thread.sleep(200)
            assertEquals(listOf("/v1/events"), server.requests.map { it.path })
        }
    }

    @Test
    fun retryAfterAndErrorBodiesAreRead() {
        LoopbackServer { ScriptedResponse(429, listOf("Retry-After" to "30"), "{\"error\":{}}".toByteArray()) }.use { server ->
            val response = post(server.origin + "/v1/events").response.get()!!
            assertEquals(429, response.status)
            assertEquals("30", response.retryAfter)
            assertEquals("{\"error\":{}}", response.body)
        }
    }

    @Test
    fun aGzipBodyIsDecoded() {
        val json = "{\"messages\":[" + "{\"x\":1},".repeat(200) + "{\"x\":2}]}"
        val packed = ByteArrayOutputStream().also { out -> GZIPOutputStream(out).use { it.write(json.toByteArray()) } }.toByteArray()
        LoopbackServer { ScriptedResponse(200, listOf("Content-Encoding" to "gzip"), packed) }.use { server ->
            val response = post(server.origin + "/v1/decide").response.get()!!
            assertEquals(json, response.body)
            assertEquals("gzip", server.requests.single().headers["accept-encoding"])
        }
    }

    @Test
    fun aBodyOverOneMebibyteKeepsTheStatusAndDropsTheBody() {
        val large = ByteArray(AyumiHttpTransport.MAX_RESPONSE_BYTES + 1) { 'a'.code.toByte() }
        LoopbackServer { ScriptedResponse(200, emptyList(), large) }.use { server ->
            val response = post(server.origin + "/v1/decide").response.get()!!
            assertEquals(200, response.status)
            assertNull(response.body)
        }
        val bomb = ByteArrayOutputStream().also { out ->
            GZIPOutputStream(out).use { zip -> repeat(2048) { zip.write(ByteArray(1024)) } }
        }.toByteArray()
        LoopbackServer { ScriptedResponse(200, listOf("Content-Encoding" to "gzip"), bomb) }.use { server ->
            val response = post(server.origin + "/v1/decide").response.get()!!
            assertEquals(200, response.status)
            assertNull(response.body)
        }
    }

    @Test
    fun aRefusedConnectionIsANetworkError() {
        val port = ServerSocket(0).use { it.localPort }
        val outcome = post("http://127.0.0.1:$port/v1/events")
        assertTrue(outcome.called)
        assertNull(outcome.response.get())
    }

    @Test
    fun aCancelledRequestCompletesWithoutAResponse() {
        val release = CountDownLatch(1)
        LoopbackServer {
            release.await(5, TimeUnit.SECONDS)
            ScriptedResponse(200, emptyList(), "{}".toByteArray())
        }.use { server ->
            val outcome = Outcome()
            val handle = transport.post(server.origin + "/v1/events", "{}") { response ->
                outcome.response.set(response)
                outcome.called = true
                outcome.latch.countDown()
            }
            assertNotNull(server.next())
            handle.cancel()
            release.countDown()
            assertTrue(outcome.latch.await(15, TimeUnit.SECONDS))
            assertNull(outcome.response.get())
        }
    }
}
