package ayumi

import android.annotation.SuppressLint
import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Rect
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.UserManager
import android.util.AtomicFile
import android.util.Log
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.lang.ref.WeakReference
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Collections
import java.util.WeakHashMap
import java.util.concurrent.Executor
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ThreadFactory
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import java.util.zip.GZIPInputStream

// ---------------------------------------------------------------------------------------------
// Public API (SPEC §14.9)
// ---------------------------------------------------------------------------------------------

data class AyumiConfig(
    val endpoint: String,
    val clientKey: String,
    val autoScreenTracking: Boolean = true,
    val autoLifecycle: Boolean = true,
    val requireConsent: Boolean = false,
    val linkSchemes: List<String> = emptyList(),
    val allowHttpLinks: Boolean = false,
    val appVersion: String? = null,
    val debug: Boolean = false,
)

interface AyumiEvent {
    val name: String
    val properties: Map<String, Any>
}

interface AyumiScreenNaming {
    val ayumiScreenName: String?
}

object Ayumi {
    @Volatile
    var onLink: ((Uri) -> Boolean)? = null

    private val started = AtomicBoolean(false)
    private val executor =
        ScheduledThreadPoolExecutor(1, AyumiThreads("ayumi")).apply {
            removeOnCancelPolicy = true
        }
    private val commands = AyumiCommands(executor)

    fun start(application: Application, config: AyumiConfig) =
        guarded {
            if (!started.compareAndSet(false, true)) return@guarded
            val platform = AyumiPlatform(application, config, executor)
            platform.install()
            platform.whenUnlocked { executor.execute(AyumiSafe { prepare(platform, config) }) }
        }

    fun record(name: String, properties: Map<String, Any> = emptyMap()) = guarded { commands.record(name, properties) }

    fun record(event: AyumiEvent) = guarded { record(event.name, event.properties) }

    fun setUser(userId: String, proof: String? = null, profile: Map<String, Any> = emptyMap()) =
        guarded { commands.setUser(userId, proof, profile) }

    fun setProfile(profile: Map<String, Any>) = guarded { commands.setProfile(profile) }

    fun screen(name: String) = guarded { commands.screen(name) }

    fun reset() = guarded { commands.reset() }

    fun optOut() = guarded { commands.optOut() }

    fun optIn() = guarded { commands.optIn() }

    fun flush() = guarded { commands.flush() }

    fun preview(on: Boolean) = guarded { commands.preview(on) }

    fun setPushToken(token: String?) = guarded { commands.setPushToken(token) }

    fun pushOpened(data: Map<String, String>): Uri? =
        try {
            commands.pushOpened(data)?.let { Uri.parse(it) }
        } catch (_: Exception) {
            null
        }

    fun pushOpened(extras: Bundle?): Uri? {
        if (extras == null) return null
        return try {
            val data = HashMap<String, String>()
            for (key in listOf("ayumi", "ayumi_link")) extras.getString(key)?.let { data[key] = it }
            pushOpened(data)
        } catch (_: Exception) {
            null
        }
    }

    internal fun lifecycle(foreground: Boolean) = guarded { commands.lifecycle(foreground) }

    private fun prepare(platform: AyumiPlatform, config: AyumiConfig) {
        val created = AyumiEngine.make(config, platform.environment())
        if (created == null) {
            commands.discard()
            return
        }
        commands.start(created, platform.device(), platform.isForeground)
    }

    private inline fun guarded(action: () -> Unit) {
        try {
            action()
        } catch (_: Exception) {
            return
        }
    }
}

internal class AyumiCommands(private val executor: Executor) {
    companion object {
        const val MAX_BUFFERED_COMMANDS = 200
    }

    // Invariant: `engine` and `buffered` are read and written only on `executor`.
    private var engine: AyumiEngine? = null
    private val buffered = ArrayList<(AyumiEngine) -> Unit>()

    @Volatile
    private var linkRules: Pair<List<String>, Boolean>? = null

    fun record(name: String, properties: Map<String, Any>) {
        val converted = AyumiValues.scalarMap(properties)
        dispatch { it.record(name, converted) }
    }

    fun setUser(userId: String, proof: String?, profile: Map<String, Any>) {
        val converted = AyumiValues.scalarMap(profile)
        dispatch { it.setUser(userId, proof, converted) }
    }

    fun setProfile(profile: Map<String, Any>) {
        val converted = AyumiValues.scalarMap(profile)
        dispatch { it.setProfile(converted) }
    }

    fun screen(name: String) {
        val valid = AyumiRules.validateScreenName(name)
        if (valid == null) dispatch { it.debug("screen dropped: invalid name") } else dispatch { it.screen(valid) }
    }

    // Consent changes and reset are never dropped from the start-up buffer, so that an opt-out always takes effect.
    fun reset() = dispatch(alwaysKept = true) { it.reset() }

    fun optOut() = dispatch(alwaysKept = true) { it.optOut() }

    fun optIn() = dispatch(alwaysKept = true) { it.optIn() }

    fun flush() = dispatch { it.flush() }

    fun preview(on: Boolean) = dispatch { it.preview(on) }

    fun setPushToken(token: String?) = dispatch { it.setPushToken(token) }

    fun pushOpened(data: Map<String, Any?>): String? {
        val rules = linkRules
        val opened = AyumiRules.pushOpenData(data, rules?.first.orEmpty(), rules?.second == true)
        val token = data["ayumi"] as? String
        if (!opened.record || token == null) return null
        dispatch { it.pushOpened(token) }
        return if (rules == null) null else opened.link
    }

    fun lifecycle(foreground: Boolean) {
        executor.execute(
            AyumiSafe {
                val current = engine ?: return@AyumiSafe
                if (foreground) current.foreground() else current.background()
            },
        )
    }

    // Nothing is sent before the kept calls are replayed, so a kept optOut() stops what the last run left.
    fun start(created: AyumiEngine, device: Json.Obj, foreground: Boolean) {
        created.holdDelivery()
        if (!created.boot(device, foreground)) {
            discard()
            return
        }
        activate(created)
        created.releaseDelivery()
    }

    fun activate(created: AyumiEngine) {
        engine = created
        linkRules = created.config.linkSchemes to created.config.allowHttpLinks
        val pending = buffered.toList()
        buffered.clear()
        for (command in pending) AyumiSafe { command(created) }.run()
    }

    fun discard() {
        buffered.clear()
    }

    private fun dispatch(alwaysKept: Boolean = false, command: (AyumiEngine) -> Unit) {
        executor.execute(
            AyumiSafe {
                val current = engine
                if (current != null) {
                    command(current)
                } else if (alwaysKept || buffered.size < MAX_BUFFERED_COMMANDS) {
                    buffered.add(command)
                }
            },
        )
    }
}

internal class AyumiSafe(private val action: () -> Unit) : Runnable {
    override fun run() {
        try {
            action()
        } catch (_: Exception) {
            return
        }
    }
}

internal class AyumiThreads(private val name: String) : ThreadFactory {
    override fun newThread(runnable: Runnable): Thread =
        Thread(runnable, name).apply {
            isDaemon = true
        }
}

internal object AyumiValues {
    private const val MAX_SAFE_LONG = 9_007_199_254_740_991L

    fun scalarMap(input: Map<String, Any>): Map<String, Json>? {
        val raw: Map<*, *> = input
        val result = LinkedHashMap<String, Json>()
        for ((key, value) in raw) {
            if (key !is String) return null
            result[key] = scalar(value) ?: return null
        }
        return result
    }

    private fun scalar(value: Any?): Json? =
        when (value) {
            null -> Json.Null
            is String -> Json.Str(value)
            is Boolean -> Json.Bool(value)
            is Int -> Json.Num(value.toDouble())
            is Long -> if (value > MAX_SAFE_LONG || value < -MAX_SAFE_LONG) null else Json.Num(value.toDouble())
            is Double -> Json.Num(value)
            else -> null
        }
}

// ---------------------------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------------------------

internal sealed class Json {
    object Null : Json()

    data class Bool(val value: Boolean) : Json()

    data class Num(val value: Double) : Json()

    data class Str(val value: String) : Json()

    data class Arr(val items: List<Json>) : Json()

    data class Obj(val fields: Map<String, Json>) : Json()

    val string: String? get() = (this as? Str)?.value
    val number: Double? get() = (this as? Num)?.value
    val fieldsOrNull: Map<String, Json>? get() = (this as? Obj)?.fields
    val isNull: Boolean get() = this === Null

    fun encoded(): String = StringBuilder().also { write(it) }.toString()

    private fun write(out: StringBuilder) {
        when (this) {
            Null -> out.append("null")
            is Bool -> out.append(if (value) "true" else "false")
            is Num -> out.append(formatNumber(value))
            is Str -> writeString(value, out)
            is Arr -> {
                out.append('[')
                items.forEachIndexed { index, item ->
                    if (index > 0) out.append(',')
                    item.write(out)
                }
                out.append(']')
            }
            is Obj -> {
                out.append('{')
                var first = true
                for ((key, item) in fields) {
                    if (!first) out.append(',')
                    first = false
                    writeString(key, out)
                    out.append(':')
                    item.write(out)
                }
                out.append('}')
            }
        }
    }

    companion object {
        const val MAX_DEPTH = 32
        private const val MAX_EXACT = 9_007_199_254_740_992.0

        fun obj(vararg pairs: Pair<String, Json>): Obj = Obj(linkedMapOf(*pairs))

        fun parse(text: String?, maxUnits: Int): Json? {
            if (text == null || text.length > maxUnits) return null
            return JsonParser(text).parseDocument()
        }

        fun formatNumber(value: Double): String {
            if (!value.isFinite()) return "null"
            if (value == Math.rint(value) && Math.abs(value) <= MAX_EXACT) return value.toLong().toString()
            return value.toString()
        }

        private fun writeString(text: String, out: StringBuilder) {
            out.append('"')
            var index = 0
            while (index < text.length) {
                val c = text[index]
                when {
                    c == '"' -> out.append("\\\"")
                    c == '\\' -> out.append("\\\\")
                    c == '\n' -> out.append("\\n")
                    c == '\r' -> out.append("\\r")
                    c == '\t' -> out.append("\\t")
                    c.code < 0x20 || c == ' ' || c == ' ' -> appendEscape(c, out)
                    Character.isHighSurrogate(c) &&
                        index + 1 < text.length &&
                        Character.isLowSurrogate(text[index + 1]) -> {
                        out.append(c).append(text[index + 1])
                        index += 1
                    }
                    Character.isSurrogate(c) -> appendEscape(c, out)
                    else -> out.append(c)
                }
                index += 1
            }
            out.append('"')
        }

        private fun appendEscape(c: Char, out: StringBuilder) {
            val hex = Integer.toHexString(c.code)
            out.append("\\u")
            repeat(4 - hex.length) { out.append('0') }
            out.append(hex)
        }
    }
}

private class JsonParser(private val text: String) {
    private var index = 0

    fun parseDocument(): Json? {
        val value = parseValue(0) ?: return null
        skipSpace()
        return if (index == text.length) value else null
    }

    private fun skipSpace() {
        while (index < text.length) {
            val c = text[index]
            if (c != ' ' && c != '\t' && c != '\n' && c != '\r') return
            index += 1
        }
    }

    private fun parseValue(depth: Int): Json? {
        if (depth > Json.MAX_DEPTH) return null
        skipSpace()
        if (index >= text.length) return null
        return when (text[index]) {
            '{' -> parseObject(depth)
            '[' -> parseArray(depth)
            '"' -> parseString()?.let { Json.Str(it) }
            't' -> literal("true", Json.Bool(true))
            'f' -> literal("false", Json.Bool(false))
            'n' -> literal("null", Json.Null)
            else -> parseNumber()
        }
    }

    private fun literal(word: String, value: Json): Json? {
        if (!text.startsWith(word, index)) return null
        index += word.length
        return value
    }

    private fun parseObject(depth: Int): Json? {
        index += 1
        val fields = LinkedHashMap<String, Json>()
        skipSpace()
        if (index < text.length && text[index] == '}') {
            index += 1
            return Json.Obj(fields)
        }
        while (true) {
            skipSpace()
            if (index >= text.length || text[index] != '"') return null
            val key = parseString() ?: return null
            skipSpace()
            if (index >= text.length || text[index] != ':') return null
            index += 1
            val value = parseValue(depth + 1) ?: return null
            fields.remove(key)
            fields[key] = value
            skipSpace()
            if (index >= text.length) return null
            when (text[index]) {
                ',' -> index += 1
                '}' -> {
                    index += 1
                    return Json.Obj(fields)
                }
                else -> return null
            }
        }
    }

    private fun parseArray(depth: Int): Json? {
        index += 1
        val items = ArrayList<Json>()
        skipSpace()
        if (index < text.length && text[index] == ']') {
            index += 1
            return Json.Arr(items)
        }
        while (true) {
            items.add(parseValue(depth + 1) ?: return null)
            skipSpace()
            if (index >= text.length) return null
            when (text[index]) {
                ',' -> index += 1
                ']' -> {
                    index += 1
                    return Json.Arr(items)
                }
                else -> return null
            }
        }
    }

    private fun parseString(): String? {
        index += 1
        val out = StringBuilder()
        while (index < text.length) {
            val c = text[index]
            index += 1
            when {
                c == '"' -> return out.toString()
                c == '\\' -> if (!parseEscape(out)) return null
                c.code < 0x20 -> return null
                else -> out.append(c)
            }
        }
        return null
    }

    private fun parseEscape(out: StringBuilder): Boolean {
        if (index >= text.length) return false
        val c = text[index]
        index += 1
        when (c) {
            '"' -> out.append('"')
            '\\' -> out.append('\\')
            '/' -> out.append('/')
            'b' -> out.append('\b')
            'f' -> out.append('\u000C')
            'n' -> out.append('\n')
            'r' -> out.append('\r')
            't' -> out.append('\t')
            'u' -> {
                if (index + 4 > text.length) return false
                var code = 0
                for (offset in 0 until 4) {
                    val digit = Character.digit(text[index + offset], 16)
                    if (digit < 0) return false
                    code = code * 16 + digit
                }
                index += 4
                out.append(code.toChar())
            }
            else -> return false
        }
        return true
    }

    private fun parseNumber(): Json? {
        val start = index
        if (index < text.length && text[index] == '-') index += 1
        if (index >= text.length) return null
        if (text[index] == '0') {
            index += 1
        } else if (text[index] in '1'..'9') {
            while (index < text.length && text[index] in '0'..'9') index += 1
        } else {
            return null
        }
        if (index < text.length && text[index] == '.') {
            index += 1
            if (!digits()) return null
        }
        if (index < text.length && (text[index] == 'e' || text[index] == 'E')) {
            index += 1
            if (index < text.length && (text[index] == '+' || text[index] == '-')) index += 1
            if (!digits()) return null
        }
        val value = text.substring(start, index).toDoubleOrNull() ?: return null
        return Json.Num(value)
    }

    private fun digits(): Boolean {
        val start = index
        while (index < text.length && text[index] in '0'..'9') index += 1
        return index > start
    }
}

// ---------------------------------------------------------------------------------------------
// Rules shared with every client (the conformance vectors of SPEC §14.8)
// ---------------------------------------------------------------------------------------------

internal enum class AyumiGateOutcome(val wire: String) {
    IMPRESSION("impression"),
    EXPOSURE("exposure"),
    OCCUPIED("occupied"),
    FAILED("failed"),
    DISCARD("discard"),
    IGNORE("ignore"),
    SYSTEM("system"),
}

internal class AyumiGate {
    private class Visible(val campaignId: String, val exclusive: Boolean, val position: String?)

    private val handled = HashSet<String>()
    private var exclusiveExposed = false
    private val visible = ArrayList<Visible>()

    fun fire(
        campaignId: String,
        variantId: String?,
        exclusive: Boolean,
        position: String?,
        system: Boolean,
        renders: Boolean?,
    ): AyumiGateOutcome {
        if (system) return AyumiGateOutcome.SYSTEM
        if (!handled.add(campaignId)) return AyumiGateOutcome.IGNORE
        if (exclusive && (exclusiveExposed || visible.any { it.exclusive })) return AyumiGateOutcome.DISCARD
        if (exclusive) exclusiveExposed = true
        if (variantId == null) return AyumiGateOutcome.EXPOSURE
        if (visible.any { it.position == position }) return AyumiGateOutcome.OCCUPIED
        if (renders == false) return AyumiGateOutcome.FAILED
        visible.add(Visible(campaignId, exclusive, position))
        return AyumiGateOutcome.IMPRESSION
    }

    fun close(campaignId: String): Boolean {
        val index = visible.indexOfFirst { it.campaignId == campaignId }
        if (index < 0) return false
        visible.removeAt(index)
        return true
    }
}

internal class AyumiCondition(val property: String, val operator: String, val value: Json?)

internal sealed class AyumiBridgeMessage {
    data class Ready(val rect: AyumiRect) : AyumiBridgeMessage()

    data class Click(val label: String?, val link: Int?) : AyumiBridgeMessage()

    object Dismiss : AyumiBridgeMessage()
}

internal data class AyumiRect(val x: Double, val y: Double, val width: Double, val height: Double)

internal class AyumiBatchItem(val visitorId: String, val createdAtMs: Long, val bytes: Int)

internal class AyumiBatch(val expired: List<Int>, val take: Int)

internal object AyumiRules {
    const val MAX_SAFE_INTEGER = 9_007_199_254_740_991.0
    const val SESSION_TIMEOUT_MS = 30L * 60 * 1000
    const val WEEK_MS = 7L * 24 * 60 * 60 * 1000
    const val BATCH_EVENTS = 20
    const val BATCH_BYTES = 61_440
    const val QUEUE_EVENTS = 1000
    const val QUEUE_UNITS = 524_288
    const val MAX_DWELL_MS = 86_400_000L

    private val forbiddenKeys = setOf("__proto__", "prototype", "constructor")
    val operators = setOf("eq", "neq", "gt", "gte", "lt", "lte", "contains", "exists", "not_exists")
    private val neverStartsSession =
        setOf(
            "page_leave",
            "screen_leave",
            "app_background",
            "campaign_exposure",
            "campaign_impression",
            "campaign_click",
            "campaign_dismiss",
        )
    private val neverFollowed =
        setOf("javascript", "data", "vbscript", "blob", "file", "about", "intent", "content", "filesystem", "view-source")
    private val neverListed = setOf("ws", "wss", "ftp")
    val eventTypes =
        setOf(
            "session_start",
            "page_view",
            "page_leave",
            "screen_view",
            "screen_leave",
            "app_foreground",
            "app_background",
            "user_link",
            "profile_set",
            "custom",
            "campaign_exposure",
            "campaign_impression",
            "campaign_click",
            "campaign_dismiss",
            "push_open",
        )
    private const val CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789"

    fun isLetter(c: Char): Boolean = c in 'A'..'Z' || c in 'a'..'z'

    fun isDigit(c: Char): Boolean = c in '0'..'9'

    fun isLower(c: Char): Boolean = c in 'a'..'z'

    fun allUnits(text: String, min: Int, max: Int, allowed: (Char) -> Boolean): Boolean =
        text.length in min..max && text.all(allowed)

    fun isControl(c: Char): Boolean = c.code <= 0x1F || (c.code in 0x7F..0x9F)

    fun hasControl(text: String): Boolean = text.any { isControl(it) }

    fun truncateUnits(text: String, max: Int): String {
        if (text.length <= max) return text
        val end = if (Character.isHighSurrogate(text[max - 1])) max - 1 else max
        return text.substring(0, end)
    }

    private fun isEcmaSpace(c: Char): Boolean =
        when (c.code) {
            0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x20, 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF -> true
            else -> c.code in 0x2000..0x200A
        }

    fun ecmaTrim(text: String): String {
        var start = 0
        var end = text.length
        while (start < end && isEcmaSpace(text[start])) start += 1
        while (end > start && isEcmaSpace(text[end - 1])) end -= 1
        return text.substring(start, end)
    }

    // Validation (SPEC §3.2)

    fun validateEventName(name: String): Boolean {
        if (name.length !in 1..64 || !isLetter(name[0])) return false
        for (index in 1 until name.length) {
            val c = name[index]
            if (!(isLetter(c) || isDigit(c) || c == '_' || c == '.' || c == ':' || c == '-')) return false
        }
        val prefix = name.take(5).map { if (it in 'A'..'Z') it + 0x20 else it }.joinToString("")
        return prefix != "ayumi"
    }

    fun isPropertyKey(key: String): Boolean {
        if (key.length !in 1..64 || !(isLetter(key[0]) || key[0] == '_')) return false
        return key.all { isLetter(it) || isDigit(it) || it == '_' }
    }

    fun validateProperties(input: Json): Map<String, Json>? = validateMap(input, 32, 1024)

    fun validateProfile(input: Json): Map<String, Json>? = validateMap(input, 50, 256)

    fun validateMap(input: Json, maxCount: Int, maxString: Int): Map<String, Json>? {
        val map = input.fieldsOrNull ?: return null
        val result = LinkedHashMap<String, Json>()
        for ((key, item) in map) {
            if (item.isNull) continue
            if (key in forbiddenKeys || !isPropertyKey(key)) return null
            if (!validScalar(item, maxString)) return null
            result[key] = item
            if (result.size > maxCount) return null
        }
        return result
    }

    fun validScalar(item: Json, maxString: Int): Boolean =
        when (item) {
            is Json.Str -> item.value.length <= maxString
            is Json.Bool -> true
            is Json.Num -> item.value.isFinite() && (item.value != Math.rint(item.value) || Math.abs(item.value) <= MAX_SAFE_INTEGER)
            else -> false
        }

    fun validateUserId(input: String): String? {
        val value = ecmaTrim(input)
        if (value.length !in 1..256 || hasControl(value)) return null
        return value
    }

    fun validateScreenName(input: String): String? {
        if (input.isEmpty() || hasControl(input)) return null
        return truncateUnits(input, 128)
    }

    fun truncateTitle(input: String): String = truncateUnits(input, 256)

    private fun isTokenUnit(c: Char): Boolean = isLetter(c) || isDigit(c) || c == '.' || c == '_' || c == '-'

    fun validProof(proof: String): Boolean = allUnits(proof, 1, 256, ::isTokenUnit)

    fun validToken(token: String): Boolean = allUnits(token, 1, 4096, ::isTokenUnit)

    fun validOpaqueId(value: String): Boolean = allUnits(value, 1, 256) { isTokenUnit(it) || it == ':' }

    fun validClientId(value: String): Boolean = allUnits(value, 16, 64) { isLower(it) || isDigit(it) || it == '-' }

    // Trigger conditions (SPEC §7.4)

    fun parseConditions(input: Json?): List<AyumiCondition>? {
        if (input == null || input.isNull) return emptyList()
        val items = (input as? Json.Arr)?.items ?: return null
        if (items.size > 5) return null
        val result = ArrayList<AyumiCondition>()
        for (item in items) {
            val map = item.fieldsOrNull ?: return null
            val property = map["property"]?.string ?: return null
            val operator = map["operator"]?.string ?: return null
            if (property.length > 64 || operator !in operators) return null
            val value = map["value"]
            when (value) {
                null, Json.Null -> result.add(AyumiCondition(property, operator, null))
                is Json.Str, is Json.Num, is Json.Bool -> result.add(AyumiCondition(property, operator, value))
                else -> return null
            }
        }
        return result
    }

    fun evaluateConditions(conditions: List<AyumiCondition>, properties: Map<String, Json>): Boolean =
        conditions.all { evaluateCondition(it, properties) }

    fun evaluateCondition(condition: AyumiCondition, properties: Map<String, Json>): Boolean {
        val actual = properties[condition.property]?.takeUnless { it.isNull }
        val expected = condition.value
        return when (condition.operator) {
            "exists" -> actual != null
            "not_exists" -> actual == null
            "eq" -> actual != null && expected != null && sameScalar(actual, expected)
            "neq" -> actual == null || expected == null || !sameScalar(actual, expected)
            "gt", "gte", "lt", "lte" -> {
                val a = actual?.number ?: return false
                val b = expected?.number ?: return false
                when (condition.operator) {
                    "gt" -> a > b
                    "gte" -> a >= b
                    "lt" -> a < b
                    else -> a <= b
                }
            }
            "contains" -> {
                val a = actual?.string ?: return false
                val b = expected?.string ?: return false
                a.contains(b)
            }
            else -> false
        }
    }

    private fun sameScalar(a: Json, b: Json): Boolean =
        when {
            a is Json.Str && b is Json.Str -> a.value == b.value
            a is Json.Bool && b is Json.Bool -> a.value == b.value
            a is Json.Num && b is Json.Num -> a.value == b.value
            else -> false
        }

    // Time and back-off (SPEC §3.1, §14.2)

    fun formatTimestamp(epochMs: Long): String {
        val dayMs = 86_400_000L
        val days = epochMs.floorDiv(dayMs)
        val rest = epochMs.mod(dayMs)
        val z = days + 719_468
        val era = (if (z >= 0) z else z - 146_096) / 146_097
        val doe = z - era * 146_097
        val yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365
        val doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        val mp = (5 * doy + 2) / 153
        val day = doy - (153 * mp + 2) / 5 + 1
        val month = if (mp < 10) mp + 3 else mp - 9
        val year = yoe + era * 400 + (if (month <= 2) 1 else 0)
        return pad(year, 4) + "-" + pad(month, 2) + "-" + pad(day, 2) + "T" + pad(rest / 3_600_000, 2) + ":" +
            pad(rest / 60_000 % 60, 2) + ":" + pad(rest / 1000 % 60, 2) + "." + pad(rest % 1000, 3) + "Z"
    }

    private fun pad(value: Long, width: Int): String = value.toString().padStart(width, '0')

    fun parseRetryAfter(header: String?): Int? {
        if (header == null) return null
        val text = ecmaTrim(header)
        if (!allUnits(text, 1, 3, ::isDigit)) return null
        val seconds = text.toInt()
        return if (seconds in 1..600) seconds else null
    }

    private fun jsRound(value: Double): Long = Math.floor(value + 0.5).toLong()

    fun backoffDelayMs(failures: Int, retryAfter: String?, random: Double): Long {
        val seconds = parseRetryAfter(retryAfter)
        if (seconds != null) return jsRound(seconds * (1 + 0.2 * random) * 1000)
        val exponent = (failures - 1).coerceIn(0, 9)
        val base = minOf(300, 1 shl exponent)
        return jsRound(base * (0.8 + 0.4 * random) * 1000)
    }

    // Bridge and links (SPEC §8.6)

    fun validateBridgeMessage(json: String, linkCount: Int): AyumiBridgeMessage? {
        if (json.length > 4096) return null
        val map = Json.parse(json, 4096)?.fieldsOrNull ?: return null
        return when (map["type"]?.string) {
            "dismiss" -> AyumiBridgeMessage.Dismiss
            "ready" -> {
                val values = listOf("x", "y", "width", "height").map { key ->
                    val n = map[key]?.number ?: return null
                    if (!n.isFinite() || n < 0 || n > 100_000) return null
                    n
                }
                AyumiBridgeMessage.Ready(AyumiRect(values[0], values[1], values[2], values[3]))
            }
            "click" -> {
                val label =
                    when (val raw = map["label"]) {
                        null, Json.Null -> null
                        is Json.Str -> if (raw.value.length <= 64) raw.value else return null
                        else -> return null
                    }
                val link =
                    when (val raw = map["link"]) {
                        null, Json.Null -> null
                        is Json.Num -> {
                            val n = raw.value
                            if (!n.isFinite() || n != Math.rint(n) || n < 0 || n >= linkCount) return null
                            n.toInt()
                        }
                        else -> return null
                    }
                AyumiBridgeMessage.Click(label, link)
            }
            else -> null
        }
    }

    private fun hasUnsafeCharacter(url: String): Boolean =
        url.any { it.code <= 0x20 || it == '\\' || it.code in 0x7F..0x9F }

    fun mayFollowLink(url: String, linkSchemes: List<String>, allowHttpLinks: Boolean): Boolean {
        if (url.length > 2048 || hasUnsafeCharacter(url)) return false
        val colon = url.indexOf(':')
        if (colon < 1) return false
        val rawScheme = url.substring(0, colon)
        if (!isLetter(rawScheme[0]) || !rawScheme.all { isLetter(it) || isDigit(it) || it == '+' || it == '.' || it == '-' }) {
            return false
        }
        val scheme = asciiLower(rawScheme)
        if (scheme in neverFollowed) return false
        if (scheme == "https" || scheme == "http") {
            if (scheme == "http" && !allowHttpLinks) return false
            val rest = url.substring(colon + 1)
            if (!rest.startsWith("//")) return false
            val authority = rest.substring(2).takeWhile { it != '/' && it != '?' && it != '#' }
            return authority.isNotEmpty() && !authority.contains('@')
        }
        if (scheme == "mailto" || scheme == "tel") return true
        if (scheme in neverListed) return false
        return linkSchemes.any { asciiLower(it) == scheme }
    }

    fun asciiLower(text: String): String =
        buildString(text.length) { for (c in text) append(if (c in 'A'..'Z') c + 0x20 else c) }

    // Sessions and transport (SPEC §4.6, §14.2, CL-07)

    fun startsSession(lastEventAtMs: Long?, nowMs: Long, eventType: String): Boolean {
        if (eventType in neverStartsSession) return false
        if (lastEventAtMs == null) return true
        return nowMs - lastEventAtMs >= SESSION_TIMEOUT_MS
    }

    fun buildBatch(queue: List<AyumiBatchItem>, nowMs: Long): AyumiBatch {
        val expired = ArrayList<Int>()
        val alive = ArrayList<AyumiBatchItem>()
        queue.forEachIndexed { index, entry ->
            if (nowMs - entry.createdAtMs > WEEK_MS) expired.add(index) else alive.add(entry)
        }
        var take = 0
        var bytes = 0
        for (entry in alive) {
            if (take == BATCH_EVENTS) break
            if (take > 0 && (entry.visitorId != alive[0].visitorId || bytes + entry.bytes > BATCH_BYTES)) break
            take += 1
            bytes += entry.bytes
        }
        return AyumiBatch(expired, take)
    }

    fun isProtectedEvent(type: String): Boolean =
        type == "user_link" || type == "push_open" || type.startsWith("campaign_")

    fun overflowIndex(types: List<String>): Int {
        val index = types.indexOfFirst { !isProtectedEvent(it) }
        return if (index < 0) 0 else index
    }

    // Push (SPEC §14.4, CL-17)

    const val PUSH_REFRESH_MS = 30L * 24 * 60 * 60 * 1000

    private fun isPushTokenUnit(c: Char): Boolean = isLetter(c) || isDigit(c) || c == '_' || c == '.' || c == ':' || c == '-'

    private fun isBase64UrlUnit(c: Char): Boolean = isLetter(c) || isDigit(c) || c == '_' || c == '-'

    fun pushTokenValid(value: Any?): Boolean = value is String && allUnits(value, 32, 4096, ::isPushTokenUnit)

    fun openTokenShape(value: Any?): Boolean {
        if (value !is String || value.length > 1024) return false
        val parts = value.split('.')
        return parts.size == 2 && parts.all { it.isNotEmpty() && it.all(::isBase64UrlUnit) }
    }

    fun pushOpenData(data: Map<String, Any?>, linkSchemes: List<String>, allowHttpLinks: Boolean): AyumiPushOpen {
        if (!openTokenShape(data["ayumi"])) return AyumiPushOpen(false, null)
        val link = data["ayumi_link"] as? String
        val followed = link != null && mayFollowLink(link, linkSchemes, allowHttpLinks)
        return AyumiPushOpen(true, if (followed) link else null)
    }

    fun pushTokenDigest(token: String): String =
        MessageDigest.getInstance("SHA-256").digest(token.toByteArray(Charsets.UTF_8)).take(8)
            .joinToString("") { "%02x".format(it.toInt() and 0xFF) }

    fun pushRefreshDue(stored: AyumiPushRecord?, digest: String?, visitorId: String, nowMs: Long): String {
        if (digest == null) return if (stored == null) "none" else "remove"
        if (stored == null || stored.digest != digest || stored.visitorId != visitorId) return "register"
        if (nowMs < stored.atMs || nowMs - stored.atMs >= PUSH_REFRESH_MS) return "register"
        return "none"
    }

    fun classifyStatus(status: Int): String =
        when {
            status in 200..299 -> "remove"
            status == 408 || status == 429 || status in 500..599 -> "retry"
            else -> "drop"
        }

    // Configuration and device (SPEC §4.2, CL-11)

    fun validateEndpoint(endpoint: String): String? {
        if (endpoint.length > 2048 || hasUnsafeCharacter(endpoint)) return null
        val uri = try {
            java.net.URI(endpoint)
        } catch (_: java.net.URISyntaxException) {
            return null
        }
        val scheme = uri.scheme?.let(::asciiLower) ?: return null
        val host = uri.host ?: return null
        if (host.isEmpty() || uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) return null
        if (scheme != "https" && !(scheme == "http" && isLoopbackHost(host))) return null
        val authority = uri.rawAuthority ?: return null
        val path = (uri.rawPath ?: "").trimEnd('/')
        return "$scheme://$authority$path"
    }

    fun isLoopbackHost(host: String): Boolean {
        val lower = asciiLower(host)
        if (lower == "localhost" || lower == "::1" || lower == "[::1]") return true
        val parts = lower.split('.')
        if (parts.size != 4 || parts[0] != "127") return false
        return parts.all { part ->
            val n = if (part.length in 1..3 && part.all(::isDigit)) part.toInt() else return@all false
            n in 0..255 && n.toString() == part
        }
    }

    fun validClientKey(key: String): Boolean = key.length in 1..256 && !hasControl(key) && !key.contains(' ')

    fun validLocale(value: String?): String? =
        value?.takeIf { allUnits(it, 1, 35) { c -> isLetter(c) || isDigit(c) || c == '-' } }

    fun validTimezone(value: String?): String? =
        value?.takeIf { allUnits(it, 1, 64) { c -> isLetter(c) || isDigit(c) || c == '_' || c == '+' || c == '/' || c == '-' } }

    fun validShortText(value: String?): String? = value?.takeIf { it.length in 1..32 && !hasControl(it) }

    fun device(locale: String?, timezone: String?, appVersion: String?, osVersion: String?, tablet: Boolean): Json.Obj {
        val fields = linkedMapOf<String, Json>("deviceType" to Json.Str(if (tablet) "tablet" else "mobile"))
        validLocale(locale)?.let { fields["locale"] = Json.Str(it) }
        validTimezone(timezone)?.let { fields["timezone"] = Json.Str(it) }
        validShortText(appVersion)?.let { fields["appVersion"] = Json.Str(it) }
        validShortText(osVersion)?.let { fields["osVersion"] = Json.Str(it) }
        return Json.Obj(fields)
    }

    // Randomness

    private fun uniform(bound: Int, random: () -> Long): Int {
        val limit = Long.MAX_VALUE - Long.MAX_VALUE % bound
        while (true) {
            val value = random() ushr 1
            if (value < limit) return (value % bound).toInt()
        }
    }

    fun unitInterval(random: () -> Long): Double = (random() ushr 11).toDouble() * (1.0 / (1L shl 53))

    fun uuid(random: () -> Long): String {
        val bytes = ByteArray(16)
        for (half in 0 until 2) {
            val value = random()
            for (offset in 0 until 8) bytes[half * 8 + offset] = (value ushr (56 - 8 * offset)).toByte()
        }
        bytes[6] = ((bytes[6].toInt() and 0x0F) or 0x40).toByte()
        bytes[8] = ((bytes[8].toInt() and 0x3F) or 0x80).toByte()
        val hex = StringBuilder(36)
        bytes.forEachIndexed { index, byte ->
            if (index == 4 || index == 6 || index == 8 || index == 10) hex.append('-')
            hex.append(Character.forDigit((byte.toInt() shr 4) and 0xF, 16))
            hex.append(Character.forDigit(byte.toInt() and 0xF, 16))
        }
        return hex.toString()
    }

    fun previewCode(random: () -> Long): String =
        buildString(10) { repeat(10) { append(CODE_ALPHABET[uniform(CODE_ALPHABET.length, random)]) } }

    // Surface geometry (SPEC §8.6)

    fun clamp(rect: AyumiRect, width: Double, height: Double): AyumiRect {
        val left = minOf(rect.x, width)
        val top = minOf(rect.y, height)
        val right = minOf(rect.x + rect.width, width)
        val bottom = minOf(rect.y + rect.height, height)
        return AyumiRect(left, top, maxOf(0.0, right - left), maxOf(0.0, bottom - top))
    }
}

// ---------------------------------------------------------------------------------------------
// Seams: platform services, replaced by fakes in tests
// ---------------------------------------------------------------------------------------------

internal fun interface AyumiCancellable {
    fun cancel()
}

internal interface AyumiStore {
    fun load(): Boolean

    fun read(key: String): String?

    fun write(key: String, value: String): Boolean

    fun remove(key: String)
}

internal class AyumiResponse(val status: Int, val retryAfter: String?, val body: String?)

internal data class AyumiPushOpen(val record: Boolean, val link: String?)

internal data class AyumiPushRecord(val digest: String, val visitorId: String, val atMs: Long)

internal class AyumiPushRequest(val visitorId: String, val token: String?, val digest: String?, val pendingRemoval: Boolean) {
    var request: AyumiCancellable? = null
    var timeout: AyumiCancellable? = null
}

internal interface AyumiTransport {
    fun post(url: String, body: String, completion: (AyumiResponse?) -> Unit): AyumiCancellable
}

internal class AyumiSurfaceRequest(val document: String, val modal: Boolean, val dismissOnBackdrop: Boolean)

internal class AyumiSurfaceCallbacks(
    val bridge: (String) -> Unit,
    val failed: (String) -> Unit,
    val backdrop: () -> Unit,
    val back: () -> Unit,
)

internal interface AyumiSurface {
    fun show(rect: AyumiRect)

    fun dispose()
}

internal class AyumiEnvironment(
    val store: AyumiStore,
    val transport: AyumiTransport,
    val schedule: (delayMs: Long, action: () -> Unit) -> AyumiCancellable,
    val now: () -> Long,
    val random: () -> Long,
    val surfaces: (AyumiSurfaceRequest, AyumiSurfaceCallbacks) -> AyumiSurface?,
    val execute: (() -> Unit) -> Unit,
    val log: (String) -> Unit,
    val openLink: (String) -> Unit,
)

// ---------------------------------------------------------------------------------------------
// Engine: all state lives here and is touched only on the client's single executor
// ---------------------------------------------------------------------------------------------

internal object AyumiKeys {
    const val VISITOR = "ayumi.v"
    const val SESSION = "ayumi.s"
    const val CONSENT = "ayumi.c"
    const val QUEUE = "ayumi.q"
    const val LEAVE = "ayumi.l"
    const val PUSH = "ayumi.push"
    const val PUSH_REMOVAL = "ayumi.pr"
}

internal class AyumiSession(val id: String, var last: Long)

internal class AyumiQueueEntry(val visitorId: String, val createdAtMs: Long, val event: Map<String, Json>) {
    val stored: String =
        Json.obj("v" to Json.Str(visitorId), "t" to Json.Num(createdAtMs.toDouble()), "e" to Json.Obj(event)).encoded()
    val units: Int = stored.length
    val bytes: Int = Json.Obj(event).encoded().toByteArray(Charsets.UTF_8).size
    val id: String get() = event["id"]?.string ?: ""
    val type: String get() = event["type"]?.string ?: ""

    companion object {
        fun parse(input: Json?): AyumiQueueEntry? {
            val map = input?.fieldsOrNull ?: return null
            val visitorId = map["v"]?.string?.takeIf { AyumiRules.validClientId(it) } ?: return null
            val created = map["t"]?.number ?: return null
            if (created != Math.rint(created) || created < 0 || created > AyumiRules.MAX_SAFE_INTEGER) return null
            val event = map["e"]?.fieldsOrNull ?: return null
            val valid =
                event["id"]?.string?.let(AyumiRules::validClientId) == true &&
                    event["sessionId"]?.string?.let(AyumiRules::validClientId) == true &&
                    event["type"]?.string in AyumiRules.eventTypes &&
                    event["timestamp"]?.string != null
            return if (valid) AyumiQueueEntry(visitorId, created.toLong(), event) else null
        }
    }
}

internal enum class AyumiTransportState { IDLE, SENDING, BACKOFF }

internal class AyumiDecision(val locationSeq: Int) {
    var deadline: AyumiCancellable? = null
}

internal class AyumiFlight(
    val ids: Set<String>,
    val decision: AyumiDecision?,
    val generation: Int,
    val visitorId: String,
) {
    var request: AyumiCancellable? = null
    var timeout: AyumiCancellable? = null
}

internal class AyumiTrigger(
    val type: String,
    val dwellMs: Long = 0,
    val name: String? = null,
    val conditions: List<AyumiCondition> = emptyList(),
)

internal class AyumiMessage(
    val campaignId: String,
    val variantId: String?,
    val token: String,
    val exclusive: Boolean,
    val trigger: AyumiTrigger,
    val position: String?,
    val modal: Boolean,
    val dismissOnBackdrop: Boolean,
    val document: String?,
    val links: List<String>,
    val system: Boolean,
)

internal class AyumiArmed(val message: AyumiMessage) {
    var dwellTimer: AyumiCancellable? = null
}

internal class AyumiRecent(val name: String, val properties: Map<String, Json>)

internal class AyumiLocation(
    var seq: Int,
    val name: String,
    val leaveId: String,
    val sessionId: String,
    val visitorId: String,
) {
    var dwellMs = 0L
    var resumedAtMs: Long? = null
    var decisionWanted = false
    var gate = AyumiGate()
    val armed = ArrayList<AyumiArmed>()
    val recent = ArrayList<AyumiRecent>()

    fun dwell(now: Long): Long {
        val running = resumedAtMs?.let { maxOf(0L, now - it) } ?: 0L
        return minOf(AyumiRules.MAX_DWELL_MS, dwellMs + running)
    }

    fun pause(now: Long) {
        dwellMs = dwell(now)
        resumedAtMs = null
    }

    fun resume(now: Long) {
        if (resumedAtMs == null) resumedAtMs = now
    }
}

internal class AyumiPresented(val location: AyumiLocation, val message: AyumiMessage) {
    var surface: AyumiSurface? = null
    var readyTimer: AyumiCancellable? = null
    var ready = false
    var closed = false
}

internal class AyumiEngine private constructor(
    val config: AyumiConfig,
    private val env: AyumiEnvironment,
    private val endpoint: String,
) {
    companion object {
        const val CLIENT_VERSION = "1.0.0"
        const val PLATFORM = "android"
        const val MAX_RESPONSE_MESSAGES = 12
        const val MAX_DOCUMENT_BYTES = 163_840
        const val MAX_RESPONSE_UNITS = 1_048_576
        const val MAX_STORED_UNITS = AyumiRules.QUEUE_UNITS * 2
        const val REQUEST_TIMEOUT_MS = 10_000L
        const val FLUSH_DELAY_MS = 5_000L
        const val PERSIST_DELAY_MS = 1_000L
        const val READY_TIMEOUT_MS = 5_000L
        const val DECISION_DEADLINE_MS = 30_000L
        const val RECENT_EVENTS = 20
        private val positions = setOf("center", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right")

        fun make(config: AyumiConfig, environment: AyumiEnvironment): AyumiEngine? {
            val endpoint = AyumiRules.validateEndpoint(config.endpoint)
            if (endpoint == null || !AyumiRules.validClientKey(config.clientKey)) {
                if (config.debug) environment.log("Ayumi: inactive, the endpoint or the client key is invalid")
                return null
            }
            return AyumiEngine(config, environment, endpoint)
        }

        fun parseSession(text: String?): AyumiSession? {
            val map = Json.parse(text, 4096)?.fieldsOrNull ?: return null
            val id = map["id"]?.string?.takeIf { AyumiRules.validClientId(it) } ?: return null
            val last = map["last"]?.number ?: return null
            if (last != Math.rint(last) || last < 0 || last > AyumiRules.MAX_SAFE_INTEGER) return null
            return AyumiSession(id, last.toLong())
        }

        fun parseMessages(body: String?): List<AyumiMessage> {
            val map = Json.parse(body, MAX_RESPONSE_UNITS)?.fieldsOrNull ?: return emptyList()
            val list = (map["messages"] as? Json.Arr)?.items ?: return emptyList()
            return list.take(MAX_RESPONSE_MESSAGES).mapNotNull(::parseMessage)
        }

        fun parseMessage(item: Json): AyumiMessage? {
            val map = item.fieldsOrNull ?: return null
            val campaignId = map["campaignId"]?.string?.takeIf { AyumiRules.validOpaqueId(it) } ?: return null
            val system =
                when (map["system"]) {
                    null, Json.Null -> false
                    Json.Str("pairing"), Json.Str("preview") -> true
                    else -> return null
                }
            val coexistence = map["coexistence"]?.string
            if (coexistence != "exclusive" && coexistence != "parallel") return null
            val trigger = parseTrigger(map["trigger"]) ?: return null
            val token = map["token"]?.string ?: ""
            var variantId: String? = null
            if (!system) {
                if (!AyumiRules.validToken(token)) return null
                variantId =
                    when (val raw = map["variantId"]) {
                        null, Json.Null -> null
                        is Json.Str -> raw.value.takeIf { AyumiRules.validOpaqueId(it) } ?: return null
                        else -> return null
                    }
                if (variantId == null) {
                    return AyumiMessage(
                        campaignId, null, token, coexistence == "exclusive", trigger, null, false, false, null, emptyList(), false,
                    )
                }
            }
            val layout = map["layout"]?.fieldsOrNull ?: return null
            val content = map["content"]?.fieldsOrNull ?: return null
            val position = layout["position"]?.string?.takeIf { it in positions } ?: return null
            val backdrop = (layout["backdrop"] as? Json.Bool)?.value ?: return null
            val dismissOnBackdrop = (layout["dismissOnBackdrop"] as? Json.Bool)?.value ?: return null
            val document = content["document"]?.string ?: return null
            if (document.isEmpty() || document.length > MAX_DOCUMENT_BYTES) return null
            if (document.toByteArray(Charsets.UTF_8).size > MAX_DOCUMENT_BYTES) return null
            val rawLinks = (content["links"] as? Json.Arr)?.items ?: return null
            if (rawLinks.size > 1000) return null
            val links = rawLinks.map { link -> link.string?.takeIf { it.length <= 4096 } ?: return null }
            return AyumiMessage(
                campaignId = campaignId,
                variantId = if (system) null else variantId,
                token = if (system) "" else token,
                exclusive = !system && coexistence == "exclusive",
                trigger = if (system) AyumiTrigger("immediate") else trigger,
                position = position,
                modal = backdrop,
                dismissOnBackdrop = dismissOnBackdrop,
                document = document,
                links = links,
                system = system,
            )
        }

        fun parseTrigger(input: Json?): AyumiTrigger? {
            val map = input?.fieldsOrNull ?: return null
            return when (map["type"]?.string) {
                "immediate" -> AyumiTrigger("immediate")
                "dwell" -> {
                    val seconds = map["seconds"]?.number ?: return null
                    if (seconds != Math.rint(seconds) || seconds < 1 || seconds > 3600) return null
                    AyumiTrigger("dwell", dwellMs = seconds.toLong() * 1000)
                }
                "event" -> {
                    val name = map["name"]?.string?.takeIf { AyumiRules.validateEventName(it) } ?: return null
                    val conditions = AyumiRules.parseConditions(map["conditions"]) ?: return null
                    AyumiTrigger("event", name = name, conditions = conditions)
                }
                else -> null
            }
        }
    }

    var consent = "unset"
        private set
    var visitorId: String? = null
        private set
    var session: AyumiSession? = null
        private set
    val queue = ArrayList<AyumiQueueEntry>()
    private var queueUnits = 0
    var leave: AyumiQueueEntry? = null
        private set
    var isForeground = true
        private set
    var location: AyumiLocation? = null
        private set
    var screenName: String? = null
        private set
    private var locationCounter = 0
    private var generation = 0
    var pending: AyumiDecision? = null
        private set
    private var flight: AyumiFlight? = null
    var state = AyumiTransportState.IDLE
        private set
    var failures = 0
        private set
    private var flushRequested = false
    private var deliveryHeld = false
    private var flushHeld = false
    private var flushTimer: AyumiCancellable? = null
    private var backoffTimer: AyumiCancellable? = null
    private var persistTimer: AyumiCancellable? = null
    var previewCode: String? = null
        private set
    val presented = ArrayList<AyumiPresented>()
    private var device: Json.Obj = Json.Obj(emptyMap())
    var pushToken: String? = null
        private set
    private var pushKnown = false
    var pushHalted = false
        private set
    private var pushAckedVisitor: String? = null
    private var pushFlight: AyumiPushRequest? = null
    private var pushFailures = 0
    private var pushTimer: AyumiCancellable? = null

    val allowed: Boolean get() = consent == "granted" || (consent == "unset" && !config.requireConsent)

    private val now: Long get() = env.now()

    fun debug(message: String) {
        if (config.debug) env.log("Ayumi: $message")
    }

    // Start-up

    fun boot(device: Json.Obj, foreground: Boolean): Boolean {
        if (!env.store.load()) {
            debug("inactive, the storage is not available")
            return false
        }
        this.device = device
        isForeground = foreground
        val stored = env.store.read(AyumiKeys.CONSENT)
        consent = if (stored == "granted" || stored == "denied") stored else "unset"
        if (!allowed) {
            purgePersistedState()
            keepPushRemoval()
            if (!deliveryHeld) pushCheck()
            return true
        }
        loadState()
        leave?.let { previous ->
            leave = null
            env.store.remove(AyumiKeys.LEAVE)
            enqueue(previous)
        }
        if (isForeground && config.autoLifecycle) recordStartingSession("app_foreground", emptyMap())
        if (!deliveryHeld) pushCheck()
        return true
    }

    private fun loadState() {
        val storedVisitor = env.store.read(AyumiKeys.VISITOR)
        if (storedVisitor != null && AyumiRules.validClientId(storedVisitor)) visitorId = storedVisitor else newVisitor()
        session = parseSession(env.store.read(AyumiKeys.SESSION))
        queue.clear()
        queueUnits = 0
        val items = (Json.parse(env.store.read(AyumiKeys.QUEUE), MAX_STORED_UNITS) as? Json.Arr)?.items.orEmpty()
        for (item in items) {
            val entry = AyumiQueueEntry.parse(item) ?: continue
            queue.add(entry)
            queueUnits += entry.units
        }
        enforceBounds()
        leave = AyumiQueueEntry.parse(Json.parse(env.store.read(AyumiKeys.LEAVE), MAX_STORED_UNITS))
    }

    private fun purgePersistedState() {
        for (key in listOf(AyumiKeys.VISITOR, AyumiKeys.SESSION, AyumiKeys.QUEUE, AyumiKeys.LEAVE)) env.store.remove(key)
    }

    // Public commands

    fun record(name: String, properties: Map<String, Json>?) {
        if (!AyumiRules.validateEventName(name)) {
            debug("event dropped: invalid name")
            return
        }
        val valid = properties?.let { AyumiRules.validateProperties(Json.Obj(it)) }
        if (valid == null) {
            debug("event dropped: invalid properties")
            return
        }
        if (!allowed) return
        val fields = linkedMapOf<String, Json>("name" to Json.Str(name))
        if (valid.isNotEmpty()) fields["properties"] = Json.Obj(valid)
        recordStartingSession("custom", fields)
        val current = location ?: return
        current.recent.add(AyumiRecent(name, valid))
        if (current.recent.size > RECENT_EVENTS) current.recent.removeAt(0)
        if (isForeground) fireEventTriggers(current, name, valid)
    }

    fun setUser(userId: String, proof: String?, profile: Map<String, Json>?) {
        val id = AyumiRules.validateUserId(userId)
        if (id == null) {
            debug("user dropped: invalid user id")
            return
        }
        if (proof != null && !AyumiRules.validProof(proof)) {
            debug("user dropped: invalid proof")
            return
        }
        val validProfile = profile?.let { AyumiRules.validateProfile(Json.Obj(it)) }
        if (validProfile == null) {
            debug("user dropped: invalid profile")
            return
        }
        if (!allowed) return
        val fields = linkedMapOf<String, Json>("userId" to Json.Str(id))
        if (proof != null) fields["proof"] = Json.Str(proof)
        if (validProfile.isNotEmpty()) fields["profile"] = Json.Obj(validProfile)
        recordStartingSession("user_link", fields)
    }

    fun setProfile(profile: Map<String, Json>?) {
        val valid = profile?.let { AyumiRules.validateProfile(Json.Obj(it)) }
        if (valid.isNullOrEmpty()) {
            debug("profile dropped: invalid or empty")
            return
        }
        if (!allowed) return
        recordStartingSession("profile_set", linkedMapOf("profile" to Json.Obj(valid)))
    }

    fun screen(name: String) {
        if (name == screenName) return
        screenName = name
        if (!allowed) return
        val now = this.now
        val timedOut = AyumiRules.startsSession(session?.last, now, "screen_view")
        endLocation(now, emitLeave = true, closeReason = "navigation")
        if (timedOut) beginSession(now)
        startLocation(name, now)
    }

    fun reset() {
        generation += 1
        removeAllMessages()
        clearPending()
        if (!allowed) return
        val now = this.now
        endLocation(now, emitLeave = true, closeReason = null)
        clearLeave()
        newVisitor()
        session = null
        env.store.remove(AyumiKeys.SESSION)
        screenName?.let { startLocation(it, now) }
        debug("reset")
    }

    fun optOut() {
        consent = "denied"
        env.store.write(AyumiKeys.CONSENT, "denied")
        generation += 1
        removeAllMessages()
        clearPending()
        location = null
        for (timer in listOf(flushTimer, persistTimer, backoffTimer)) timer?.cancel()
        flushTimer = null
        persistTimer = null
        backoffTimer = null
        if (state == AyumiTransportState.BACKOFF) state = AyumiTransportState.IDLE
        failures = 0
        flushRequested = false
        flushHeld = false
        queue.clear()
        queueUnits = 0
        session = null
        visitorId = null
        leave = null
        previewCode = null
        purgePersistedState()
        pushTimer?.cancel()
        pushTimer = null
        pushFailures = 0
        keepPushRemoval()
        pushCheck()
        debug("opted out")
    }

    fun optIn() {
        val wasAllowed = allowed
        consent = "granted"
        env.store.write(AyumiKeys.CONSENT, "granted")
        if (wasAllowed) return
        loadState()
        screenName?.let { startLocation(it, now) }
        debug("opted in")
    }

    fun flush() = requestFlush()

    fun preview(on: Boolean) {
        if (on) {
            if (previewCode != null) return
            if (!allowed) env.log("Ayumi: preview mode needs consent; no request is made")
            previewCode = AyumiRules.previewCode(env.random)
        } else {
            if (previewCode == null) return
            previewCode = null
        }
        refreshLocation()
    }

    // Lifecycle (SPEC §14.4)

    fun background() {
        if (!isForeground) return
        isForeground = false
        if (!allowed) return
        val now = this.now
        val current = session
        if (config.autoLifecycle && current != null) append("app_background", emptyMap(), now, sessionId = current.id)
        location?.let { here ->
            here.pause(now)
            cancelDwellTimers(here)
            val entry = leaveEntry(here, now)
            leave = entry
            env.store.write(AyumiKeys.LEAVE, entry.stored)
        }
        persistQueueNow()
        requestFlush()
    }

    fun foreground() {
        if (isForeground) return
        isForeground = true
        if (!allowed) return
        val now = this.now
        val timedOut = AyumiRules.startsSession(session?.last, now, "app_foreground")
        if (!timedOut) {
            clearLeave()
            if (config.autoLifecycle) append("app_foreground", emptyMap(), now)
            val here = location
            if (here != null) {
                here.resume(now)
                if (here.decisionWanted) makePending(here)
                evaluateArmed(here, arrival = false)
            } else {
                screenName?.let { startLocation(it, now) }
            }
            persistQueueNow()
            return
        }
        val current = location
        val previous = leave
        if (previous != null) {
            leave = null
            env.store.remove(AyumiKeys.LEAVE)
            enqueue(previous)
        } else if (current != null) {
            appendLeave(current, now)
        }
        if (current != null) {
            closeMessages(current, "navigation")
            disarm(current)
            clearPending(current)
            location = null
        }
        beginSession(now)
        if (config.autoLifecycle) append("app_foreground", emptyMap(), now)
        screenName?.let { startLocation(it, now) }
        persistQueueNow()
    }

    // Sessions and locations (SPEC §4.6)

    private fun recordStartingSession(type: String, fields: Map<String, Json>) {
        val now = this.now
        if (AyumiRules.startsSession(session?.last, now, type)) {
            val current = location
            if (current != null && session != null) {
                endLocation(now, emitLeave = true, closeReason = "navigation")
                beginSession(now)
                startLocation(current.name, now)
            } else {
                beginSession(now)
            }
        }
        append(type, fields, now)
    }

    private fun beginSession(now: Long) {
        session = AyumiSession(AyumiRules.uuid(env.random), now)
        append("session_start", emptyMap(), now)
        writeSession()
    }

    private fun writeSession() {
        val current = session ?: return
        if (!allowed) return
        val text = Json.obj("id" to Json.Str(current.id), "last" to Json.Num(current.last.toDouble())).encoded()
        env.store.write(AyumiKeys.SESSION, text)
    }

    private fun startLocation(name: String, now: Long) {
        if (AyumiRules.startsSession(session?.last, now, "screen_view")) beginSession(now)
        val currentSession = session ?: return
        val currentVisitor = visitorId ?: return
        locationCounter += 1
        val started = AyumiLocation(locationCounter, name, AyumiRules.uuid(env.random), currentSession.id, currentVisitor)
        location = started
        append("screen_view", linkedMapOf("screen" to Json.obj("name" to Json.Str(name))), now)
        if (isForeground) {
            started.resume(now)
            makePending(started)
        } else {
            started.decisionWanted = true
        }
    }

    private fun endLocation(now: Long, emitLeave: Boolean, closeReason: String?) {
        val current = location ?: return
        if (leave?.id == current.leaveId) clearLeave()
        if (emitLeave) appendLeave(current, now)
        if (closeReason != null) closeMessages(current, closeReason) else removeAllMessages()
        disarm(current)
        clearPending(current)
        location = null
    }

    private fun appendLeave(current: AyumiLocation, now: Long) {
        append(
            "screen_leave",
            linkedMapOf(
                "screen" to Json.obj("name" to Json.Str(current.name)),
                "dwellMs" to Json.Num(current.dwell(now).toDouble()),
            ),
            now,
            sessionId = current.sessionId,
            visitorId = current.visitorId,
            id = current.leaveId,
        )
    }

    private fun refreshLocation() {
        removeAllMessages()
        val current = location ?: return
        disarm(current)
        clearPending(current)
        locationCounter += 1
        current.seq = locationCounter
        current.gate = AyumiGate()
        if (isForeground) makePending(current) else current.decisionWanted = true
    }

    private fun leaveEntry(current: AyumiLocation, now: Long): AyumiQueueEntry {
        val event =
            linkedMapOf(
                "id" to Json.Str(current.leaveId),
                "timestamp" to Json.Str(AyumiRules.formatTimestamp(now)),
                "sessionId" to Json.Str(current.sessionId),
                "type" to Json.Str("screen_leave"),
                "screen" to Json.obj("name" to Json.Str(current.name)),
                "dwellMs" to Json.Num(current.dwell(now).toDouble()),
            )
        return AyumiQueueEntry(current.visitorId, now, event)
    }

    private fun clearLeave() {
        if (leave == null) return
        leave = null
        env.store.remove(AyumiKeys.LEAVE)
    }

    private fun newVisitor() {
        val id = AyumiRules.uuid(env.random)
        visitorId = id
        env.store.write(AyumiKeys.VISITOR, id)
    }

    // Queue (CL-07)

    private fun append(
        type: String,
        fields: Map<String, Json>,
        now: Long,
        sessionId: String? = null,
        visitorId: String? = null,
        id: String? = null,
    ) {
        val sid = sessionId ?: session?.id ?: return
        val vid = visitorId ?: this.visitorId ?: return
        val event = LinkedHashMap<String, Json>()
        event["id"] = Json.Str(id ?: AyumiRules.uuid(env.random))
        event["timestamp"] = Json.Str(AyumiRules.formatTimestamp(now))
        event["sessionId"] = Json.Str(sid)
        event["type"] = Json.Str(type)
        event.putAll(fields)
        session?.last = now
        enqueue(AyumiQueueEntry(vid, now, event))
    }

    private fun enqueue(entry: AyumiQueueEntry) {
        queue.add(entry)
        queueUnits += entry.units
        enforceBounds()
        debug("queued ${entry.type}")
        schedulePersist()
        if (AyumiRules.isProtectedEvent(entry.type) || queue.size >= AyumiRules.BATCH_EVENTS) {
            requestFlush()
        } else if (flushTimer == null) {
            flushTimer = env.schedule(FLUSH_DELAY_MS) {
                flushTimer = null
                requestFlush()
            }
        }
    }

    private fun enforceBounds() {
        while (queue.isNotEmpty() && (queue.size > AyumiRules.QUEUE_EVENTS || queueUnits + queue.size + 1 > AyumiRules.QUEUE_UNITS)) {
            evictOne()
        }
    }

    private fun evictOne() {
        val index = AyumiRules.overflowIndex(queue.map { it.type })
        queueUnits -= queue.removeAt(index).units
    }

    private fun removeIds(ids: Set<String>) {
        val iterator = queue.iterator()
        while (iterator.hasNext()) {
            val entry = iterator.next()
            if (entry.id in ids) {
                queueUnits -= entry.units
                iterator.remove()
            }
        }
        schedulePersist()
    }

    private fun schedulePersist() {
        if (persistTimer != null) return
        persistTimer = env.schedule(PERSIST_DELAY_MS) {
            persistTimer = null
            persistQueueNow()
        }
    }

    private fun persistQueueNow() {
        persistTimer?.cancel()
        persistTimer = null
        if (!allowed) return
        writeSession()
        writeQueue()
    }

    private fun serializedQueue(): String = queue.joinToString(",", "[", "]") { it.stored }

    private fun writeQueue() {
        if (env.store.write(AyumiKeys.QUEUE, serializedQueue())) return
        val newest = queue.lastOrNull() ?: return
        evictOne()
        if (env.store.write(AyumiKeys.QUEUE, serializedQueue())) return
        val index = queue.indexOfLast { it.id == newest.id }
        if (index >= 0) queueUnits -= queue.removeAt(index).units
        debug("event dropped: the queue could not be stored")
    }

    // Delivery (SPEC §14.2)

    fun holdDelivery() {
        deliveryHeld = true
    }

    fun releaseDelivery() {
        deliveryHeld = false
        pushCheck()
        if (!flushHeld) return
        flushHeld = false
        requestFlush()
    }

    private fun requestFlush() {
        if (!allowed) return
        if (deliveryHeld) {
            flushHeld = true
            return
        }
        when (state) {
            AyumiTransportState.IDLE -> send()
            AyumiTransportState.SENDING -> flushRequested = true
            AyumiTransportState.BACKOFF -> Unit
        }
    }

    private fun send() {
        if (state != AyumiTransportState.IDLE || !allowed) return
        val now = this.now
        val batch = AyumiRules.buildBatch(queue.map { AyumiBatchItem(it.visitorId, it.createdAtMs, it.bytes) }, now)
        if (batch.expired.isNotEmpty()) {
            for (index in batch.expired.asReversed()) queueUnits -= queue.removeAt(index).units
            schedulePersist()
        }
        val decision = pending
        if (queue.isEmpty() && decision == null) return
        val events = queue.take(batch.take)
        val batchVisitor = events.firstOrNull()?.visitorId ?: visitorId ?: return
        val here = location
        val currentSession = session
        var decide = false
        if (decision != null && here != null && here.seq == decision.locationSeq && currentSession != null) {
            decide = events.isEmpty() || (batch.take == queue.size && batchVisitor == visitorId)
        }
        if (events.isEmpty() && !decide) return
        val envelope = LinkedHashMap<String, Json>()
        envelope["clientKey"] = Json.Str(config.clientKey)
        envelope["visitorId"] = Json.Str(batchVisitor)
        envelope["platform"] = Json.Str(PLATFORM)
        envelope["clientVersion"] = Json.Str(CLIENT_VERSION)
        envelope["clientTime"] = Json.Str(AyumiRules.formatTimestamp(now))
        if (device.fields.isNotEmpty()) envelope["device"] = device
        envelope["events"] = Json.Arr(events.map { Json.Obj(it.event) })
        if (decide && here != null && currentSession != null) {
            envelope["sessionId"] = Json.Str(currentSession.id)
            envelope["location"] = Json.obj("kind" to Json.Str("screen"), "screen" to Json.obj("name" to Json.Str(here.name)))
            previewCode?.let { envelope["previewCode"] = Json.Str(it) }
        }
        val path = if (decide) "/v1/decide" else "/v1/events"
        val current = AyumiFlight(events.map { it.id }.toSet(), if (decide) decision else null, generation, batchVisitor)
        flight = current
        state = AyumiTransportState.SENDING
        debug("request $path with ${events.size} event(s)")
        val execute = env.execute
        current.request = env.transport.post(endpoint + path, Json.Obj(envelope).encoded()) { response ->
            execute { onResponse(current, response) }
        }
        current.timeout = env.schedule(REQUEST_TIMEOUT_MS) {
            if (flight === current) {
                current.request?.cancel()
                onResponse(current, null)
            }
        }
    }

    private fun onResponse(answered: AyumiFlight, response: AyumiResponse?) {
        if (answered !== flight) return
        flight = null
        answered.timeout?.cancel()
        state = AyumiTransportState.IDLE
        val outcome = response?.let { AyumiRules.classifyStatus(it.status) } ?: "retry"
        debug("response ${response?.status?.toString() ?: "network error"} ($outcome)")
        if (outcome == "retry") {
            failures += 1
            val delay = AyumiRules.backoffDelayMs(failures, response?.retryAfter, AyumiRules.unitInterval(env.random))
            if (!allowed) return
            state = AyumiTransportState.BACKOFF
            backoffTimer = env.schedule(delay) {
                backoffTimer = null
                state = AyumiTransportState.IDLE
                send()
            }
            return
        }
        removeIds(answered.ids)
        failures = 0
        if (outcome == "remove" && answered.ids.isNotEmpty()) pushAckedVisitor = answered.visitorId
        val decision = answered.decision
        if (decision != null && decision === pending) {
            clearPending()
            val here = location
            if (outcome == "remove" && answered.generation == generation && here != null && here.seq == decision.locationSeq) {
                applyDecision(here, response?.body)
            }
        }
        if (flushRequested || queue.size >= AyumiRules.BATCH_EVENTS || pending != null) {
            flushRequested = false
            send()
        }
        pushCheck()
    }

    // Push registration (SPEC §14.4, CL-17)

    fun setPushToken(token: String?) {
        if (token != null && !AyumiRules.pushTokenValid(token)) {
            debug("push token ignored: invalid")
            return
        }
        pushToken = token
        pushKnown = true
        pushCheck()
    }

    fun pushOpened(token: String) {
        if (!allowed) return
        recordStartingSession("push_open", mapOf("token" to Json.Str(token)))
    }

    private fun whole(value: Double?): Long? =
        value?.takeIf { it == Math.rint(it) && it >= 0 && it <= AyumiRules.MAX_SAFE_INTEGER }?.toLong()

    fun storedPush(): AyumiPushRecord? {
        val map = Json.parse(env.store.read(AyumiKeys.PUSH), 4096)?.fieldsOrNull ?: return null
        val digest = map["d"]?.string?.takeIf { it.length == 16 } ?: return null
        val visitor = map["v"]?.string?.takeIf { AyumiRules.validClientId(it) } ?: return null
        val at = whole(map["t"]?.number) ?: return null
        return AyumiPushRecord(digest, visitor, at)
    }

    private fun pendingRemoval(): String? {
        val text = env.store.read(AyumiKeys.PUSH_REMOVAL) ?: return null
        val map = Json.parse(text, 4096)?.fieldsOrNull
        val visitor = map?.get("v")?.string?.takeIf { AyumiRules.validClientId(it) }
        val at = whole(map?.get("t")?.number)
        if (visitor == null || at == null) {
            env.store.remove(AyumiKeys.PUSH_REMOVAL)
            return null
        }
        if (now - at > AyumiRules.WEEK_MS) {
            env.store.remove(AyumiKeys.PUSH_REMOVAL)
            debug("push removal dropped after 7 days")
            return null
        }
        return visitor
    }

    private fun writePushRemoval(visitor: String) {
        val text = Json.obj("v" to Json.Str(visitor), "p" to Json.Str(PLATFORM), "t" to Json.Num(now.toDouble())).encoded()
        env.store.write(AyumiKeys.PUSH_REMOVAL, text)
    }

    private fun keepPushRemoval() {
        storedPush()?.let { writePushRemoval(it.visitorId) }
        env.store.remove(AyumiKeys.PUSH)
    }

    private fun pushCheck() {
        if (pushFlight != null || pushTimer != null) return
        val removal = pendingRemoval()
        if (removal != null) {
            sendPush(AyumiPushRequest(removal, null, null, pendingRemoval = true))
            return
        }
        val visitor = visitorId
        if (!allowed || !pushKnown || pushHalted || state != AyumiTransportState.IDLE || flight != null) return
        if (visitor == null || pushAckedVisitor != visitor) return
        val stored = storedPush()
        val token = pushToken
        val digest = token?.let { AyumiRules.pushTokenDigest(it) }
        when (AyumiRules.pushRefreshDue(stored, digest, visitor, now)) {
            "register" -> if (token != null) sendPush(AyumiPushRequest(visitor, token, digest, pendingRemoval = false))
            "remove" -> if (stored != null) sendPush(AyumiPushRequest(stored.visitorId, null, null, pendingRemoval = false))
        }
    }

    private fun sendPush(current: AyumiPushRequest) {
        val body =
            Json.obj(
                "clientKey" to Json.Str(config.clientKey),
                "visitorId" to Json.Str(current.visitorId),
                "platform" to Json.Str(PLATFORM),
                "token" to (current.token?.let { Json.Str(it) } ?: Json.Null),
            ).encoded()
        pushFlight = current
        debug(if (current.token == null) "push removal request" else "push registration request")
        val execute = env.execute
        current.request = env.transport.post("$endpoint/v1/push/devices", body) { response ->
            execute { onPushResponse(current, response) }
        }
        current.timeout = env.schedule(REQUEST_TIMEOUT_MS) {
            if (pushFlight === current) {
                current.request?.cancel()
                onPushResponse(current, null)
            }
        }
    }

    private fun onPushResponse(answered: AyumiPushRequest, response: AyumiResponse?) {
        if (answered !== pushFlight) return
        pushFlight = null
        answered.timeout?.cancel()
        val outcome = response?.let { AyumiRules.classifyStatus(it.status) } ?: "retry"
        debug("push response ${response?.status?.toString() ?: "network error"} ($outcome)")
        if (outcome == "retry") {
            pushFailures += 1
            val delay = AyumiRules.backoffDelayMs(pushFailures, response?.retryAfter, AyumiRules.unitInterval(env.random))
            pushTimer = env.schedule(delay) {
                pushTimer = null
                pushCheck()
            }
            return
        }
        pushFailures = 0
        when {
            answered.pendingRemoval -> env.store.remove(AyumiKeys.PUSH_REMOVAL)
            outcome != "remove" -> haltPush(response?.status ?: 0)
            answered.digest == null -> env.store.remove(AyumiKeys.PUSH)
            allowed -> {
                val text =
                    Json.obj(
                        "d" to Json.Str(answered.digest),
                        "v" to Json.Str(answered.visitorId),
                        "t" to Json.Num(now.toDouble()),
                    ).encoded()
                env.store.write(AyumiKeys.PUSH, text)
            }
            else -> writePushRemoval(answered.visitorId)
        }
        pushCheck()
    }

    private fun haltPush(status: Int) {
        pushHalted = true
        when (status) {
            404 -> debug("push is not configured; registration stops for this run")
            409 -> debug("push registration waits for the next start")
            else -> debug("push registration dropped")
        }
    }

    private fun makePending(current: AyumiLocation) {
        clearPending()
        val decision = AyumiDecision(current.seq)
        decision.deadline = env.schedule(DECISION_DEADLINE_MS) {
            if (decision === pending) {
                pending = null
                debug("decision expired without an answer")
            }
        }
        pending = decision
        current.decisionWanted = false
        requestFlush()
    }

    private fun clearPending() {
        pending?.deadline?.cancel()
        pending = null
    }

    private fun clearPending(current: AyumiLocation) {
        if (pending?.locationSeq == current.seq) clearPending()
    }

    // Decisions and triggers (SPEC §9.3)

    private fun applyDecision(current: AyumiLocation, body: String?) {
        val messages = parseMessages(body)
        debug("decision with ${messages.size} message(s)")
        disarm(current)
        current.armed.addAll(messages.map(::AyumiArmed))
        evaluateArmed(current, arrival = true)
    }

    private fun evaluateArmed(current: AyumiLocation, arrival: Boolean) {
        if (!isForeground) return
        val now = this.now
        for (armed in current.armed.toList()) {
            if (location !== current) return
            if (current.armed.none { it === armed }) continue
            val trigger = armed.message.trigger
            when (trigger.type) {
                "immediate" -> fire(current, armed)
                "dwell" -> {
                    val remaining = trigger.dwellMs - current.dwell(now)
                    if (remaining <= 0) {
                        fire(current, armed)
                    } else {
                        armed.dwellTimer?.cancel()
                        armed.dwellTimer = env.schedule(remaining) {
                            armed.dwellTimer = null
                            evaluateArmed(current, arrival = false)
                        }
                    }
                }
                "event" -> {
                    if (arrival) {
                        val matched = current.recent.any { recent ->
                            recent.name == trigger.name && AyumiRules.evaluateConditions(trigger.conditions, recent.properties)
                        }
                        if (matched) fire(current, armed)
                    }
                }
            }
        }
    }

    private fun fireEventTriggers(current: AyumiLocation, name: String, properties: Map<String, Json>) {
        for (armed in current.armed.toList()) {
            if (location !== current) return
            val trigger = armed.message.trigger
            if (trigger.type != "event" || trigger.name != name || current.armed.none { it === armed }) continue
            if (AyumiRules.evaluateConditions(trigger.conditions, properties)) fire(current, armed)
        }
    }

    private fun cancelDwellTimers(current: AyumiLocation) {
        for (armed in current.armed) {
            armed.dwellTimer?.cancel()
            armed.dwellTimer = null
        }
    }

    private fun disarm(current: AyumiLocation) {
        cancelDwellTimers(current)
        current.armed.clear()
    }

    private fun fire(current: AyumiLocation, armed: AyumiArmed) {
        current.armed.removeAll { it === armed }
        armed.dwellTimer?.cancel()
        armed.dwellTimer = null
        val message = armed.message
        val outcome =
            current.gate.fire(message.campaignId, message.variantId, message.exclusive, message.position, message.system, null)
        debug("trigger fired: ${outcome.wire}")
        when (outcome) {
            AyumiGateOutcome.SYSTEM, AyumiGateOutcome.IMPRESSION -> present(current, message)
            AyumiGateOutcome.EXPOSURE -> campaignEvent(current, "campaign_exposure", message, emptyMap())
            AyumiGateOutcome.OCCUPIED ->
                campaignEvent(current, "campaign_exposure", message, mapOf("renderError" to Json.Str("occupied")))
            AyumiGateOutcome.FAILED, AyumiGateOutcome.DISCARD, AyumiGateOutcome.IGNORE -> Unit
        }
    }

    private fun campaignEvent(current: AyumiLocation, type: String, message: AyumiMessage, fields: Map<String, Json>) {
        if (message.system) return
        val event = LinkedHashMap<String, Json>()
        event["token"] = Json.Str(message.token)
        event.putAll(fields)
        append(type, event, now, sessionId = current.sessionId, visitorId = current.visitorId)
    }

    // Presentation (SPEC §8.6)

    private fun present(current: AyumiLocation, message: AyumiMessage) {
        val shown = AyumiPresented(current, message)
        val execute = env.execute
        val callbacks =
            AyumiSurfaceCallbacks(
                bridge = { json -> execute { bridgeMessage(shown, json) } },
                failed = { renderError -> execute { renderFailed(shown, renderError) } },
                backdrop = { execute { backdropTap(shown) } },
                back = { execute { back() } },
            )
        val document = message.document
        val surface = if (document != null) env.surfaces(AyumiSurfaceRequest(document, message.modal, message.dismissOnBackdrop), callbacks) else null
        if (surface == null) {
            shown.closed = true
            if (!message.system) {
                current.gate.close(message.campaignId)
                campaignEvent(current, "campaign_exposure", message, mapOf("renderError" to Json.Str("unsupported")))
            }
            return
        }
        shown.surface = surface
        presented.add(shown)
        shown.readyTimer = env.schedule(READY_TIMEOUT_MS) {
            shown.readyTimer = null
            renderFailed(shown, "timeout")
        }
    }

    fun bridgeMessage(shown: AyumiPresented, json: String) {
        if (shown.closed) return
        when (val parsed = AyumiRules.validateBridgeMessage(json, shown.message.links.size)) {
            null -> debug("bridge message ignored")
            is AyumiBridgeMessage.Ready -> ready(shown, parsed.rect)
            is AyumiBridgeMessage.Click -> click(shown, parsed.label, parsed.link)
            AyumiBridgeMessage.Dismiss -> userClose(shown)
        }
    }

    private fun ready(shown: AyumiPresented, rect: AyumiRect) {
        shown.surface?.show(rect)
        if (shown.ready) return
        shown.ready = true
        shown.readyTimer?.cancel()
        shown.readyTimer = null
        campaignEvent(shown.location, "campaign_impression", shown.message, emptyMap())
    }

    private fun click(shown: AyumiPresented, label: String?, link: Int?) {
        val message = shown.message
        if (message.system || !shown.ready) return
        val fields = LinkedHashMap<String, Json>()
        if (label != null) fields["label"] = Json.Str(label)
        campaignEvent(shown.location, "campaign_click", message, fields)
        if (link == null || link !in message.links.indices) return
        dismantle(shown)
        val target = message.links[link]
        if (!AyumiRules.mayFollowLink(target, config.linkSchemes, config.allowHttpLinks)) {
            debug("link not followed")
            return
        }
        env.openLink(target)
    }

    private fun backdropTap(shown: AyumiPresented) {
        if (shown.closed || !shown.message.modal || !shown.message.dismissOnBackdrop) return
        userClose(shown)
    }

    fun back() {
        val shown = presented.lastOrNull { it.message.modal && it.ready && !it.closed } ?: return
        userClose(shown)
    }

    private fun userClose(shown: AyumiPresented) {
        if (shown.closed) return
        if (shown.message.system) {
            leavePairing()
            return
        }
        if (!shown.ready) return
        dismantle(shown)
        campaignEvent(shown.location, "campaign_dismiss", shown.message, mapOf("reason" to Json.Str("user")))
    }

    fun renderFailed(shown: AyumiPresented, renderError: String) {
        if (shown.closed) return
        val wasReady = shown.ready
        dismantle(shown)
        if (wasReady || shown.message.system) {
            debug("surface removed after a failure")
            return
        }
        campaignEvent(shown.location, "campaign_exposure", shown.message, mapOf("renderError" to Json.Str(renderError)))
    }

    private fun leavePairing() {
        previewCode = null
        refreshLocation()
    }

    private fun dismantle(shown: AyumiPresented) {
        if (shown.closed) return
        shown.closed = true
        shown.readyTimer?.cancel()
        shown.readyTimer = null
        presented.removeAll { it === shown }
        if (!shown.message.system) shown.location.gate.close(shown.message.campaignId)
        shown.surface?.dispose()
    }

    private fun closeMessages(current: AyumiLocation, reason: String) {
        for (shown in presented.toList()) {
            val message = shown.message
            val wasReady = shown.ready
            dismantle(shown)
            if (message.system || shown.location !== current) continue
            if (wasReady) {
                campaignEvent(current, "campaign_dismiss", message, mapOf("reason" to Json.Str(reason)))
            } else {
                campaignEvent(current, "campaign_exposure", message, mapOf("renderError" to Json.Str("timeout")))
            }
        }
    }

    private fun removeAllMessages() {
        for (shown in presented.toList()) dismantle(shown)
        location?.let { disarm(it) }
    }
}

// ---------------------------------------------------------------------------------------------
// Platform: lifecycle, storage, HTTP and the message surface (SPEC §14.4, §14.6, §8.6, §8.7)
// ---------------------------------------------------------------------------------------------

internal class AyumiPlatform(
    private val application: Application,
    private val config: AyumiConfig,
    private val executor: ScheduledThreadPoolExecutor,
) : Application.ActivityLifecycleCallbacks {
    private val main = Handler(Looper.getMainLooper())
    private val network: ExecutorService = Executors.newSingleThreadExecutor(AyumiThreads("ayumi-network"))
    private val random = SecureRandom()
    val surfaces = AyumiSurfaceHost(main)

    // Invariant: `known`, `started` and `startedBeforeInstall` are touched only on the main thread once the callbacks
    // are registered; `isForeground` is written there and read anywhere.
    private val known: MutableSet<Activity> = Collections.newSetFromMap(WeakHashMap())
    private val started: MutableSet<Activity> = Collections.newSetFromMap(WeakHashMap())

    @Volatile
    private var startedBeforeInstall = false

    @Volatile
    var isForeground = false
        private set

    fun install() {
        seed(processVisible())
        application.registerActivityLifecycleCallbacks(this)
        if (startedBeforeInstall && config.debug) {
            Log.i("Ayumi", "Ayumi: started while an activity was visible; call start in Application.onCreate, otherwise that activity is not reported as a screen and messages wait for the next activity")
        }
    }

    fun whenUnlocked(action: () -> Unit) {
        if (isUnlocked()) {
            action()
            return
        }
        val ran = AtomicBoolean(false)
        val receiver =
            object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    if (intent.action != Intent.ACTION_USER_UNLOCKED || !isUnlocked()) return
                    runOnce(this, ran, action)
                }
            }
        val filter = IntentFilter(Intent.ACTION_USER_UNLOCKED)
        if (Build.VERSION.SDK_INT >= 33) {
            application.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            application.registerReceiver(receiver, filter)
        }
        if (isUnlocked()) runOnce(receiver, ran, action)
    }

    private fun runOnce(receiver: BroadcastReceiver, ran: AtomicBoolean, action: () -> Unit) {
        if (!ran.compareAndSet(false, true)) return
        try {
            application.unregisterReceiver(receiver)
        } catch (_: IllegalArgumentException) {
            Unit
        }
        action()
    }

    private fun isUnlocked(): Boolean {
        if (Build.VERSION.SDK_INT < 24) return true
        val manager = application.getSystemService(Context.USER_SERVICE) as? UserManager ?: return true
        return manager.isUserUnlocked
    }

    internal fun seed(visible: Boolean) {
        startedBeforeInstall = visible
        isForeground = visible
    }

    private fun processVisible(): Boolean {
        val state = ActivityManager.RunningAppProcessInfo()
        ActivityManager.getMyMemoryState(state)
        return state.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND ||
            state.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
    }

    // The first callback of an activity not seen before tells whether the activity assumed at install was started then:
    // a resumed, paused or stopped one was, a started one was not.
    private fun meet(activity: Activity) {
        if (known.add(activity)) startedBeforeInstall = false
    }

    private fun updateForeground(activity: Activity) {
        val visible = started.isNotEmpty() || startedBeforeInstall
        if (visible == isForeground) return
        if (!visible && activity.isChangingConfigurations) return
        isForeground = visible
        Ayumi.lifecycle(visible)
    }

    fun environment(): AyumiEnvironment =
        AyumiEnvironment(
            store = AyumiPreferencesStore(application),
            transport = AyumiHttpTransport(network),
            schedule = { delayMs, action ->
                val future = executor.schedule(AyumiSafe(action), maxOf(0L, delayMs), TimeUnit.MILLISECONDS)
                AyumiCancellable { future.cancel(false) }
            },
            now = { System.currentTimeMillis() },
            random = { random.nextLong() },
            surfaces = { request, callbacks -> surfaces.create(request, callbacks) },
            execute = { action -> executor.execute(AyumiSafe(action)) },
            log = { line -> Log.i("Ayumi", line) },
            openLink = { url -> main.post(AyumiSafe { openLink(url) }) },
        )

    fun device(): Json.Obj {
        val configuration = application.resources.configuration
        val tablet = configuration.smallestScreenWidthDp != Configuration.SMALLEST_SCREEN_WIDTH_DP_UNDEFINED &&
            configuration.smallestScreenWidthDp >= 600
        return AyumiRules.device(
            locale = java.util.Locale.getDefault().toLanguageTag(),
            timezone = java.util.TimeZone.getDefault().id,
            appVersion = config.appVersion ?: packageVersion(),
            osVersion = Build.VERSION.RELEASE,
            tablet = tablet,
        )
    }

    private fun packageVersion(): String? =
        try {
            @Suppress("DEPRECATION")
            application.packageManager.getPackageInfo(application.packageName, 0).versionName
        } catch (_: Exception) {
            null
        }

    private fun openLink(url: String) {
        val uri = Uri.parse(url)
        val handler = Ayumi.onLink
        if (handler != null) {
            val handled = try {
                handler(uri)
            } catch (_: Exception) {
                true
            }
            if (handled) return
        }
        val activity = surfaces.currentActivity
        val intent = AyumiLinks.viewIntent(uri, newTask = activity == null)
        try {
            (activity ?: application).startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            if (config.debug) Log.i("Ayumi", "Ayumi: no application can open the link")
        } catch (_: SecurityException) {
            if (config.debug) Log.i("Ayumi", "Ayumi: the link could not be opened")
        }
    }

    override fun onActivityStarted(activity: Activity) {
        meet(activity)
        started.add(activity)
        updateForeground(activity)
    }

    override fun onActivityStopped(activity: Activity) {
        meet(activity)
        started.remove(activity)
        updateForeground(activity)
    }

    override fun onActivityPaused(activity: Activity) {
        meet(activity)
        started.add(activity)
        updateForeground(activity)
    }

    override fun onActivityResumed(activity: Activity) {
        meet(activity)
        started.add(activity)
        updateForeground(activity)
        surfaces.resumed(activity)
        if (!config.autoScreenTracking) return
        val name = AyumiScreens.name(activity) ?: return
        Ayumi.screen(name)
    }

    override fun onActivityDestroyed(activity: Activity) {
        surfaces.destroyed(activity)
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit

    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
}

internal object AyumiScreens {
    fun name(activity: Activity): String? =
        if (activity is AyumiScreenNaming) activity.ayumiScreenName else activity.javaClass.simpleName
}

internal object AyumiLinks {
    fun viewIntent(uri: Uri, newTask: Boolean): Intent {
        val intent = Intent(Intent.ACTION_VIEW, uri)
        intent.addCategory(Intent.CATEGORY_BROWSABLE)
        intent.component = null
        intent.selector = null
        if (newTask) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return intent
    }
}

internal class AyumiPreferencesStore(private val context: Context) : AyumiStore {
    // Invariant: used only on the client's executor.
    private var preferences: android.content.SharedPreferences? = null
    private var queueFile: AtomicFile? = null

    override fun load(): Boolean =
        try {
            val directory = File(context.noBackupFilesDir, "ayumi")
            if (!directory.isDirectory && !directory.mkdirs()) {
                false
            } else {
                preferences = context.getSharedPreferences("ayumi", Context.MODE_PRIVATE)
                val file = AtomicFile(File(directory, "queue.json"))
                takeOverBackedUpQueue(file)
                queueFile = file
                true
            }
        } catch (_: Exception) {
            false
        }

    private fun takeOverBackedUpQueue(target: AtomicFile) {
        val legacyDirectory = File(context.filesDir, "ayumi")
        if (!legacyDirectory.isDirectory) return
        val legacy = AtomicFile(File(legacyDirectory, "queue.json"))
        if (!legacyQueueSettled(legacy, target)) return
        legacy.delete()
        legacyDirectory.delete()
    }

    private fun legacyQueueSettled(legacy: AtomicFile, target: AtomicFile): Boolean =
        try {
            when {
                target.baseFile.exists() || !legacy.baseFile.exists() -> true
                legacy.baseFile.length() > AyumiEngine.MAX_STORED_UNITS * 3L -> true
                else -> writeAtomically(target, legacy.readFully())
            }
        } catch (_: IOException) {
            false
        }

    override fun read(key: String): String? =
        try {
            if (key == AyumiKeys.QUEUE) readQueue() else preferences?.getString(key, null)
        } catch (_: Exception) {
            null
        }

    private fun readQueue(): String? {
        val file = queueFile ?: return null
        if (!file.baseFile.exists() || file.baseFile.length() > AyumiEngine.MAX_STORED_UNITS * 3L) return null
        return String(file.readFully(), Charsets.UTF_8)
    }

    override fun write(key: String, value: String): Boolean =
        try {
            if (key == AyumiKeys.QUEUE) writeQueue(value) else preferences?.edit()?.putString(key, value)?.commit() == true
        } catch (_: Exception) {
            false
        }

    private fun writeQueue(value: String): Boolean {
        val file = queueFile ?: return false
        return writeAtomically(file, value.toByteArray(Charsets.UTF_8))
    }

    private fun writeAtomically(file: AtomicFile, bytes: ByteArray): Boolean {
        val stream = file.startWrite()
        try {
            stream.write(bytes)
            file.finishWrite(stream)
            return true
        } catch (_: IOException) {
            file.failWrite(stream)
            return false
        }
    }

    override fun remove(key: String) {
        try {
            if (key == AyumiKeys.QUEUE) queueFile?.delete() else preferences?.edit()?.remove(key)?.commit()
        } catch (_: Exception) {
            return
        }
    }
}

internal class AyumiHttpTransport(private val network: ExecutorService) : AyumiTransport {
    companion object {
        const val TIMEOUT_MS = 10_000
        const val MAX_RESPONSE_BYTES = 1_048_576
    }

    override fun post(url: String, body: String, completion: (AyumiResponse?) -> Unit): AyumiCancellable {
        val connection = AtomicReference<HttpURLConnection?>()
        val cancelled = AtomicBoolean(false)
        network.execute {
            val response =
                try {
                    exchange(url, body, connection, cancelled)
                } catch (_: Exception) {
                    null
                }
            AyumiSafe { completion(if (cancelled.get()) null else response) }.run()
        }
        return AyumiCancellable {
            cancelled.set(true)
            connection.get()?.disconnect()
        }
    }

    private fun exchange(
        url: String,
        body: String,
        holder: AtomicReference<HttpURLConnection?>,
        cancelled: AtomicBoolean,
    ): AyumiResponse? {
        val connection = URL(url).openConnection() as HttpURLConnection
        holder.set(connection)
        try {
            if (cancelled.get()) return null
            val bytes = body.toByteArray(Charsets.UTF_8)
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.allowUserInteraction = false
            connection.connectTimeout = TIMEOUT_MS
            connection.readTimeout = TIMEOUT_MS
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("Accept-Encoding", "gzip")
            connection.outputStream.use { it.write(bytes) }
            val status = connection.responseCode
            val retryAfter = connection.getHeaderField("Retry-After")
            return AyumiResponse(status, retryAfter, readBody(connection, status))
        } finally {
            connection.disconnect()
        }
    }

    private fun readBody(connection: HttpURLConnection, status: Int): String? {
        val declared = connection.getHeaderField("Content-Length")?.trim()?.toLongOrNull()
        if (declared != null && declared > MAX_RESPONSE_BYTES) return null
        val raw: InputStream =
            try {
                (if (status >= 400) connection.errorStream else connection.inputStream) ?: return null
            } catch (_: IOException) {
                return null
            }
        val gzip = connection.getHeaderField("Content-Encoding")?.trim()?.let(AyumiRules::asciiLower) == "gzip"
        return raw.use { stream ->
            val limited = readLimited(stream, MAX_RESPONSE_BYTES) ?: return null
            val decoded = if (gzip) readLimited(GZIPInputStream(ByteArrayInputStream(limited)), MAX_RESPONSE_BYTES) else limited
            decoded?.let { String(it, Charsets.UTF_8) }
        }
    }

    private fun readLimited(stream: InputStream, limit: Int): ByteArray? {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (true) {
            val count = stream.read(buffer)
            if (count < 0) return out.toByteArray()
            if (out.size() + count > limit) return null
            out.write(buffer, 0, count)
        }
    }
}

internal class AyumiSurfaceHost(private val main: Handler) {
    // Invariant: `live` is touched only on the main thread; `resumedActivity` is written there and read anywhere.
    private val live = ArrayList<AyumiAndroidSurface>()

    @Volatile
    private var resumedActivity: WeakReference<Activity>? = null

    val currentActivity: Activity?
        get() = resumedActivity?.get()?.takeUnless { it.isFinishing }

    fun create(request: AyumiSurfaceRequest, callbacks: AyumiSurfaceCallbacks): AyumiSurface? {
        if (currentActivity == null) return null
        val surface = AyumiAndroidSurface(this, main, request, callbacks)
        main.post(AyumiSafe { open(surface) })
        return surface
    }

    private fun open(surface: AyumiAndroidSurface) {
        if (surface.disposed) return
        val activity = currentActivity
        if (activity == null) {
            surface.fail("unsupported")
            return
        }
        live.add(surface)
        surface.attach(activity)
    }

    fun resumed(activity: Activity) {
        resumedActivity = WeakReference(activity)
        for (surface in live.toList()) {
            if (surface.awaitingHost) surface.attach(activity)
        }
    }

    fun destroyed(activity: Activity) {
        if (resumedActivity?.get() === activity) resumedActivity = null
        for (surface in live.toList()) {
            if (surface.host !== activity) continue
            if (activity.isChangingConfigurations) surface.detachForRecreation() else surface.fail("load_failed")
        }
    }

    fun removed(surface: AyumiAndroidSurface) {
        live.remove(surface)
    }
}

internal class AyumiAndroidSurface(
    private val owner: AyumiSurfaceHost,
    private val main: Handler,
    private val request: AyumiSurfaceRequest,
    private val callbacks: AyumiSurfaceCallbacks,
) : AyumiSurface {
    companion object {
        const val REATTACH_TIMEOUT_MS = 5_000L
    }

    // Invariant: every field except `disposed` is touched only on the main thread.
    @Volatile
    var disposed = false
        private set
    var host: Activity? = null
        private set
    var awaitingHost = false
        private set
    var overlay: AyumiOverlayView? = null
        private set
    var webView: WebView? = null
        private set
    private var frame: Rect? = null
    private var pendingRect: AyumiRect? = null
    private var everShown = false
    private var shownSinceAttach = false
    private var backToken: Any? = null
    private var attachments = 0

    override fun show(rect: AyumiRect) {
        main.post(AyumiSafe { reveal(rect) })
    }

    override fun dispose() {
        disposed = true
        main.post(AyumiSafe { teardown() })
    }

    fun attach(activity: Activity) {
        if (disposed) return
        awaitingHost = false
        val content = activity.findViewById<ViewGroup>(android.R.id.content)
        val created = content?.let { createViews(activity) }
        if (content == null || created == null) {
            fail("unsupported")
            return
        }
        val (view, web) = created
        host = activity
        overlay = view
        webView = web
        frame = null
        shownSinceAttach = false
        attachments += 1
        content.addView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        view.addOnLayoutChangeListener(
            object : View.OnLayoutChangeListener {
                override fun onLayoutChange(v: View, l: Int, t: Int, r: Int, b: Int, ol: Int, ot: Int, or: Int, ob: Int) {
                    if (v.width == 0 || v.height == 0) return
                    v.removeOnLayoutChangeListener(this)
                    if (overlay === view && !disposed) load(view, web)
                }
            },
        )
        if (everShown) {
            val attempt = attachments
            main.postDelayed(AyumiSafe { if (attempt == attachments && !shownSinceAttach) fail("timeout") }, REATTACH_TIMEOUT_MS)
        }
    }

    private fun createViews(activity: Activity): Pair<AyumiOverlayView, WebView>? =
        try {
            val web = WebView(activity)
            AyumiWebViews.configure(
                web,
                AyumiBridge { json -> if (!disposed) callbacks.bridge(json) },
                AyumiWebViewClient { fail("load_failed") },
                AyumiWebChromeClient(),
            )
            web.alpha = 0f
            val view = AyumiOverlayView(activity, request.modal, onBackdrop = callbacks.backdrop, onBack = callbacks.back)
            view.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            view.addView(web, FrameLayout.LayoutParams(0, 0))
            Pair(view, web)
        } catch (_: Exception) {
            null
        }

    private fun load(view: AyumiOverlayView, web: WebView) {
        val safe = AyumiGeometry.safeFrame(view)
        frame = safe
        web.layoutParams =
            FrameLayout.LayoutParams(safe.width(), safe.height()).apply {
                leftMargin = safe.left
                topMargin = safe.top
            }
        web.loadDataWithBaseURL(null, request.document, "text/html", "utf-8", null)
        pendingRect?.let { reveal(it) }
    }

    private fun reveal(rect: AyumiRect) {
        if (disposed) return
        val view = overlay
        val web = webView
        val safe = frame
        if (view == null || web == null || safe == null) {
            pendingRect = rect
            return
        }
        pendingRect = null
        val density = view.resources.displayMetrics.density.toDouble()
        val scaled = AyumiRect(rect.x * density, rect.y * density, rect.width * density, rect.height * density)
        val clamped = AyumiRules.clamp(scaled, safe.width().toDouble(), safe.height().toDouble())
        view.touchRect.set(
            safe.left + clamped.x.toInt(),
            safe.top + clamped.y.toInt(),
            safe.left + Math.ceil(clamped.x + clamped.width).toInt(),
            safe.top + Math.ceil(clamped.y + clamped.height).toInt(),
        )
        if (view.shown) return
        view.shown = true
        everShown = true
        shownSinceAttach = true
        web.alpha = 1f
        view.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        if (!request.modal) return
        view.setBackgroundColor(AyumiOverlayView.DIM_COLOR)
        view.requestFocus()
        registerBack()
        web.performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
        web.sendAccessibilityEvent(AccessibilityEvent.TYPE_VIEW_FOCUSED)
    }

    private fun registerBack() {
        val activity = host ?: return
        if (Build.VERSION.SDK_INT >= 33 && backToken == null) backToken = AyumiBackApi33.register(activity, callbacks.back)
    }

    private fun unregisterBack() {
        val activity = host
        val token = backToken
        backToken = null
        if (activity != null && token != null && Build.VERSION.SDK_INT >= 33) AyumiBackApi33.unregister(activity, token)
    }

    fun detachForRecreation() {
        removeViews()
        awaitingHost = true
    }

    fun fail(renderError: String) {
        if (disposed) return
        disposed = true
        teardown()
        callbacks.failed(renderError)
    }

    private fun teardown() {
        removeViews()
        awaitingHost = false
        owner.removed(this)
    }

    private fun removeViews() {
        unregisterBack()
        val view = overlay
        val web = webView
        overlay = null
        webView = null
        frame = null
        host = null
        (view?.parent as? ViewGroup)?.removeView(view)
        web?.let { AyumiWebViews.destroy(it) }
    }
}

internal object AyumiBackApi33 {
    fun register(activity: Activity, action: () -> Unit): Any {
        val callback = OnBackInvokedCallback { action() }
        activity.onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_OVERLAY, callback)
        return callback
    }

    fun unregister(activity: Activity, token: Any) {
        val callback = token as? OnBackInvokedCallback ?: return
        activity.onBackInvokedDispatcher.unregisterOnBackInvokedCallback(callback)
    }
}

internal object AyumiGeometry {
    fun safeFrame(view: View): Rect {
        val width = view.width
        val height = view.height
        val insets = windowInsets(view)
        val location = IntArray(2)
        view.getLocationInWindow(location)
        val root = view.rootView
        val left = maxOf(0, insets.left - location[0])
        val top = maxOf(0, insets.top - location[1])
        val right = maxOf(0, location[0] + width - (root.width - insets.right))
        val bottom = maxOf(0, location[1] + height - (root.height - insets.bottom))
        val frame = Rect(left, top, width - right, height - bottom)
        return if (frame.width() > 0 && frame.height() > 0) frame else Rect(0, 0, width, height)
    }

    private fun windowInsets(view: View): Rect {
        val insets = view.rootWindowInsets ?: return Rect()
        if (Build.VERSION.SDK_INT >= 30) {
            val types = android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.displayCutout()
            val value = insets.getInsets(types)
            return Rect(value.left, value.top, value.right, value.bottom)
        }
        @Suppress("DEPRECATION")
        val bars = Rect(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
        if (Build.VERSION.SDK_INT >= 28) {
            insets.displayCutout?.let { cutout ->
                bars.left = maxOf(bars.left, cutout.safeInsetLeft)
                bars.top = maxOf(bars.top, cutout.safeInsetTop)
                bars.right = maxOf(bars.right, cutout.safeInsetRight)
                bars.bottom = maxOf(bars.bottom, cutout.safeInsetBottom)
            }
        }
        return bars
    }
}

internal class AyumiOverlayView(
    context: Context,
    private val modal: Boolean,
    private val onBackdrop: () -> Unit,
    private val onBack: () -> Unit,
) : FrameLayout(context) {
    companion object {
        const val DIM_COLOR = 0x66000000
        private const val PASS = 0
        private const val INSIDE = 1
        private const val BACKDROP = 2
    }

    val touchRect = Rect()
    var shown = false
    private var gesture = PASS

    init {
        isFocusable = true
        isFocusableInTouchMode = true
        setBackgroundColor(Color.TRANSPARENT)
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) gesture = classify(event.x, event.y)
        return when (gesture) {
            INSIDE -> super.dispatchTouchEvent(event)
            BACKDROP -> {
                if (event.actionMasked == MotionEvent.ACTION_UP) onBackdrop()
                true
            }
            else -> false
        }
    }

    override fun dispatchHoverEvent(event: MotionEvent): Boolean = dispatchPointer(event) { super.dispatchHoverEvent(it) }

    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
        if (!event.isFromSource(android.view.InputDevice.SOURCE_CLASS_POINTER)) return super.dispatchGenericMotionEvent(event)
        return dispatchPointer(event) { super.dispatchGenericMotionEvent(it) }
    }

    private inline fun dispatchPointer(event: MotionEvent, inside: (MotionEvent) -> Boolean): Boolean =
        when (classify(event.x, event.y)) {
            INSIDE -> inside(event)
            BACKDROP -> true
            else -> false
        }

    private fun classify(x: Float, y: Float): Int =
        when {
            !shown -> PASS
            touchRect.contains(x.toInt(), y.toInt()) -> INSIDE
            modal -> BACKDROP
            else -> PASS
        }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (!shown || !modal || event.keyCode != KeyEvent.KEYCODE_BACK) return super.dispatchKeyEvent(event)
        if (event.action == KeyEvent.ACTION_UP && !event.isCanceled) onBack()
        return true
    }
}

internal class AyumiBridge(private val receive: (String) -> Unit) {
    @JavascriptInterface
    fun postMessage(json: String?) {
        if (json == null || json.length > 4096) return
        try {
            receive(json)
        } catch (_: Exception) {
            return
        }
    }
}

internal object AyumiWebViews {
    const val BRIDGE_NAME = "AyumiBridge"

    @SuppressLint("JavascriptInterface")
    fun configure(web: WebView, bridge: AyumiBridge, client: WebViewClient, chrome: WebChromeClient) {
        configureSettings(web.settings, Build.VERSION.SDK_INT)
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false)
        web.setBackgroundColor(Color.TRANSPARENT)
        web.isLongClickable = false
        web.setOnLongClickListener { true }
        web.isHapticFeedbackEnabled = false
        web.webViewClient = client
        web.webChromeClient = chrome
        web.addJavascriptInterface(bridge, BRIDGE_NAME)
    }

    @SuppressLint("SetJavaScriptEnabled", "NewApi")
    @Suppress("DEPRECATION")
    fun configureSettings(settings: WebSettings, sdkInt: Int) {
        settings.javaScriptEnabled = true
        settings.javaScriptCanOpenWindowsAutomatically = false
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.allowFileAccessFromFileURLs = false
        settings.allowUniversalAccessFromFileURLs = false
        settings.domStorageEnabled = false
        settings.databaseEnabled = false
        settings.setSupportMultipleWindows(false)
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.cacheMode = WebSettings.LOAD_NO_CACHE
        settings.setGeolocationEnabled(false)
        settings.saveFormData = false
        settings.setSupportZoom(false)
        settings.builtInZoomControls = false
        settings.displayZoomControls = false
        settings.mediaPlaybackRequiresUserGesture = true
        if (sdkInt >= 26) settings.safeBrowsingEnabled = false
    }

    fun destroy(web: WebView) {
        web.stopLoading()
        web.removeJavascriptInterface(BRIDGE_NAME)
        web.webChromeClient = null
        web.webViewClient = WebViewClient()
        web.destroy()
    }

    fun allowsRequest(scheme: String?, isMainFrame: Boolean, method: String?): Boolean {
        val lower = scheme?.let(AyumiRules::asciiLower) ?: return false
        if (isMainFrame) return lower == "about" || lower == "data"
        return method == "GET" && (lower == "https" || lower == "data")
    }
}

internal class AyumiWebViewClient(private val onFailure: () -> Unit) : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true

    @Suppress("OVERRIDE_DEPRECATION", "DEPRECATION")
    override fun shouldOverrideUrlLoading(view: WebView, url: String?): Boolean = true

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        if (AyumiWebViews.allowsRequest(request.url?.scheme, request.isForMainFrame, request.method)) return null
        return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) onFailure()
    }

    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
        if (request.isForMainFrame) onFailure()
    }

    override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
        handler.cancel()
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        onFailure()
        return true
    }
}

internal class AyumiWebChromeClient : WebChromeClient() {
    override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message?): Boolean = false

    override fun onJsAlert(view: WebView, url: String?, message: String?, result: JsResult): Boolean {
        result.cancel()
        return true
    }

    override fun onJsConfirm(view: WebView, url: String?, message: String?, result: JsResult): Boolean {
        result.cancel()
        return true
    }

    override fun onJsPrompt(view: WebView, url: String?, message: String?, defaultValue: String?, result: JsPromptResult): Boolean {
        result.cancel()
        return true
    }

    override fun onJsBeforeUnload(view: WebView, url: String?, message: String?, result: JsResult): Boolean {
        result.cancel()
        return true
    }

    override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback) {
        callback.invoke(origin, false, false)
    }

    override fun onPermissionRequest(request: PermissionRequest) {
        request.deny()
    }

    override fun onShowFileChooser(
        webView: WebView,
        filePathCallback: ValueCallback<Array<Uri>>,
        fileChooserParams: FileChooserParams,
    ): Boolean = false

    override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean = true
}
