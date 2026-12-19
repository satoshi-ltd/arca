package expo.modules.arcanetwork

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper

// Where media sound goes now, as Now playing names it: a kind for the icon and a name to show.
object AudioOutput {
  data class Route(val kind: String, val name: String)

  private val bluetooth = setOf(
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
    AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
    AudioDeviceInfo.TYPE_BLE_HEADSET,
    AudioDeviceInfo.TYPE_BLE_SPEAKER,
    AudioDeviceInfo.TYPE_BLE_BROADCAST,
    AudioDeviceInfo.TYPE_HEARING_AID,
  )
  private val wired = setOf(
    AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
    AudioDeviceInfo.TYPE_WIRED_HEADSET,
    AudioDeviceInfo.TYPE_USB_HEADSET,
    AudioDeviceInfo.TYPE_USB_DEVICE,
    AudioDeviceInfo.TYPE_USB_ACCESSORY,
  )
  private val phone = setOf(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, AudioDeviceInfo.TYPE_BUILTIN_EARPIECE)

  fun describe(type: Int, product: String?): Route {
    val name = product?.trim().orEmpty()
    return when (type) {
      in bluetooth -> Route("bluetooth", name.ifEmpty { "Bluetooth" })
      in wired -> Route("headphones", name.ifEmpty { "Headphones" })
      AudioDeviceInfo.TYPE_BUS -> Route("car", name.ifEmpty { "Car" })
      in phone -> Route("phone", "This phone")
      else -> Route("speaker", name.ifEmpty { "Speaker" })
    }
  }

  // Before Android 13 the routed device is not reported: a connected headset or Bluetooth device takes the sound, as Android routes it.
  fun pick(outputs: List<Pair<Int, String?>>): Route {
    val chosen = outputs.firstOrNull { it.first in bluetooth }
      ?: outputs.firstOrNull { it.first in wired }
      ?: outputs.firstOrNull { it.first == AudioDeviceInfo.TYPE_BUS }
    return chosen?.let { describe(it.first, it.second) } ?: Route("phone", "This phone")
  }

  fun current(context: Context): Map<String, String> {
    val audio = context.getSystemService(AudioManager::class.java)
    val route = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val media = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build()
      audio.getAudioDevicesForAttributes(media).firstOrNull()?.let { describe(it.type, it.productName?.toString()) }
        ?: pick(audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map { it.type to it.productName?.toString() })
    } else pick(audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map { it.type to it.productName?.toString() })
    return mapOf("kind" to route.kind, "name" to route.name)
  }

  fun watch(context: Context, changed: () -> Unit): () -> Unit {
    val audio = context.getSystemService(AudioManager::class.java)
    val callback = object : AudioDeviceCallback() {
      override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) = changed()
      override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) = changed()
    }
    audio.registerAudioDeviceCallback(callback, Handler(Looper.getMainLooper()))
    return { audio.unregisterAudioDeviceCallback(callback) }
  }
}
