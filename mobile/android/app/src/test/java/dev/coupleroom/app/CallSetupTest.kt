package dev.coupleroom.app

import android.app.Application
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import com.oney.WebRTCModule.WebRTCModuleOptions
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.webrtc.audio.JavaAudioDeviceModule

// A plain Application: MainApplication would load React Native's native code.
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [34])
class CallSetupTest {
  private val context: Context = RuntimeEnvironment.getApplication()
  private val options = WebRTCModuleOptions.getInstance()

  @After
  fun reset() {
    options.audioDeviceModule = null
    options.enableMediaProjectionService = false
  }

  @Test
  fun `your partner's voice plays as media, on the loudspeaker or your headphones`() {
    setUpCalls(context)

    // As a phone call (USAGE_VOICE_COMMUNICATION) Android would pick the earpiece.
    assertEquals(AudioAttributes.USAGE_MEDIA, voiceTrack().audioAttributes.usage)
  }

  @Test
  fun `screen sharing keeps its foreground service`() {
    setUpCalls(context)

    assertTrue(options.enableMediaProjectionService)
  }

  /** The track WebRTC opens for the voice, with the module react-native-webrtc would pick. */
  private fun voiceTrack(): AudioTrack {
    val module = options.audioDeviceModule ?: JavaAudioDeviceModule.builder(context).createAudioDeviceModule()
    val output = JavaAudioDeviceModule::class.java.getDeclaredField("audioOutput").apply { isAccessible = true }.get(module)
    val attributes = output.javaClass.getDeclaredField("audioAttributes").apply { isAccessible = true }.get(output)
    val int = Int::class.javaPrimitiveType
    return output.javaClass
      .getDeclaredMethod("createAudioTrackOnOreoOrHigher", int, int, int, AudioAttributes::class.java)
      .apply { isAccessible = true }
      .invoke(null, 48_000, AudioFormat.CHANNEL_OUT_MONO, 48_000, attributes) as AudioTrack
  }
}
