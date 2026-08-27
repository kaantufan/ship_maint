package com.neryth.sessionfence

import android.system.Os
import android.system.OsConstants
import android.util.AtomicFile
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.util.UUID

class NerythSessionFenceModule : Module() {
  private val lock = Any()

  override fun definition() = ModuleDefinition {
    Name("NerythSessionFence")

    AsyncFunction("begin") {
      synchronized(lock) { beginIntent() }
    }

    AsyncFunction("read") {
      synchronized(lock) { readIntent() }
    }

    AsyncFunction("clear") { nonce: String ->
      synchronized(lock) { clearIntent(nonce) }
    }
  }

  private fun storageDirectory(): File {
    val context = appContext.reactContext ?: throw IllegalStateException("SESSION_FENCE_CONTEXT_UNAVAILABLE")
    val parent = context.noBackupFilesDir
    if (!parent.isDirectory) throw IllegalStateException("SESSION_FENCE_PARENT_DIRECTORY_INVALID")
    return File(parent, "neryth-session-fence").also { directory ->
      if (!directory.exists() && !directory.mkdirs()) {
        throw IllegalStateException("SESSION_FENCE_DIRECTORY_CREATE_FAILED")
      }
      if (!directory.isDirectory) throw IllegalStateException("SESSION_FENCE_DIRECTORY_INVALID")
      // Persist both the new child entry and its own metadata before any
      // successful begin can be observed by JavaScript.
      syncDirectory(parent)
      syncDirectory(directory)
    }
  }

  private fun atomicFile(): AtomicFile = AtomicFile(File(storageDirectory(), "logout-intent.v1"))

  private fun beginIntent(): Map<String, Any> {
    val file = atomicFile()
    val existing = readIntent(file)
    if (existing != null) return existing
    val intent = mapOf<String, Any>("version" to 1, "nonce" to UUID.randomUUID().toString().lowercase())
    val encoded = encode(intent)
    writeAndSync(file, encoded)
    if (readIntent(file) != intent) throw IllegalStateException("SESSION_FENCE_COMMIT_FAILED")
    return intent
  }

  private fun readIntent(): Map<String, Any>? = readIntent(atomicFile())

  private fun readIntent(file: AtomicFile): Map<String, Any>? {
    if (!file.baseFile.exists()) return null
    val encoded = String(file.readFully(), StandardCharsets.US_ASCII)
    val separator = encoded.indexOf(':')
    if (separator != 1 || encoded.substring(0, separator) != "1") {
      throw IllegalStateException("SESSION_FENCE_INVALID")
    }
    val nonce = encoded.substring(separator + 1)
    if (!isCanonicalNonce(nonce)) throw IllegalStateException("SESSION_FENCE_INVALID")
    return mapOf("version" to 1, "nonce" to nonce)
  }

  private fun clearIntent(expectedNonce: String) {
    if (!isCanonicalNonce(expectedNonce)) throw IllegalArgumentException("SESSION_FENCE_NONCE_INVALID")
    val file = atomicFile()
    val existing = readIntent(file) ?: throw IllegalStateException("SESSION_FENCE_MISSING")
    if (existing["nonce"] != expectedNonce) throw IllegalStateException("SESSION_FENCE_NONCE_MISMATCH")
    val directory = file.baseFile.parentFile ?: throw IllegalStateException("SESSION_FENCE_DIRECTORY_INVALID")
    file.delete()
    syncDirectory(directory)
    if (file.baseFile.exists()) throw IllegalStateException("SESSION_FENCE_CLEAR_FAILED")
  }

  private fun encode(intent: Map<String, Any>): ByteArray =
    "${intent["version"]}:${intent["nonce"]}".toByteArray(StandardCharsets.US_ASCII)

  private fun writeAndSync(file: AtomicFile, bytes: ByteArray) {
    var output: FileOutputStream? = null
    try {
      val stream = file.startWrite()
      output = stream
      stream.write(bytes)
      stream.flush()
      stream.fd.sync()
      file.finishWrite(stream)
      output = null
      syncDirectory(file.baseFile.parentFile ?: throw IllegalStateException("SESSION_FENCE_DIRECTORY_INVALID"))
    } catch (error: Throwable) {
      output?.let(file::failWrite)
      throw error
    }
  }

  private fun syncDirectory(directory: File) {
    val descriptor = Os.open(directory.absolutePath, OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW, 0)
    try {
      if (!OsConstants.S_ISDIR(Os.fstat(descriptor).st_mode)) {
        throw IllegalStateException("SESSION_FENCE_DIRECTORY_INVALID")
      }
      Os.fsync(descriptor)
    } finally {
      Os.close(descriptor)
    }
  }

  private fun isCanonicalNonce(value: String): Boolean = try {
    UUID.fromString(value).toString() == value
  } catch (_: IllegalArgumentException) {
    false
  }
}
