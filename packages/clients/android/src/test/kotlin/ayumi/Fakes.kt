package ayumi

const val START_MS = 1_796_117_400_000L

class FakeTimers {
    private class Task(val due: Long, val order: Int, val action: () -> Unit) {
        var cancelled = false
    }

    var now = START_MS
    private var counter = 0
    private val tasks = ArrayList<Task>()

    internal fun schedule(delayMs: Long, action: () -> Unit): AyumiCancellable {
        val task = Task(now + maxOf(0L, delayMs), counter++, action)
        tasks.add(task)
        return AyumiCancellable { task.cancelled = true }
    }

    fun advance(ms: Long) {
        val target = now + ms
        while (true) {
            val next = tasks.filter { !it.cancelled && it.due <= target }.minWithOrNull(compareBy({ it.due }, { it.order })) ?: break
            tasks.remove(next)
            now = maxOf(now, next.due)
            next.action()
        }
        now = target
        tasks.removeAll { it.cancelled }
    }

    fun activeCount(): Int = tasks.count { !it.cancelled }
}

internal class FakeStore : AyumiStore {
    val values = LinkedHashMap<String, String>()
    var loadable = true
    var failingWrites = 0
    var failQueueWrites = false
    val writes = ArrayList<String>()

    override fun load(): Boolean = loadable

    override fun read(key: String): String? = values[key]

    override fun write(key: String, value: String): Boolean {
        writes.add(key)
        if (key == AyumiKeys.QUEUE && (failQueueWrites || failingWrites > 0)) {
            if (failingWrites > 0) failingWrites -= 1
            return false
        }
        values[key] = value
        return true
    }

    override fun remove(key: String) {
        values.remove(key)
    }

    fun storedQueue(): List<Json> = (Json.parse(values[AyumiKeys.QUEUE], Int.MAX_VALUE) as? Json.Arr)?.items.orEmpty()
}

internal class FakeRequest(val url: String, val body: String, val completion: (AyumiResponse?) -> Unit) {
    var cancelled = false
    var answered = false
    val envelope: Map<String, Json> = Json.parse(body, Int.MAX_VALUE)!!.fieldsOrNull!!
    val path: String get() = url.substringAfter("example.com")
    val events: List<Map<String, Json>> get() = (envelope["events"] as Json.Arr).items.map { it.fieldsOrNull!! }
    val types: List<String> get() = events.map { it["type"]!!.string!! }
}

internal class FakeTransport : AyumiTransport {
    val requests = ArrayList<FakeRequest>()

    override fun post(url: String, body: String, completion: (AyumiResponse?) -> Unit): AyumiCancellable {
        val request = FakeRequest(url, body, completion)
        requests.add(request)
        return AyumiCancellable { request.cancelled = true }
    }

    val open: FakeRequest? get() = requests.lastOrNull { !it.answered }
    val last: FakeRequest get() = requests.last()

    fun respond(status: Int = 200, body: String? = "{\"accepted\":0,\"rejected\":[],\"warnings\":[]}", retryAfter: String? = null) {
        val request = open ?: throw AssertionError("no open request")
        request.answered = true
        request.completion(AyumiResponse(status, retryAfter, body))
    }

    fun failNetwork() {
        val request = open ?: throw AssertionError("no open request")
        request.answered = true
        request.completion(null)
    }
}

internal class FakeSurface(val request: AyumiSurfaceRequest, val callbacks: AyumiSurfaceCallbacks) : AyumiSurface {
    val shown = ArrayList<AyumiRect>()
    var disposed = false

    override fun show(rect: AyumiRect) {
        shown.add(rect)
    }

    override fun dispose() {
        disposed = true
    }

    fun ready(x: Int = 0, y: Int = 0, width: Int = 300, height: Int = 200) =
        callbacks.bridge("{\"type\":\"ready\",\"x\":$x,\"y\":$y,\"width\":$width,\"height\":$height}")

    fun click(label: String? = null, link: Int? = null) {
        val labelJson = label?.let { Json.Str(it).encoded() } ?: "null"
        callbacks.bridge("{\"type\":\"click\",\"label\":$labelJson,\"link\":${link ?: "null"}}")
    }

    fun dismiss() = callbacks.bridge("{\"type\":\"dismiss\"}")
}

internal class Harness(
    val config: AyumiConfig = AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = "ck_android_0123456789abcdef0123456789abcdef"),
    val store: FakeStore = FakeStore(),
    val timers: FakeTimers = FakeTimers(),
) {
    val transport = FakeTransport()
    val surfaces = ArrayList<FakeSurface>()
    var surfacesAvailable = true
    val logs = ArrayList<String>()
    val opened = ArrayList<String>()
    private var seed = 0x2545F4914F6CDD1DL

    val environment =
        AyumiEnvironment(
            store = store,
            transport = transport,
            schedule = { delay, action -> timers.schedule(delay, action) },
            now = { timers.now },
            random = { nextRandom() },
            surfaces = { request, callbacks ->
                if (surfacesAvailable) FakeSurface(request, callbacks).also { surfaces.add(it) } else null
            },
            execute = { action -> action() },
            log = { logs.add(it) },
            openLink = { opened.add(it) },
        )

    val engine: AyumiEngine = AyumiEngine.make(config, environment) ?: throw AssertionError("engine not created")

    fun nextRandom(): Long {
        seed += -0x61c8864680b583ebL
        var z = seed
        z = (z xor (z ushr 30)) * -0x40a7b892e31b1a47L
        z = (z xor (z ushr 27)) * -0x6b2fb644ecceee15L
        return z xor (z ushr 31)
    }

    fun boot(foreground: Boolean = true): Harness {
        val device = AyumiRules.device("ja-JP", "Asia/Tokyo", "2.4.0", "15", tablet = false)
        if (!engine.boot(device, foreground)) throw AssertionError("boot failed")
        return this
    }

    fun queuedTypes(): List<String> = engine.queue.map { it.type }

    fun acknowledge() {
        while (transport.open != null) transport.respond()
    }
}

internal fun decisionBody(vararg messages: String): String =
    "{\"accepted\":1,\"rejected\":[],\"warnings\":[],\"messages\":[${messages.joinToString(",")}]}"

internal fun message(
    campaignId: String = "cmp_01jabcdefghjkmnpqrstvwxyz0",
    variantId: String? = "var_01jabcdefghjkmnpqrstvwxyz0",
    token: String = "tok.en-1_${campaignId.takeLast(4)}",
    coexistence: String = "exclusive",
    trigger: String = "{\"type\":\"immediate\"}",
    position: String = "center",
    backdrop: Boolean = false,
    dismissOnBackdrop: Boolean = false,
    links: List<String> = emptyList(),
    system: String? = null,
): String {
    val fields = LinkedHashMap<String, Json>()
    fields["campaignId"] = Json.Str(campaignId)
    fields["variantId"] = if (system != null) Json.Str("system") else variantId?.let { Json.Str(it) } ?: Json.Null
    fields["token"] = Json.Str(if (system != null) "" else token)
    fields["coexistence"] = Json.Str(coexistence)
    fields["trigger"] = Json.parse(trigger, Int.MAX_VALUE)!!
    if (variantId == null && system == null) {
        fields["layout"] = Json.Null
        fields["content"] = Json.Null
    } else {
        fields["layout"] =
            Json.obj(
                "position" to Json.Str(position),
                "backdrop" to Json.Bool(backdrop),
                "dismissOnBackdrop" to Json.Bool(dismissOnBackdrop),
                "closeButton" to Json.Bool(true),
            )
        fields["content"] =
            Json.obj(
                "document" to Json.Str("<!doctype html><html><body>message $campaignId</body></html>"),
                "links" to Json.Arr(links.map { Json.Str(it) }),
            )
    }
    if (system != null) fields["system"] = Json.Str(system)
    return Json.Obj(fields).encoded()
}
