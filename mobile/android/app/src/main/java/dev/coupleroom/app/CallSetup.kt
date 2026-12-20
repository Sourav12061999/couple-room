package dev.coupleroom.app

import android.content.Context
import android.media.AudioAttributes
import com.oney.WebRTCModule.WebRTCModuleOptions
import org.webrtc.audio.JavaAudioDeviceModule

/** What react-native-webrtc reads when it starts. Call before React Native loads. */
fun setUpCalls(context: Context) {
  WebRTCModuleOptions.getInstance().apply {
    // Screen sharing on Android 10+ needs a media projection foreground service,
    // which react-native-webrtc starts after the person grants capture.
    enableMediaProjectionService = true

    // WebRTC plays voice as a phone call by default, which Android sends to the
    // earpiece. As media it follows the film: the loudspeaker, or headphones
    // when they're connected, at the same volume.
    audioDeviceModule = JavaAudioDeviceModule.builder(context)
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_MEDIA)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build()
      )
      .setEnableVolumeLogger(false)
      .createAudioDeviceModule()
  }
}
