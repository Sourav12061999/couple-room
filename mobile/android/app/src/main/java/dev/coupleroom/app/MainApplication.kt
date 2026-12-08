package dev.coupleroom.app

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.oney.WebRTCModule.WebRTCModuleOptions
import dev.coupleroom.app.webview.CoupleWebViewPackage

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // The in-app browser for streaming services lives in this app.
          add(CoupleWebViewPackage())
        },
    )
  }

  override fun onCreate() {
    super.onCreate()
    // Screen sharing on Android 10+ needs a media projection foreground service,
    // which react-native-webrtc starts after the person grants capture.
    WebRTCModuleOptions.getInstance().enableMediaProjectionService = true
    loadReactNative(this)
  }
}
