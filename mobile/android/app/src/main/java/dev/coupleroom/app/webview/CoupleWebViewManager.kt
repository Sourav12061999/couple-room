package dev.coupleroom.app.webview

import com.facebook.react.module.annotations.ReactModule
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewManagerDelegate
import com.facebook.react.uimanager.annotations.ReactProp
import com.facebook.react.viewmanagers.CoupleWebViewManagerDelegate
import com.facebook.react.viewmanagers.CoupleWebViewManagerInterface

// Fabric view manager for <CoupleWebView>. Its props, events and commands are
// declared in src/native/specs/CoupleWebViewNativeComponent.ts; codegen
// generates the interface and delegate this implements.
@ReactModule(name = CoupleWebViewManager.NAME)
class CoupleWebViewManager :
    SimpleViewManager<CoupleWebView>(), CoupleWebViewManagerInterface<CoupleWebView> {
  private val delegate: ViewManagerDelegate<CoupleWebView> = CoupleWebViewManagerDelegate(this)

  override fun getDelegate(): ViewManagerDelegate<CoupleWebView> = delegate

  override fun getName(): String = NAME

  override fun createViewInstance(reactContext: ThemedReactContext): CoupleWebView =
      CoupleWebView(reactContext)

  @ReactProp(name = "initialUrl")
  override fun setInitialUrl(view: CoupleWebView, value: String?) {
    view.initialUrl = value
  }

  @ReactProp(name = "userAgentMode")
  override fun setUserAgentMode(view: CoupleWebView, value: String?) {
    view.userAgentMode = value ?: "mobile"
  }

  @ReactProp(name = "bridgeScript")
  override fun setBridgeScript(view: CoupleWebView, value: String?) {
    view.bridgeScript = value.orEmpty()
  }

  @ReactProp(name = "setupScript")
  override fun setSetupScript(view: CoupleWebView, value: String?) {
    view.setupScript = value.orEmpty()
  }

  @ReactProp(name = "allowProtectedMedia", defaultBoolean = true)
  override fun setAllowProtectedMedia(view: CoupleWebView, value: Boolean) {
    view.allowProtectedMedia = value
  }

  override fun onAfterUpdateTransaction(view: CoupleWebView) {
    super.onAfterUpdateTransaction(view)
    view.applyProps()
  }

  override fun loadUrl(view: CoupleWebView, url: String?) {
    if (url != null) view.loadPage(url)
  }

  override fun evaluate(view: CoupleWebView, js: String?) {
    if (js != null) view.evaluate(js)
  }

  override fun goBack(view: CoupleWebView) {
    view.goBackInHistory()
  }

  override fun onDropViewInstance(view: CoupleWebView) {
    super.onDropViewInstance(view)
    view.dispose()
  }

  override fun getExportedCustomDirectEventTypeConstants(): Map<String, Any> =
      (super.getExportedCustomDirectEventTypeConstants() ?: mutableMapOf()).apply {
        put(BridgeMessageEvent.EVENT_NAME, mapOf("registrationName" to "onBridgeMessage"))
        put(NavigationStateEvent.EVENT_NAME, mapOf("registrationName" to "onNavigationState"))
      }

  companion object {
    const val NAME = "CoupleWebView"
  }
}
