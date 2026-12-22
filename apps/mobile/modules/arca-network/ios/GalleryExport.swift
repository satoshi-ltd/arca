import Foundation
import Photos

private struct GalleryExportError: LocalizedError {
  let message: String
  var errorDescription: String? { message }
}

// Export current full-size resources, including rendered edits and Live Photo video.
// Never request PhotoKit mutations or render/recompress the image.
enum GalleryExport {
  private static let lock = NSLock()
  private static var running = [String: ExportState]()

  static func cancel(_ destination: String) {
    lock.lock(); let state = running[destination]; lock.unlock()
    state?.cancel()
  }
  static func moves(_ destination: String) -> Int {
    lock.lock(); let state = running[destination]; lock.unlock()
    return state?.moves ?? 0
  }

  static func export(id: String, destination: String) async throws -> [[String: String]] {
    let state = ExportState()
    register(state, for: destination)
    defer { unregister(state, for: destination) }
    return try await export(id: id, destination: destination, state: state)
  }
  private static func register(_ state: ExportState, for destination: String) {
    lock.lock(); running[destination] = state; lock.unlock()
  }
  private static func unregister(_ state: ExportState, for destination: String) {
    lock.lock(); defer { lock.unlock() }
    if running[destination] === state { running[destination] = nil }
  }

  private static func export(id: String, destination: String, state: ExportState) async throws -> [[String: String]] {
    let manager = FileManager.default
    guard let root = URL(string: destination), root.isFileURL,
      let documents = manager.urls(for: .documentDirectory, in: .userDomainMask).first,
      root.resolvingSymlinksInPath().path.hasPrefix(documents.resolvingSymlinksInPath().appendingPathComponent("arca").path + "/"),
      root.deletingLastPathComponent().lastPathComponent == "gallery-stage" else {
      throw GalleryExportError(message: "Invalid gallery staging path")
    }
    guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject else {
      throw GalleryExportError(message: "Photo is no longer accessible. Check photo permissions.")
    }
    let all = PHAssetResource.assetResources(for: asset)
    // PhotoKit exposes rendered edits as full-size resources; keep stable role keys.
    func role(_ type: PHAssetResourceType) -> PHAssetResourceType {
      switch type {
      case .fullSizePhoto: return .photo
      case .fullSizeVideo: return .video
      case .fullSizePairedVideo: return .pairedVideo
      default: return type
      }
    }
    let resources = all.filter { resource in
      if [.fullSizePhoto, .fullSizeVideo, .fullSizePairedVideo].contains(resource.type) { return true }
      guard [.photo, .video, .pairedVideo, .alternatePhoto].contains(resource.type) else { return false }
      return !all.contains { $0.type != resource.type && role($0.type) == resource.type }
    }
    guard !resources.isEmpty else { throw GalleryExportError(message: "Original resources are unavailable") }
    try manager.createDirectory(at: root, withIntermediateDirectories: true)
    var result = [[String: String]]()
    var counts = [Int: Int]()
    for resource in resources {
      let index = counts[role(resource.type).rawValue, default: 0]
      counts[role(resource.type).rawValue] = index + 1
      let key = "\(role(resource.type).rawValue)-\(index)"
      let target = root.appendingPathComponent(key)
      do { try await write(resource: resource, to: target, in: state) }
      catch { try? manager.removeItem(at: root); throw error }
      result.append(["key": key, "name": resource.originalFilename, "uri": target.absoluteString])
    }
    return result
  }

  private static let stallSeconds = 90.0

  private static func watch(_ state: ResourceWrite, after seconds: Double) {
    DispatchQueue.global().asyncAfter(deadline: .now() + seconds) {
      let idle = state.idleSeconds
      if idle < stallSeconds { return watch(state, after: stallSeconds - idle) }
      state.stop(GalleryExportError(message: "Original download timed out. Keep the app open and retry."))
    }
  }

  private static func write(resource: PHAssetResource, to target: URL, in export: ExportState) async throws {
    guard FileManager.default.createFile(atPath: target.path, contents: nil) else {
      throw GalleryExportError(message: "Could not create temporary photo file")
    }
    let handle = try FileHandle(forWritingTo: target)
    defer { try? handle.close() }
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      let state = ResourceWrite(handle: handle, target: target, export: export, continuation: continuation)
      let options = PHAssetResourceRequestOptions()
      options.isNetworkAccessAllowed = true
      options.progressHandler = { state.downloaded($0) }
      let manager = PHAssetResourceManager.default()
      let request = manager.requestData(for: resource, options: options, dataReceivedHandler: { data in
        if let error = state.append(data) { state.stop(error) }
      }, completionHandler: { error in state.finish(error) })
      state.onStop { manager.cancelDataRequest(request) }
      export.onCancel { [weak state] in state?.stop(GalleryExportError(message: "Photo export cancelled")) }
      watch(state, after: stallSeconds)
    }
  }
}

private final class ExportState: @unchecked Sendable {
  private let lock = NSLock()
  private var cancelled = false
  private var stop: (() -> Void)?
  private var count = 0
  var moves: Int { lock.lock(); defer { lock.unlock() }; return count }
  func moved() { lock.lock(); count += 1; lock.unlock() }
  func onCancel(_ action: @escaping () -> Void) {
    lock.lock(); stop = action; let late = cancelled; lock.unlock()
    if late { action() }
  }
  func cancel() {
    lock.lock(); cancelled = true; let action = stop; lock.unlock()
    action?()
  }
}

private final class ResourceWrite: @unchecked Sendable {
  let lock = NSLock()
  let handle: FileHandle
  let target: URL
  let export: ExportState
  var continuation: CheckedContinuation<Void, Error>?
  var failure: Error?
  var size: UInt64 = 0
  private var cancelRequest: (() -> Void)?
  private var fraction = 0.0
  private var movedAt = DispatchTime.now().uptimeNanoseconds
  var idleSeconds: Double {
    lock.lock(); defer { lock.unlock() }
    guard continuation != nil else { return .infinity }
    return Double(DispatchTime.now().uptimeNanoseconds - movedAt) / 1_000_000_000
  }
  func downloaded(_ progress: Double) {
    lock.lock(); defer { lock.unlock() }
    guard progress > fraction, failure == nil else { return }
    fraction = progress
    movedAt = DispatchTime.now().uptimeNanoseconds
    export.moved()
  }
  func onStop(_ action: @escaping () -> Void) {
    lock.lock(); cancelRequest = action; let late = continuation == nil; lock.unlock()
    if late { action() }
  }
  func stop(_ error: Error) {
    guard finish(error) else { return }
    lock.lock(); let action = cancelRequest; lock.unlock()
    action?()
  }
  init(handle: FileHandle, target: URL, export: ExportState, continuation: CheckedContinuation<Void, Error>) {
    self.handle = handle; self.target = target; self.export = export; self.continuation = continuation
  }
  func append(_ data: Data) -> Error? {
    lock.lock(); defer { lock.unlock() }
    guard continuation != nil, failure == nil else { return nil }
    do {
      let attributes = try FileManager.default.attributesOfFileSystem(forPath: target.deletingLastPathComponent().path)
      let free = (attributes[.systemFreeSize] as? NSNumber)?.uint64Value ?? 0
      guard free > UInt64(data.count) + 256 * 1024 * 1024 else {
        throw GalleryExportError(message: "Not enough storage for temporary photo transfer")
      }
      size += UInt64(data.count)
      guard size <= 100 * 1024 * 1024 * 1024 else { throw GalleryExportError(message: "Photo or video exceeds 100 GiB") }
      try handle.write(contentsOf: data)
      movedAt = DispatchTime.now().uptimeNanoseconds
      export.moved()
    } catch { failure = error }
    return failure
  }
  @discardableResult func finish(_ error: Error?) -> Bool {
    lock.lock(); defer { lock.unlock() }
    guard let pending = continuation else { return false }
    continuation = nil
    if let error = failure ?? error { pending.resume(throwing: error) }
    else {
      do { try handle.synchronize(); pending.resume() }
      catch { pending.resume(throwing: error) }
    }
    return true
  }
}
