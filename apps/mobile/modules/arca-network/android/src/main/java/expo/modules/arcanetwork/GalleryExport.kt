package expo.modules.arcanetwork

import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.provider.MediaStore
import java.io.File

private class ExportState {
  @Volatile var cancelled = false
  @Volatile var moves = 0
}
private val running = java.util.concurrent.ConcurrentHashMap<String, ExportState>()
internal fun cancelGalleryExport(destination: String) { running[destination]?.cancelled = true }
internal fun galleryExportMoves(destination: String): Int = running[destination]?.moves ?: 0

internal fun exportGalleryAsset(context: Context, id: String, destination: String): List<Map<String, String>> {
  val state = ExportState()
  running[destination] = state
  try { return exportGalleryAsset(context, id, destination, state) } finally { running.remove(destination, state) }
}

// Read MediaStore only. Output is restricted to Arca's private temporary area.
private fun exportGalleryAsset(context: Context, id: String, destination: String, state: ExportState): List<Map<String, String>> {
  val root = File(java.net.URI(destination)).canonicalFile
  check(root.path.startsWith(context.filesDir.canonicalPath + "/arca/") && root.parentFile?.name == "gallery-stage") { "Invalid gallery staging path" }
  check(id.toLongOrNull() != null) { "Invalid photo identity" }
  check(root.mkdirs() || root.isDirectory) { "Could not create gallery staging area" }
  val resolver = context.contentResolver
  var uri = ContentUris.withAppendedId(MediaStore.Files.getContentUri("external"), id.toLong())
  var modified = 0L
  var expectedSize = 0L
  val projection = arrayOf(MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.Files.FileColumns.MEDIA_TYPE, MediaStore.MediaColumns.DATE_MODIFIED, MediaStore.MediaColumns.SIZE)
  val name = resolver.query(uri, projection, null, null, null)?.use { cursor ->
    check(cursor.moveToFirst()) { "Photo is no longer accessible. Check photo permissions." }
    val type = cursor.getInt(1)
    check(type == MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE || type == MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO) { "Only photos and videos can be uploaded" }
    modified = cursor.getLong(2)
    expectedSize = cursor.getLong(3)
    cursor.getString(0)
  } ?: error("Photo is no longer accessible")
  if (Build.VERSION.SDK_INT >= 29 && context.checkSelfPermission(android.Manifest.permission.ACCESS_MEDIA_LOCATION) == PackageManager.PERMISSION_GRANTED)
    uri = MediaStore.setRequireOriginal(uri)
  val target = File(root, "original")
  try {
    resolver.openInputStream(uri)?.use { input ->
      target.outputStream().use { output ->
        val buffer = ByteArray(1024 * 1024)
        var total = 0L
        while (true) {
          check(!state.cancelled) { "Photo export cancelled" }
          val asked = System.nanoTime()
          val count = input.read(buffer)
          check(System.nanoTime() - asked < 90_000_000_000L) { "Photo export timed out. Keep the app open and retry." }
          if (count < 0) break
          check(root.usableSpace > 256L * 1024 * 1024 + count) { "Not enough storage for temporary photo transfer" }
          total += count
          check(total <= 100L * 1024 * 1024 * 1024) { "Photo or video exceeds 100 GiB" }
          output.write(buffer, 0, count)
          state.moves += 1
        }
        output.fd.sync()
      }
    } ?: error("Original photo is unavailable")
    resolver.query(uri, projection, null, null, null)?.use { cursor ->
      check(cursor.moveToFirst() && cursor.getLong(2) == modified && cursor.getLong(3) == expectedSize) { "Original changed while reading. Retry the photo upload." }
    } ?: error("Photo became unavailable during export")
    // The address the app asked for, not the canonical one: the app hashes natively only what it recognises as its own storage.
    return listOf(mapOf("key" to "original", "name" to name, "uri" to destination.trimEnd('/') + "/original"))
  } catch (error: Throwable) { target.delete(); throw error }
}
