package ayumi

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Looper
import android.os.SystemClock
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import java.io.File
import java.time.Duration
import java.util.concurrent.ScheduledThreadPoolExecutor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

class TestActivity : Activity() {
    var changing = false

    override fun isChangingConfigurations(): Boolean = changing
}

class CheckoutActivity : Activity(), AyumiScreenNaming {
    override val ayumiScreenName: String? = "Checkout step 1"
}

class HiddenActivity : Activity(), AyumiScreenNaming {
    override val ayumiScreenName: String? = null
}

@RunWith(RobolectricTestRunner::class)
class PlatformTest {
    private fun request(url: String, mainFrame: Boolean = false, method: String = "GET"): WebResourceRequest =
        object : WebResourceRequest {
            override fun getUrl(): Uri = Uri.parse(url)

            override fun isForMainFrame(): Boolean = mainFrame

            override fun isRedirect(): Boolean = false

            override fun hasGesture(): Boolean = false

            override fun getMethod(): String = method

            override fun getRequestHeaders(): Map<String, String> = emptyMap()
        }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private class Calls {
        val bridge = ArrayList<String>()
        val failed = ArrayList<String>()
        var backdrop = 0
        var back = 0
        val callbacks =
            AyumiSurfaceCallbacks(
                bridge = { bridge.add(it) },
                failed = { failed.add(it) },
                backdrop = { backdrop += 1 },
                back = { back += 1 },
            )
    }

    @Test
    fun theWebViewIsLockedDownAsSection87Requires() {
        val activity = Robolectric.buildActivity(TestActivity::class.java).setup().get()
        val web = WebView(activity)
        val received = ArrayList<String>()
        val bridge = AyumiBridge { received.add(it) }
        var failures = 0
        val client = AyumiWebViewClient { failures += 1 }
        val chrome = AyumiWebChromeClient()
        AyumiWebViews.configure(web, bridge, client, chrome)
        val settings = web.settings
        assertTrue(settings.javaScriptEnabled)
        assertFalse(settings.javaScriptCanOpenWindowsAutomatically)
        assertFalse(settings.allowFileAccess)
        assertFalse(settings.allowContentAccess)
        @Suppress("DEPRECATION")
        assertFalse(settings.allowFileAccessFromFileURLs)
        @Suppress("DEPRECATION")
        assertFalse(settings.allowUniversalAccessFromFileURLs)
        assertFalse(settings.domStorageEnabled)
        @Suppress("DEPRECATION")
        assertFalse(settings.databaseEnabled)
        assertFalse(settings.supportMultipleWindows())
        assertEquals(WebSettings.MIXED_CONTENT_NEVER_ALLOW, settings.mixedContentMode)
        assertEquals(WebSettings.LOAD_NO_CACHE, settings.cacheMode)
        assertFalse(CookieManager.getInstance().acceptThirdPartyCookies(web))
        assertSame(bridge, shadowOf(web).getJavascriptInterface("AyumiBridge"))
        assertSame(client, shadowOf(web).webViewClient)
        assertSame(chrome, shadowOf(web).webChromeClient)
        assertEquals(android.graphics.Color.TRANSPARENT, shadowOf(web).backgroundColor)

        bridge.postMessage("{\"type\":\"dismiss\"}")
        bridge.postMessage(null)
        bridge.postMessage("x".repeat(4097))
        assertEquals(listOf("{\"type\":\"dismiss\"}"), received)

        AyumiWebViews.destroy(web)
        assertNull(shadowOf(web).getJavascriptInterface("AyumiBridge"))
        assertTrue(shadowOf(web).wasDestroyCalled())
    }

    @Test
    fun theBridgeExposesExactlyOneMethod() {
        val exposed = AyumiBridge::class.java.methods.filter { it.isAnnotationPresent(JavascriptInterface::class.java) }
        assertEquals(listOf("postMessage"), exposed.map { it.name })
        assertEquals(listOf(String::class.java), exposed.single().parameterTypes.toList())
    }

    @Test
    fun theClientCancelsEveryNavigationAndBlocksForeignRequests() {
        val activity = Robolectric.buildActivity(TestActivity::class.java).setup().get()
        val web = WebView(activity)
        var failures = 0
        val client = AyumiWebViewClient { failures += 1 }
        assertTrue(client.shouldOverrideUrlLoading(web, request("https://shop.example.com/", mainFrame = true)))
        assertTrue(client.shouldOverrideUrlLoading(web, request("about:blank", mainFrame = true)))
        @Suppress("DEPRECATION")
        assertTrue(client.shouldOverrideUrlLoading(web, "https://shop.example.com/"))
        assertNull(client.shouldInterceptRequest(web, request("https://assets.example.com/a.png")))
        assertNull(client.shouldInterceptRequest(web, request("data:image/png;base64,AAAA")))
        assertNull(client.shouldInterceptRequest(web, request("about:blank", mainFrame = true)))
        for (blocked in listOf(
            request("http://assets.example.com/a.png"),
            request("https://assets.example.com/a", method = "POST"),
            request("file:///data/data/app/secret"),
            request("content://app.provider/secret"),
            request("javascript:alert(1)"),
            request("ws://assets.example.com/"),
            request("https://shop.example.com/", mainFrame = true),
            request("blob:https://shop.example.com/1"),
        )) {
            val response = client.shouldInterceptRequest(web, blocked)
            assertNotNull(blocked.url.toString(), response)
            assertEquals(403, response!!.statusCode)
        }
        assertEquals(0, failures)
        @Suppress("DEPRECATION")
        val gone =
            object : RenderProcessGoneDetail() {
                override fun didCrash(): Boolean = true

                override fun rendererPriorityAtExit(): Int = 0
            }
        assertTrue(client.onRenderProcessGone(web, gone))
        assertEquals(1, failures)
    }

    @Test
    fun theChromeClientRefusesWindowsPermissionsAndLocation() {
        val activity = Robolectric.buildActivity(TestActivity::class.java).setup().get()
        val web = WebView(activity)
        val chrome = AyumiWebChromeClient()
        assertFalse(chrome.onCreateWindow(web, isDialog = false, isUserGesture = true, resultMsg = null))
        var denied = false
        chrome.onPermissionRequest(
            object : PermissionRequest() {
                override fun getOrigin(): Uri = Uri.parse("https://shop.example.com")

                override fun getResources(): Array<String> = arrayOf(RESOURCE_VIDEO_CAPTURE)

                override fun grant(resources: Array<out String>?) = throw AssertionError("granted")

                override fun deny() {
                    denied = true
                }
            },
        )
        assertTrue(denied)
        var allowed: Boolean? = null
        chrome.onGeolocationPermissionsShowPrompt("https://shop.example.com", GeolocationPermissions.Callback { _, allow, _ -> allowed = allow })
        assertEquals(false, allowed)
    }

    private fun overlay(modal: Boolean): Triple<AyumiOverlayView, View, IntArray> {
        val context: Context = RuntimeEnvironment.getApplication()
        val counts = IntArray(2)
        val view = AyumiOverlayView(context, modal, onBackdrop = { counts[0] += 1 }, onBack = { counts[1] += 1 })
        val child = View(context).apply { isClickable = true }
        view.addView(child, FrameLayout.LayoutParams(1000, 2000))
        view.measure(View.MeasureSpec.makeMeasureSpec(1000, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(2000, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, 1000, 2000)
        return Triple(view, child, counts)
    }

    private fun touch(view: View, action: Int, x: Float, y: Float): Boolean {
        val now = SystemClock.uptimeMillis()
        val event = MotionEvent.obtain(now, now, action, x, y, 0)
        return view.dispatchTouchEvent(event).also { event.recycle() }
    }

    @Test
    fun touchesOutsideANonModalMessagePassThrough() {
        val (view, _, counts) = overlay(modal = false)
        assertFalse(touch(view, MotionEvent.ACTION_DOWN, 50f, 50f))
        view.shown = true
        view.touchRect.set(100, 100, 400, 400)
        assertTrue(touch(view, MotionEvent.ACTION_DOWN, 150f, 150f))
        assertTrue(touch(view, MotionEvent.ACTION_UP, 150f, 150f))
        assertFalse(touch(view, MotionEvent.ACTION_DOWN, 50f, 50f))
        assertFalse(touch(view, MotionEvent.ACTION_UP, 50f, 50f))
        assertEquals(0, counts[0])
        assertFalse(view.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_BACK)))
        assertEquals(0, counts[1])
    }

    @Test
    fun aModalMessageTakesTheBackdropAndTheBackKey() {
        val (view, _, counts) = overlay(modal = true)
        assertFalse(touch(view, MotionEvent.ACTION_DOWN, 50f, 50f))
        assertFalse(view.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_BACK)))
        view.shown = true
        view.touchRect.set(100, 100, 400, 400)
        assertTrue(touch(view, MotionEvent.ACTION_DOWN, 50f, 50f))
        assertTrue(touch(view, MotionEvent.ACTION_MOVE, 150f, 150f))
        assertEquals(0, counts[0])
        assertTrue(touch(view, MotionEvent.ACTION_UP, 150f, 150f))
        assertEquals(1, counts[0])
        assertTrue(touch(view, MotionEvent.ACTION_DOWN, 150f, 150f))
        assertTrue(touch(view, MotionEvent.ACTION_UP, 150f, 150f))
        assertEquals(1, counts[0])
        assertTrue(view.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_BACK)))
        assertEquals(0, counts[1])
        assertTrue(view.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_BACK)))
        assertEquals(1, counts[1])
        assertTrue(view.isFocusable)
    }

    private fun content(activity: Activity): ViewGroup = activity.findViewById(android.R.id.content)

    private fun field(target: Any, name: String): Any? {
        var type: Class<*>? = target.javaClass
        while (type != null) {
            val found = type.declaredFields.firstOrNull { it.name == name }
            if (found != null) {
                found.isAccessible = true
                return found.get(target)
            }
            type = type.superclass
        }
        return null
    }

    private fun overlayBackCallbacks(activity: Activity): List<android.window.OnBackInvokedCallback> {
        val overlay = android.window.OnBackInvokedDispatcher.PRIORITY_OVERLAY
        val found = ArrayList<android.window.OnBackInvokedCallback>()
        val dispatcher: Any = activity.onBackInvokedDispatcher
        (field(dispatcher, "mCallbacks") as? List<*>)?.forEach { pair ->
            val entry = pair as android.util.Pair<*, *>
            if (entry.second == overlay) found.add(entry.first as android.window.OnBackInvokedCallback)
        }
        val actual = field(dispatcher, "mActualDispatcher") ?: dispatcher
        (field(actual, "mAllCallbacks") as? Map<*, *>)?.forEach { (callback, priority) ->
            if (priority == overlay && callback !in found) found.add(callback as android.window.OnBackInvokedCallback)
        }
        return found
    }

    private fun attached(host: AyumiSurfaceHost, calls: Calls, modal: Boolean): AyumiAndroidSurface {
        val surface = host.create(AyumiSurfaceRequest("<!doctype html><p>hello</p>", modal, false), calls.callbacks) as AyumiAndroidSurface
        idle()
        return surface
    }

    @Test
    fun aSurfaceIsAddedToTheActivityLoadsWithANullBaseUrlAndShowsOnReady() {
        val info = RuntimeEnvironment.getApplication().applicationInfo
        info.javaClass.getMethod("setEnableOnBackInvokedCallback", Boolean::class.javaPrimitiveType).invoke(info, true)
        val activity = Robolectric.buildActivity(TestActivity::class.java).setup().get()
        val host = AyumiSurfaceHost(android.os.Handler(Looper.getMainLooper()))
        assertNull(host.create(AyumiSurfaceRequest("<p>x</p>", false, false), Calls().callbacks))
        host.resumed(activity)
        val calls = Calls()
        val surface = attached(host, calls, modal = true)
        val view = surface.overlay!!
        val web = surface.webView!!
        assertSame(content(activity), view.parent)
        assertSame(view, web.parent)
        val load = shadowOf(web).lastLoadDataWithBaseURL
        assertNotNull(load)
        assertNull(load.baseUrl)
        assertEquals("<!doctype html><p>hello</p>", load.data)
        assertEquals("text/html", load.mimeType)
        assertEquals(0f, web.alpha)
        assertFalse(view.shown)
        assertEquals(view.width, web.layoutParams.width)
        assertEquals(view.height, web.layoutParams.height)

        surface.show(AyumiRect(10.0, 20.0, 300.0, 200.0))
        idle()
        assertTrue(view.shown)
        assertEquals(1f, web.alpha)
        val density = activity.resources.displayMetrics.density
        assertEquals((10 * density).toInt(), view.touchRect.left)
        assertEquals((20 * density).toInt(), view.touchRect.top)
        assertTrue(view.isFocused)
        val overlayCallbacks = overlayBackCallbacks(activity)
        assertEquals("one back callback with PRIORITY_OVERLAY is registered on API 33+", 1, overlayCallbacks.size)
        overlayCallbacks.single().onBackInvoked()
        assertEquals(1, calls.back)

        surface.show(AyumiRect(0.0, 0.0, 100_000.0, 100_000.0))
        idle()
        assertTrue(view.touchRect.right <= view.width && view.touchRect.bottom <= view.height)

        surface.dispose()
        idle()
        assertNull(view.parent)
        assertTrue(shadowOf(web).wasDestroyCalled())
        assertTrue(overlayBackCallbacks(activity).isEmpty())
        assertTrue(calls.failed.isEmpty())
    }

    @Test
    fun aRecreatedActivityGetsTheSameDocumentWithoutNewCallbacks() {
        val first = Robolectric.buildActivity(TestActivity::class.java).setup().get()
        val host = AyumiSurfaceHost(android.os.Handler(Looper.getMainLooper()))
        host.resumed(first)
        val calls = Calls()
        val surface = attached(host, calls, modal = false)
        surface.show(AyumiRect(0.0, 0.0, 100.0, 100.0))
        idle()
        val oldWeb = surface.webView!!
        first.changing = true
        host.destroyed(first)
        assertTrue(surface.awaitingHost)
        assertTrue(shadowOf(oldWeb).wasDestroyCalled())
        assertTrue(content(first).childCount == 0 || content(first).getChildAt(content(first).childCount - 1) !is AyumiOverlayView)

        val second = Robolectric.buildActivity(TestActivity::class.java).setup().get()
        host.resumed(second)
        idle()
        assertSame(content(second), surface.overlay!!.parent)
        assertEquals("<!doctype html><p>hello</p>", shadowOf(surface.webView!!).lastLoadDataWithBaseURL.data)
        assertFalse(surface.overlay!!.shown)
        surface.show(AyumiRect(0.0, 0.0, 100.0, 100.0))
        idle()
        assertTrue(surface.overlay!!.shown)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(6))
        assertTrue(calls.failed.isEmpty())
        assertTrue(calls.bridge.isEmpty())
    }

    @Test
    fun aRecreatedMessageThatNeverBecomesReadyAgainIsRemoved() {
        val first = Robolectric.buildActivity(TestActivity::class.java).setup().get()
        val host = AyumiSurfaceHost(android.os.Handler(Looper.getMainLooper()))
        host.resumed(first)
        val calls = Calls()
        val surface = attached(host, calls, modal = false)
        surface.show(AyumiRect(0.0, 0.0, 100.0, 100.0))
        idle()
        first.changing = true
        host.destroyed(first)
        val second = Robolectric.buildActivity(TestActivity::class.java).setup().get()
        host.resumed(second)
        idle()
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(6))
        assertEquals(listOf("timeout"), calls.failed)
        assertNull(surface.overlay)
    }

    @Test
    fun aHostDestroyedWithoutAConfigurationChangeFailsTheSurface() {
        val activity = Robolectric.buildActivity(TestActivity::class.java).setup().get()
        val host = AyumiSurfaceHost(android.os.Handler(Looper.getMainLooper()))
        host.resumed(activity)
        val calls = Calls()
        val surface = attached(host, calls, modal = false)
        host.destroyed(activity)
        assertEquals(listOf("load_failed"), calls.failed)
        assertTrue(surface.disposed)
        assertNull(host.currentActivity)
    }

    @Test
    fun theStoreUsesPrivatePreferencesAndAFileUnderNoBackupFilesDir() {
        val app: Application = RuntimeEnvironment.getApplication()
        val store = AyumiPreferencesStore(app)
        assertTrue(store.load())
        assertTrue(store.write(AyumiKeys.VISITOR, "0f1e2d3c-4b5a-4968-8776-655443322110"))
        assertEquals("0f1e2d3c-4b5a-4968-8776-655443322110", store.read(AyumiKeys.VISITOR))
        assertEquals("0f1e2d3c-4b5a-4968-8776-655443322110", app.getSharedPreferences("ayumi", Context.MODE_PRIVATE).getString("ayumi.v", null))
        assertTrue(store.write(AyumiKeys.QUEUE, "[\"買\"]"))
        val file = File(File(app.noBackupFilesDir, "ayumi"), "queue.json")
        assertEquals("[\"買\"]", file.readText())
        assertEquals("[\"買\"]", store.read(AyumiKeys.QUEUE))
        assertFalse(File(app.filesDir, "ayumi").exists())
        assertFalse(file.absolutePath.contains(app.getExternalFilesDir(null)?.absolutePath ?: "external-unavailable"))
        store.remove(AyumiKeys.QUEUE)
        assertFalse(file.exists())
        assertNull(store.read(AyumiKeys.QUEUE))
        store.remove(AyumiKeys.VISITOR)
        assertNull(store.read(AyumiKeys.VISITOR))
        file.writeText("x".repeat(AyumiEngine.MAX_STORED_UNITS * 3 + 1))
        assertNull(store.read(AyumiKeys.QUEUE))
    }

    @Test
    fun aQueueLeftUnderFilesDirIsTakenOverOnceAndRemoved() {
        val app: Application = RuntimeEnvironment.getApplication()
        val legacyDirectory = File(app.filesDir, "ayumi")
        assertTrue(legacyDirectory.mkdirs())
        File(legacyDirectory, "queue.json").writeText("[\"old\"]")
        val store = AyumiPreferencesStore(app)
        assertTrue(store.load())
        assertFalse(legacyDirectory.exists())
        assertEquals("[\"old\"]", store.read(AyumiKeys.QUEUE))
        assertEquals("[\"old\"]", File(File(app.noBackupFilesDir, "ayumi"), "queue.json").readText())

        assertTrue(store.write(AyumiKeys.QUEUE, "[\"new\"]"))
        assertTrue(legacyDirectory.mkdirs())
        File(legacyDirectory, "queue.json").writeText("[\"stale\"]")
        val again = AyumiPreferencesStore(app)
        assertTrue(again.load())
        assertFalse(legacyDirectory.exists())
        assertEquals("[\"new\"]", again.read(AyumiKeys.QUEUE))
    }

    @Test
    fun aQueueLeftUnderFilesDirIsKeptWhenItCannotBeCopied() {
        val app: Application = RuntimeEnvironment.getApplication()
        val legacyDirectory = File(app.filesDir, "ayumi")
        assertTrue(legacyDirectory.mkdirs())
        val legacyFile = File(legacyDirectory, "queue.json")
        legacyFile.writeText("[\"old\"]")
        val target = File(app.noBackupFilesDir, "ayumi")
        assertTrue(target.mkdirs())
        assertTrue(target.setWritable(false))
        try {
            val store = AyumiPreferencesStore(app)
            assertTrue(store.load())
            assertNull(store.read(AyumiKeys.QUEUE))
            assertEquals("[\"old\"]", legacyFile.readText())
        } finally {
            target.setWritable(true)
        }
        val again = AyumiPreferencesStore(app)
        assertTrue(again.load())
        assertFalse(legacyDirectory.exists())
        assertEquals("[\"old\"]", again.read(AyumiKeys.QUEUE))
    }

    @Test
    fun aQueueLeftUnderFilesDirOverTheSizeLimitIsDeletedWithoutCopy() {
        val app: Application = RuntimeEnvironment.getApplication()
        val legacyDirectory = File(app.filesDir, "ayumi")
        assertTrue(legacyDirectory.mkdirs())
        File(legacyDirectory, "queue.json").writeText("x".repeat(AyumiEngine.MAX_STORED_UNITS * 3 + 1))
        val store = AyumiPreferencesStore(app)
        assertTrue(store.load())
        assertFalse(legacyDirectory.exists())
        assertNull(store.read(AyumiKeys.QUEUE))
    }

    @Test
    fun aLockedUserDelaysTheStartStepUntilUnlocked() {
        val app: Application = RuntimeEnvironment.getApplication()
        val users = shadowOf(app.getSystemService(Context.USER_SERVICE) as android.os.UserManager)
        users.setUserUnlocked(false)
        val executor = ScheduledThreadPoolExecutor(1)
        val platform = AyumiPlatform(app, AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = "ck", autoScreenTracking = false), executor)
        var runs = 0
        platform.whenUnlocked { runs += 1 }
        idle()
        assertEquals(0, runs)
        app.sendBroadcast(Intent(Intent.ACTION_USER_UNLOCKED))
        idle()
        assertEquals(0, runs)
        users.setUserUnlocked(true)
        app.sendBroadcast(Intent(Intent.ACTION_USER_UNLOCKED))
        idle()
        assertEquals(1, runs)
        app.sendBroadcast(Intent(Intent.ACTION_USER_UNLOCKED))
        idle()
        assertEquals(1, runs)
        assertTrue(shadowOf(app).registeredReceivers.none { it.intentFilter.hasAction(Intent.ACTION_USER_UNLOCKED) })
        executor.shutdownNow()
    }

    @Test
    fun anUnlockedUserRunsTheStartStepAtOnceWithoutAReceiver() {
        val app: Application = RuntimeEnvironment.getApplication()
        val executor = ScheduledThreadPoolExecutor(1)
        val platform = AyumiPlatform(app, AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = "ck", autoScreenTracking = false), executor)
        var runs = 0
        platform.whenUnlocked { runs += 1 }
        assertEquals(1, runs)
        assertTrue(shadowOf(app).registeredReceivers.none { it.intentFilter.hasAction(Intent.ACTION_USER_UNLOCKED) })
        executor.shutdownNow()
    }

    private class RecordingWebSettings : org.robolectric.fakes.RoboWebSettings() {
        val safeBrowsing = ArrayList<Boolean>()

        override fun setSafeBrowsingEnabled(enabled: Boolean) {
            safeBrowsing.add(enabled)
        }
    }

    @Test
    fun safeBrowsingIsTurnedOffFromApi26AndLeftAloneBefore() {
        for (sdk in listOf(26, 35)) {
            val settings = RecordingWebSettings()
            AyumiWebViews.configureSettings(settings, sdk)
            assertEquals(listOf(false), settings.safeBrowsing)
        }
        for (sdk in listOf(23, 25)) {
            val settings = RecordingWebSettings()
            AyumiWebViews.configureSettings(settings, sdk)
            assertEquals(emptyList<Boolean>(), settings.safeBrowsing)
            assertTrue(settings.javaScriptEnabled)
            assertFalse(settings.allowFileAccess)
        }
    }

    @Test
    fun startedActivitiesDecideForegroundAndIgnoreConfigurationChanges() {
        val app: Application = RuntimeEnvironment.getApplication()
        val executor = ScheduledThreadPoolExecutor(1)
        val platform = AyumiPlatform(app, AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = "ck", autoScreenTracking = false), executor)
        val a = Robolectric.buildActivity(TestActivity::class.java).get()
        val b = Robolectric.buildActivity(TestActivity::class.java).get()
        assertFalse(platform.isForeground)
        platform.onActivityStarted(a)
        assertTrue(platform.isForeground)
        platform.onActivityStarted(b)
        platform.onActivityStopped(a)
        assertTrue(platform.isForeground)
        b.changing = true
        platform.onActivityStopped(b)
        assertTrue(platform.isForeground)
        platform.onActivityStarted(a)
        platform.onActivityStopped(a)
        assertFalse(platform.isForeground)
        platform.onActivityStopped(a)
        assertFalse(platform.isForeground)
        platform.onActivityStarted(a)
        assertTrue(platform.isForeground)
        executor.shutdownNow()
    }

    @Test
    fun anActivityStartedBeforeStartCountsAsForegroundUntilItStops() {
        val app: Application = RuntimeEnvironment.getApplication()
        val executor = ScheduledThreadPoolExecutor(1)
        val platform = AyumiPlatform(app, AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = "ck", autoScreenTracking = false), executor)
        val main = Robolectric.buildActivity(TestActivity::class.java).get()
        platform.seed(true)
        assertTrue(platform.isForeground)
        platform.onActivityPaused(main)
        assertTrue(platform.isForeground)
        platform.onActivityStopped(main)
        assertFalse(platform.isForeground)
        platform.onActivityStarted(main)
        assertTrue(platform.isForeground)
        executor.shutdownNow()
    }

    @Test
    fun anActivityStoppingFirstEndsTheAssumedForeground() {
        val app: Application = RuntimeEnvironment.getApplication()
        val executor = ScheduledThreadPoolExecutor(1)
        val platform = AyumiPlatform(app, AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = "ck", autoScreenTracking = false), executor)
        platform.seed(true)
        platform.onActivityStopped(Robolectric.buildActivity(TestActivity::class.java).get())
        assertFalse(platform.isForeground)
        executor.shutdownNow()
    }

    @Test
    fun anAssumedForegroundEndsWhenTheVisibleActivityStartsAfterStart() {
        val app: Application = RuntimeEnvironment.getApplication()
        val executor = ScheduledThreadPoolExecutor(1)
        val platform = AyumiPlatform(app, AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = "ck", autoScreenTracking = false), executor)
        val launching = Robolectric.buildActivity(TestActivity::class.java).get()
        platform.seed(true)
        platform.onActivityStarted(launching)
        platform.onActivityResumed(launching)
        assertTrue(platform.isForeground)
        platform.onActivityPaused(launching)
        platform.onActivityStopped(launching)
        assertFalse(platform.isForeground)
        executor.shutdownNow()
    }

    @Test
    fun aResumedActivityNotSeenStartingIsCountedAsStarted() {
        val app: Application = RuntimeEnvironment.getApplication()
        val executor = ScheduledThreadPoolExecutor(1)
        val platform = AyumiPlatform(app, AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = "ck", autoScreenTracking = false), executor)
        val main = Robolectric.buildActivity(TestActivity::class.java).get()
        platform.onActivityResumed(main)
        assertTrue(platform.isForeground)
        platform.onActivityPaused(main)
        platform.onActivityStopped(main)
        assertFalse(platform.isForeground)
        executor.shutdownNow()
    }

    @Test
    fun installSeedsForegroundFromTheProcessImportance() {
        val app: Application = RuntimeEnvironment.getApplication()
        val manager = app.getSystemService(Context.ACTIVITY_SERVICE) as android.app.ActivityManager
        for ((importance, expected) in listOf(
            android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND to true,
            android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE to true,
            android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND_SERVICE to false,
            android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_CACHED to false,
        )) {
            val info = android.app.ActivityManager.RunningAppProcessInfo(app.packageName, android.os.Process.myPid(), arrayOf(app.packageName))
            info.importance = importance
            org.robolectric.Shadows.shadowOf(manager).setProcesses(listOf(info))
            val executor = ScheduledThreadPoolExecutor(1)
            val platform = AyumiPlatform(app, AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = "ck", autoScreenTracking = false), executor)
            platform.install()
            assertEquals(expected, platform.isForeground)
            app.unregisterActivityLifecycleCallbacks(platform)
            executor.shutdownNow()
        }
    }

    @Test
    fun screenNamesComeFromTheClassOrTheNamingInterface() {
        assertEquals("TestActivity", AyumiScreens.name(Robolectric.buildActivity(TestActivity::class.java).get()))
        assertEquals("Checkout step 1", AyumiScreens.name(Robolectric.buildActivity(CheckoutActivity::class.java).get()))
        assertNull(AyumiScreens.name(Robolectric.buildActivity(HiddenActivity::class.java).get()))
    }

    @Test
    fun linksOpenOnlyBrowsableActivitiesThroughTheSystem() {
        val intent = AyumiLinks.viewIntent(Uri.parse("https://shop.example.com/sale"), newTask = true)
        assertEquals(Intent.ACTION_VIEW, intent.action)
        assertEquals("https://shop.example.com/sale", intent.dataString)
        assertTrue(intent.hasCategory(Intent.CATEGORY_BROWSABLE))
        assertNull(intent.component)
        assertNull(intent.selector)
        assertTrue(intent.flags and Intent.FLAG_ACTIVITY_NEW_TASK != 0)
        assertEquals(0, AyumiLinks.viewIntent(Uri.parse("tel:123"), newTask = false).flags and Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    @Test
    fun theDeviceComesFromThePlatform() {
        val app: Application = RuntimeEnvironment.getApplication()
        val executor = ScheduledThreadPoolExecutor(1)
        val platform = AyumiPlatform(app, AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = "ck", appVersion = "3.1.0"), executor)
        val device = platform.device().fields
        assertEquals(Json.Str("3.1.0"), device["appVersion"])
        assertEquals(Json.Str(java.util.TimeZone.getDefault().id), device["timezone"])
        assertEquals(Json.Str(android.os.Build.VERSION.RELEASE), device["osVersion"])
        assertTrue(device["deviceType"] == Json.Str("mobile") || device["deviceType"] == Json.Str("tablet"))
        executor.shutdownNow()
    }
}
