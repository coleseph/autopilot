// T-911 R1a: the native half of the short-lived user files (docs/design/T-911-R1a.md).
// - share: a content URI from expo-file-system's FileProvider, whose paths the app narrows to
//   cache/transient alone (plugins/with-device-privacy), with a read grant on that one URI.
//   Android cannot tell when the receiver has read it, so the grant stays until revoke, which the
//   sweep calls before it deletes the file; the 15-minute sweep is the real bound (h).
// - revoke: drops the grant for one file. protectUnlessOpen: nothing to do on Android.
// Every URI must sit in cacheDir/transient, or the call is refused.
package com.autopilotjobs.devicekey

import android.content.ClipData
import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

class TransientFileException : CodedException("transient file: refused")

class TransientFileModule : Module() {
  private val context
    get() = appContext.reactContext ?: throw TransientFileException()

  private fun transientFile(uri: String): File {
    val parsed = Uri.parse(uri)
    val path = parsed.path
    if (parsed.scheme != "file" || path == null) throw TransientFileException()
    val dir = File(context.cacheDir, "transient").canonicalFile
    val file = File(path).canonicalFile
    if (file.parentFile != dir) throw TransientFileException()
    return file
  }

  private fun contentUri(file: File): Uri =
    FileProvider.getUriForFile(context, "${context.packageName}.FileSystemFileProvider", file)

  override fun definition() = ModuleDefinition {
    Name("TransientFile")

    AsyncFunction("protectUnlessOpen") { uri: String -> transientFile(uri); Unit }

    AsyncFunction("share") { uri: String, mime: String ->
      val shared = contentUri(transientFile(uri))
      val send = Intent(Intent.ACTION_SEND).apply {
        type = mime
        putExtra(Intent.EXTRA_STREAM, shared)
        clipData = ClipData.newRawUri("", shared)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      val chooser = Intent.createChooser(send, null).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      (appContext.currentActivity ?: context).startActivity(chooser)
      Unit
    }

    AsyncFunction("revoke") { uri: String ->
      context.revokeUriPermission(contentUri(transientFile(uri)), Intent.FLAG_GRANT_READ_URI_PERMISSION)
      Unit
    }
  }
}
