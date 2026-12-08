package dev.coupleroom.app.webview

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Message
import android.util.Log
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.ScriptHandler
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.events.Event

// One person's in-app browser on a streaming service. It runs the Couple Room
// player bridge (providers/bridge.js, after its setup script) at document
// start in every frame, forwards the bridge's messages to JavaScript, and
// plays protected (Widevine) video. JavaScript drives it through
// src/core/browser.ts (ProviderBrowser) and src/native/CoupleWebView.tsx.
@SuppressLint("SetJavaScriptEnabled", "ViewConstructor")
class CoupleWebView(private val reactContext: ThemedReactContext) : WebView(reactContext) {
  var initialUrl: String? = null
  var userAgentMode: String = "mobile"
  var bridgeScript: String = ""
  var setupScript: String = ""
  var allowProtectedMedia: Boolean = true

  private val documentStartSupported = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
  private var startedLoading = false
  private var injectedScript: String? = null
  private var injectedSetup: String? = null
  private var scriptHandler: ScriptHandler? = null
  private var appliedUserAgentMode: String? = null
  private var loading = false
  private var lastNavigation: Triple<String, Boolean, Boolean>? = null
  // The page's process ended, or React dropped this view: nothing more to do.
  private var gone = false
  private var destroyed = false

  init {
    setBackgroundColor(Color.rgb(0x12, 0x06, 0x0C))
    settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      mediaPlaybackRequiresUserGesture = false
      useWideViewPort = true
      builtInZoomControls = true
      displayZoomControls = false
      // Links that open a new window load here instead (see onCreateWindow).
      setSupportMultipleWindows(true)
      javaScriptCanOpenWindowsAutomatically = false
    }
    CookieManager.getInstance().setAcceptCookie(true)
    CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
    listenForBridgeMessages()
    webViewClient = PageClient()
    webChromeClient = ChromeClient()
  }

  // After React has set this transaction's props.
  fun applyProps() {
    if (gone) return
    applyUserAgent()
    applyScripts()
    val url = initialUrl
    if (!startedLoading && !url.isNullOrEmpty() && isWebUrl(url)) {
      startedLoading = true
      loadUrl(url)
    }
  }

  fun loadPage(url: String) {
    if (gone || !isWebUrl(url)) return
    startedLoading = true
    loadUrl(url)
  }

  fun evaluate(js: String) {
    if (gone || !startedLoading) return
    evaluateJavascript(js, null)
  }

  fun goBackInHistory() {
    if (!gone && canGoBack()) goBack()
  }

  fun dispose() {
    // Sign-ins are remembered: write the service's cookies out now.
    CookieManager.getInstance().flush()
    if (destroyed) return
    destroyed = true
    if (!gone) {
      scriptHandler?.remove()
      stopLoading()
    }
    scriptHandler = null
    gone = true
    destroy()
  }

  // Prime Video and Crunchyroll serve their full players to desktop browsers.
  // The Chrome version follows this device's WebView.
  private fun applyUserAgent() {
    if (appliedUserAgentMode == userAgentMode) return
    appliedUserAgentMode = userAgentMode
    settings.userAgentString = if (userAgentMode == "desktop") desktopUserAgent() else null
    settings.loadWithOverviewMode = userAgentMode == "desktop"
  }

  private fun desktopUserAgent(): String {
    val default = WebSettings.getDefaultUserAgent(context)
    val chrome = Regex("Chrome/([0-9.]+)").find(default)?.groupValues?.get(1) ?: "131.0.0.0"
    return "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/$chrome Safari/537.36"
  }

  private fun applyScripts() {
    if (bridgeScript.isEmpty()) return
    val script = setupScript + "\n" + bridgeScript
    if (script == injectedScript) return
    val setupChanged = injectedSetup != null && injectedSetup != setupScript
    injectedScript = script
    injectedSetup = setupScript
    scriptHandler?.remove()
    scriptHandler = null
    if (documentStartSupported) {
      scriptHandler = WebViewCompat.addDocumentStartJavaScript(this, script, setOf("*"))
    }
    // The page already open keeps its bridge; it hears the new setup too.
    if (setupChanged && startedLoading) evaluateJavascript(setupScript, null)
  }

  private fun listenForBridgeMessages() {
    if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
      WebViewCompat.addWebMessageListener(this, BRIDGE_OBJECT, setOf("*")) { _, message, sourceOrigin, isMainFrame, _ ->
        if (message.type == WebMessageCompat.TYPE_STRING) message.data?.let { emitBridgeMessage(it, isMainFrame, sourceOrigin.toString()) }
      }
    } else {
      addJavascriptInterface(LegacyBridge(), BRIDGE_OBJECT)
    }
  }

  // Older WebViews: a JavaScript interface, called on a background thread.
  // It can't tell frames apart, so every message counts as the page's own.
  private inner class LegacyBridge {
    @JavascriptInterface
    fun postMessage(data: String?) {
      if (data != null) post { emitBridgeMessage(data) }
    }
  }

  private fun emitBridgeMessage(data: String, mainFrame: Boolean = true, origin: String = "") {
    if (gone) return
    dispatch(BridgeMessageEvent(UIManagerHelper.getSurfaceId(this), id, data, mainFrame, origin))
  }

  private fun emitNavigation() {
    if (gone) return
    val state = Triple(url.orEmpty(), canGoBack(), loading)
    if (state == lastNavigation) return
    lastNavigation = state
    dispatch(NavigationStateEvent(UIManagerHelper.getSurfaceId(this), id, state.first, state.second, state.third))
  }

  private fun dispatch(event: Event<*>) {
    UIManagerHelper.getEventDispatcher(reactContext)?.dispatchEvent(event)
  }

  private fun isWebUrl(url: String): Boolean {
    val scheme = Uri.parse(url).scheme?.lowercase()
    return scheme == "https" || scheme == "http"
  }

  // Other schemes would leave the app (intent://, market://): load the web
  // fallback an intent link offers, if any, and ignore the rest.
  private fun openOutsideWeb(uri: Uri): Boolean {
    val scheme = uri.scheme?.lowercase() ?: return false
    if (scheme == "https" || scheme == "http" || scheme == "about" || scheme == "data" || scheme == "blob" || scheme == "javascript") return false
    if (scheme == "intent") {
      val fallback = try {
        Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME).getStringExtra("browser_fallback_url")
      } catch (error: Exception) {
        null
      }
      if (fallback != null && isWebUrl(fallback)) loadUrl(fallback)
    }
    return true
  }

  private inner class PageClient : WebViewClient() {
    override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
      loading = true
      // Without document-start scripts, the bridge joins the top frame here.
      if (!documentStartSupported) injectedScript?.let { view.evaluateJavascript(it, null) }
      emitNavigation()
    }

    override fun onPageFinished(view: WebView, url: String?) {
      loading = false
      emitNavigation()
    }

    override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
      emitNavigation()
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
        openOutsideWeb(request.url)

    // A crashed or reclaimed page must not take the app down with it. This
    // view is finished: JavaScript mounts a fresh one when it hears about it,
    // and React drops (and destroys) this one.
    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
      Log.w(TAG, "Web content process gone (crashed: ${detail.didCrash()})")
      emitBridgeMessage("""{"t":"crashed"}""")
      gone = true
      visibility = INVISIBLE
      return true
    }
  }

  private inner class ChromeClient : WebChromeClient() {
    // Services play their films with Widevine, which WebView asks about first.
    override fun onPermissionRequest(request: PermissionRequest) {
      val granted = request.resources.filter { it == PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID && allowProtectedMedia }
      if (granted.isEmpty()) request.deny() else request.grant(granted.toTypedArray())
    }

    // target=_blank and window.open load in this view: a throwaway view
    // catches the new window's first address.
    override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
      val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
      val popup = WebView(view.context)
      var adopted = false
      fun adopt(url: String?) {
        if (adopted || url.isNullOrEmpty() || url == "about:blank") return
        adopted = true
        popup.stopLoading()
        popup.post { popup.destroy() }
        if (isWebUrl(url)) loadPage(url)
      }
      popup.webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(popupView: WebView, request: WebResourceRequest): Boolean {
          adopt(request.url.toString())
          return true
        }

        override fun onPageStarted(popupView: WebView, url: String?, favicon: Bitmap?) {
          adopt(url)
        }
      }
      transport.webView = popup
      resultMsg.sendToTarget()
      return true
    }
  }

  companion object {
    private const val TAG = "CoupleWebView"
    private const val BRIDGE_OBJECT = "coupleRoomNative"
  }
}

// Events never coalesce: every bridge message and navigation change counts.

class BridgeMessageEvent(
  surfaceId: Int,
  viewTag: Int,
  private val data: String,
  private val mainFrame: Boolean,
  private val origin: String,
) :
    Event<BridgeMessageEvent>(surfaceId, viewTag) {
  override fun getEventName(): String = EVENT_NAME

  override fun canCoalesce(): Boolean = false

  override fun getEventData(): WritableMap = Arguments.createMap().apply {
    putString("data", data)
    putBoolean("mainFrame", mainFrame)
    putString("origin", origin)
  }

  companion object {
    const val EVENT_NAME = "topBridgeMessage"
  }
}

class NavigationStateEvent(
    surfaceId: Int,
    viewTag: Int,
    private val url: String,
    private val canGoBack: Boolean,
    private val loading: Boolean,
) : Event<NavigationStateEvent>(surfaceId, viewTag) {
  override fun getEventName(): String = EVENT_NAME

  override fun canCoalesce(): Boolean = false

  override fun getEventData(): WritableMap =
      Arguments.createMap().apply {
        putString("url", url)
        putBoolean("canGoBack", canGoBack)
        putBoolean("loading", loading)
      }

  companion object {
    const val EVENT_NAME = "topNavigationState"
  }
}
