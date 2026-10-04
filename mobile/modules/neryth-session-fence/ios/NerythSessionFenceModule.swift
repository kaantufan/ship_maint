import Darwin
import ExpoModulesCore
import Foundation

public final class NerythSessionFenceModule: Module {
  private let lock = NSLock()

  public func definition() -> ModuleDefinition {
    Name("NerythSessionFence")

    AsyncFunction("begin") { (descriptor: [String: Any]?) throws -> [String: Any] in
      try self.withLock { try self.beginIntent(descriptor: descriptor) }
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

  private func beginIntent(descriptor: [String: Any]? = nil) throws -> [String: Any] {
    if let existing = try readIntent() {
      if let descriptor, !descriptorMatches(existing: existing, descriptor: descriptor) {
        throw fenceError("SESSION_FENCE_DESCRIPTOR_MISMATCH")
      }
      return existing
    }
    var intent: [String: Any] = [
      "version": 1,
      "nonce": UUID().uuidString.lowercased(),
    ]
    if let descriptor {
      try validateDescriptor(descriptor)
      intent["purpose"] = "LOGOUT_CLOSURE"
      intent["closureId"] = descriptor["closureId"] as! String
      intent["vaultSlot"] = descriptor["vaultSlot"] as! String
      intent["companyId"] = descriptor["companyId"] as! String
      intent["principalId"] = descriptor["principalId"] as! String
    }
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
    guard (fields.count == 2 || fields.count == 7), fields[0] == "1", isCanonicalNonce(String(fields[1])) else {
      throw fenceError("SESSION_FENCE_INVALID")
    }
    if fields.count == 2 {
      return ["version": 1, "nonce": String(fields[1])]
    }
    guard fields[2] == "LOGOUT_CLOSURE",
          isSafeField(String(fields[3])),
          isSafeField(String(fields[4])),
          isSafeField(String(fields[5])),
          isSafeField(String(fields[6])) else {
      throw fenceError("SESSION_FENCE_INVALID")
    }
    return [
      "version": 1,
      "nonce": String(fields[1]),
      "purpose": String(fields[2]),
      "closureId": String(fields[3]),
      "vaultSlot": String(fields[4]),
      "companyId": String(fields[5]),
      "principalId": String(fields[6]),
    ]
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
          let nonce = intent["nonce"] as? String else {
      throw fenceError("SESSION_FENCE_INVALID")
    }
    var value = "\(version):\(nonce)"
    if let purpose = intent["purpose"] as? String,
       let closureId = intent["closureId"] as? String,
       let vaultSlot = intent["vaultSlot"] as? String,
       let companyId = intent["companyId"] as? String,
       let principalId = intent["principalId"] as? String {
      value = [value, purpose, closureId, vaultSlot, companyId, principalId].joined(separator: ":")
    }
    guard let data = value.data(using: .ascii) else {
      throw fenceError("SESSION_FENCE_INVALID")
    }
    return data
  }

  private func descriptorMatches(existing: [String: Any], descriptor: [String: Any]) -> Bool {
    guard (try? validateDescriptor(descriptor)) != nil else { return false }
    return (existing["purpose"] as? String) == "LOGOUT_CLOSURE"
      && (existing["closureId"] as? String) == (descriptor["closureId"] as? String)
      && (existing["vaultSlot"] as? String) == (descriptor["vaultSlot"] as? String)
      && (existing["companyId"] as? String) == (descriptor["companyId"] as? String)
      && (existing["principalId"] as? String) == (descriptor["principalId"] as? String)
  }

  private func validateDescriptor(_ descriptor: [String: Any]) throws {
    guard Set(descriptor.keys) == Set(["purpose", "closureId", "vaultSlot", "companyId", "principalId"]),
          (descriptor["purpose"] as? String) == "LOGOUT_CLOSURE",
          isSafeField(descriptor["closureId"] as? String),
          isSafeField(descriptor["vaultSlot"] as? String),
          isSafeField(descriptor["companyId"] as? String),
          isSafeField(descriptor["principalId"] as? String) else {
      throw fenceError("SESSION_FENCE_DESCRIPTOR_INVALID")
    }
  }

  private func isSafeField(_ value: String?) -> Bool {
    guard let value, value.count >= 1, value.count <= 256 else { return false }
    return value.unicodeScalars.allSatisfy { scalar in
      scalar.value >= 0x21 && scalar.value <= 0x7e && scalar.value != 0x3a
    }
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
