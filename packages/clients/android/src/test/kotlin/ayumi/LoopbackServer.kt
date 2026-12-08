package ayumi

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException
import java.util.Collections
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

class RecordedRequest(val method: String, val path: String, val headers: Map<String, String>, val body: String)

class ScriptedResponse(val status: Int, val headers: List<Pair<String, String>> = emptyList(), val body: ByteArray = ByteArray(0))

class LoopbackServer(private val respond: (RecordedRequest) -> ScriptedResponse) : AutoCloseable {
    private val socket = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
    val requests: MutableList<RecordedRequest> = Collections.synchronizedList(ArrayList())
    private val arrivals = LinkedBlockingQueue<RecordedRequest>()
    val port: Int get() = socket.localPort
    val origin: String get() = "http://127.0.0.1:$port"

    private val thread =
        Thread {
            while (!socket.isClosed) {
                try {
                    socket.accept().use { client ->
                        val input = BufferedInputStream(client.getInputStream())
                        val request = read(input) ?: return@use
                        requests.add(request)
                        arrivals.add(request)
                        val response = respond(request)
                        val out = client.getOutputStream()
                        val head = StringBuilder("HTTP/1.1 ${response.status} Status\r\n")
                        for ((name, value) in response.headers) head.append("$name: $value\r\n")
                        head.append("Content-Length: ${response.body.size}\r\nConnection: close\r\n\r\n")
                        out.write(head.toString().toByteArray(Charsets.US_ASCII))
                        out.write(response.body)
                        out.flush()
                    }
                } catch (_: SocketException) {
                    return@Thread
                }
            }
        }.apply {
            isDaemon = true
            start()
        }

    fun next(timeoutMs: Long = 10_000): RecordedRequest? = arrivals.poll(timeoutMs, TimeUnit.MILLISECONDS)

    private fun read(input: InputStream): RecordedRequest? {
        val requestLine = line(input) ?: return null
        val headers = LinkedHashMap<String, String>()
        while (true) {
            val header = line(input) ?: return null
            if (header.isEmpty()) break
            val colon = header.indexOf(':')
            if (colon > 0) headers[header.substring(0, colon).trim().lowercase()] = header.substring(colon + 1).trim()
        }
        val length = headers["content-length"]?.toIntOrNull() ?: 0
        val body = ByteArray(length)
        var read = 0
        while (read < length) {
            val count = input.read(body, read, length - read)
            if (count < 0) break
            read += count
        }
        val parts = requestLine.split(' ')
        return RecordedRequest(parts[0], parts.getOrElse(1) { "" }, headers, String(body, Charsets.UTF_8))
    }

    private fun line(input: InputStream): String? {
        val out = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b < 0) return null
            if (b == '\n'.code) return out.toString(Charsets.US_ASCII.name()).trimEnd('\r')
            out.write(b)
        }
    }

    override fun close() {
        socket.close()
        thread.join(2_000)
    }
}
