package expo.modules.arcanetwork

import android.media.AudioDeviceInfo
import org.junit.Assert.assertEquals
import org.junit.Test

class AudioOutputTest {
  @Test
  fun namesTheRouteByItsKind() {
    assertEquals(AudioOutput.Route("bluetooth", "Ray-Ban Meta"), AudioOutput.describe(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, " Ray-Ban Meta "))
    assertEquals(AudioOutput.Route("bluetooth", "Bluetooth"), AudioOutput.describe(AudioDeviceInfo.TYPE_BLE_HEADSET, null))
    assertEquals(AudioOutput.Route("headphones", "Headphones"), AudioOutput.describe(AudioDeviceInfo.TYPE_WIRED_HEADPHONES, ""))
    assertEquals(AudioOutput.Route("headphones", "USB DAC"), AudioOutput.describe(AudioDeviceInfo.TYPE_USB_DEVICE, "USB DAC"))
    assertEquals(AudioOutput.Route("car", "Car"), AudioOutput.describe(AudioDeviceInfo.TYPE_BUS, null))
    assertEquals(AudioOutput.Route("phone", "This phone"), AudioOutput.describe(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, "SM-S921B"))
  }

  @Test
  fun withoutARoutedDeviceAHeadsetWinsOverTheSpeaker() {
    val speaker = AudioDeviceInfo.TYPE_BUILTIN_SPEAKER to "SM-S921B"
    val wired = AudioDeviceInfo.TYPE_WIRED_HEADSET to "Headset"
    val glasses = AudioDeviceInfo.TYPE_BLUETOOTH_A2DP to "Ray-Ban Meta"
    assertEquals("This phone", AudioOutput.pick(listOf(speaker)).name)
    assertEquals("Headset", AudioOutput.pick(listOf(speaker, wired)).name)
    assertEquals("Ray-Ban Meta", AudioOutput.pick(listOf(speaker, wired, glasses)).name)
    assertEquals("This phone", AudioOutput.pick(emptyList()).name)
  }
}
