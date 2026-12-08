package dev.coupleroom.app.webview

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

// Registers the in-app browser with React Native (see MainApplication).
class CoupleWebViewPackage : ReactPackage {
  override fun createViewManagers(
      reactContext: ReactApplicationContext,
  ): List<ViewManager<in Nothing, in Nothing>> = listOf(CoupleWebViewManager())
}
