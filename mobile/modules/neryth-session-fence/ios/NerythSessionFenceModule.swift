import Darwin
import ExpoModulesCore
import Foundation

public final class NerythSessionFenceModule: Module {
  private let lock = NSLock()

  public func definition() -> ModuleDefinition {
    Name("NerythSessionFence")

    AsyncFunction("begin") { () throws -> [String: Any] in
      try self.withLock { try self.beginIntent() }
    }

    AsyncFunction("read") { () throws -> [String: Any]? in
      try self.withLock { try self.readIntent() }
    }

    AsyncFunction("clear") { (nonce: String) throws in
      try self.withLock { try self.clearIntent(expectedNonce: nonce) }
    }
  }

  private func withLock<T>(_ body: () throws -> T) throws -> T {
    lock.lock()
    defer { lock.unlock() }
    return try body()
  }

  private func storageDirectory() throws -> URL {
    guard let applicationSupport = FileManager.default.urls(
      for: .applicationSupportDirectory,
      in: .userDomainMask
    ).first else {
      throw fenceError("SESSION_FENCE_DIRECTORY_UNAVAILABLE")
    }
    let directory = applicationSupport.appendingPathComponent("NerythSessionFence", isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var mutableDirectory = directory
    try mutableDirectory.setResourceValues(values)
    // Commit the new child entry and the no-backup metadata before a marker
    // write can report success.
    try syncDirectory(applicationSupport)
    try syncDirectory(directory)
    return directory
  }

  private func intentURL() throws -> URL {
    try storageDirectory().appendingPathComponent("logout-intent.v1", isDirectory: false)
  }

  private func beginIntent() throws -> [String: Any] {
    if let existing = try readIntent() {
      return existing
    }
    let intent: [String: Any] = [
      "version": 1,
      "nonce": UUID().uuidString.lowercased(),
    ]
    let encoded = try encode(intent)
    try atomicWriteAndSync(encoded, to: intentURL())
    guard NSDictionary(dictionary: try readIntent() ?? [:]).isEqual(to: intent) else {
      throw fenceError("SESSION_FENCE_COMMIT_FAILED")
    }
    return intent
  }

  private func readIntent() throws -> [String: Any]? {
    let url = try intentURL()
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    let encoded = try String(contentsOf: url, encoding: .ascii)
    let fields = encoded.split(separator: ":", omittingEmptySubsequences: false)
    guard fields.count == 2, fields[0] == "1", isCanonicalNonce(String(fields[1])) else {
      throw fenceError("SESSION_FENCE_INVALID")
    }
    return ["version": 1, "nonce": String(fields[1])]
  }

  private func clearIntent(expectedNonce: String) throws {
    guard isCanonicalNonce(expectedNonce) else { throw fenceError("SESSION_FENCE_NONCE_INVALID") }
    guard let existing = try readIntent() else { throw fenceError("SESSION_FENCE_MISSING") }
    guard existing["nonce"] as? String == expectedNonce else {
      throw fenceError("SESSION_FENCE_NONCE_MISMATCH")
    }
    let target = try intentURL()
    guard unlink(target.path) == 0 else { throw posixError("SESSION_FENCE_CLEAR_FAILED") }
    try syncDirectory(target.deletingLastPathComponent())
    if FileManager.default.fileExists(atPath: target.path) {
      throw fenceError("SESSION_FENCE_CLEAR_FAILED")
    }
  }

  private func encode(_ intent: [String: Any]) throws -> Data {
    guard let version = intent["version"] as? Int,
          let nonce = intent["nonce"] as? String,
          let data = "\(version):\(nonce)".data(using: .ascii) else {
      throw fenceError("SESSION_FENCE_INVALID")
    }
    return data
  }

  private func atomicWriteAndSync(_ data: Data, to target: URL) throws {
    let directory = target.deletingLastPathComponent()
    let temporary = directory.appendingPathComponent(".logout-intent.\(UUID().uuidString).tmp")
    let descriptor = open(temporary.path, O_WRONLY | O_CREAT | O_EXCL, S_IRUSR | S_IWUSR)
    guard descriptor >= 0 else { throw posixError("SESSION_FENCE_WRITE_FAILED") }
    var closed = false
    defer {
      if !closed { Darwin.close(descriptor) }
      try? FileManager.default.removeItem(at: temporary)
    }
    try data.withUnsafeBytes { rawBuffer in
      guard var pointer = rawBuffer.baseAddress else { return }
      var remaining = rawBuffer.count
      while remaining > 0 {
        let written = Darwin.write(descriptor, pointer, remaining)
        if written < 0 {
          if errno == EINTR { continue }
          throw posixError("SESSION_FENCE_WRITE_FAILED")
        }
        remaining -= written
        pointer = pointer.advanced(by: written)
      }
    }
    guard fsync(descriptor) == 0 else { throw posixError("SESSION_FENCE_SYNC_FAILED") }
    guard Darwin.close(descriptor) == 0 else { throw posixError("SESSION_FENCE_CLOSE_FAILED") }
    closed = true
    try FileManager.default.setAttributes(
      [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
      ofItemAtPath: temporary.path
    )
    try syncFile(temporary)
    guard rename(temporary.path, target.path) == 0 else { throw posixError("SESSION_FENCE_RENAME_FAILED") }
    try syncDirectory(directory)
  }

  private func syncFile(_ file: URL) throws {
    let descriptor = open(file.path, O_RDONLY)
    guard descriptor >= 0 else { throw posixError("SESSION_FENCE_FILE_OPEN_FAILED") }
    defer { Darwin.close(descriptor) }
    guard fsync(descriptor) == 0 else { throw posixError("SESSION_FENCE_FILE_SYNC_FAILED") }
  }

  private func syncDirectory(_ directory: URL) throws {
    let descriptor = open(directory.path, O_RDONLY)
    guard descriptor >= 0 else { throw posixError("SESSION_FENCE_DIRECTORY_OPEN_FAILED") }
    defer { Darwin.close(descriptor) }
    guard fsync(descriptor) == 0 else { throw posixError("SESSION_FENCE_DIRECTORY_SYNC_FAILED") }
  }

  private func isCanonicalNonce(_ value: String) -> Bool {
    guard let uuid = UUID(uuidString: value) else { return false }
    return uuid.uuidString.lowercased() == value
  }

  private func fenceError(_ code: String) -> NSError {
    NSError(domain: "com.neryth.session-fence", code: 1, userInfo: [NSLocalizedDescriptionKey: code])
  }

  private func posixError(_ code: String) -> NSError {
    NSError(
      domain: "com.neryth.session-fence",
      code: Int(errno),
      userInfo: [NSLocalizedDescriptionKey: code]
    )
  }
}
