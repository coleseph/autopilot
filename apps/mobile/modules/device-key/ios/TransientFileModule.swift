// T-911 R1a: the native half of the short-lived user files (docs/design/T-911-R1a.md).
// - protectUnlessOpen: the upload file alone gets CompleteUnlessOpen, so a background PUT keeps
//   reading an already-open file after the phone locks, while nothing can open it anew (f).
// - share: the system share sheet, resolved when the sheet closes, so the caller deletes then (h).
// - revoke: nothing to revoke on iOS; the sheet copies through the file URL it was given.
// - exportFile: the document picker in export mode (T-932), which copies the file to the place the
//   person picks; resolved when the picker closes (true when picked, false when cancelled), so the
//   caller deletes then.
// Every URL must sit in Library/Caches/transient, or the call is refused.
import ExpoModulesCore
import Foundation
import UIKit

final class TransientFileException: Exception {
  override var reason: String { "transient file: refused" }
}

private func transientURL(_ uri: String) throws -> URL {
  guard let url = URL(string: uri), url.isFileURL,
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
  else { throw TransientFileException() }
  // Both sides resolve symlinks, so /var and /private/var name the same directory.
  let dir = caches.appendingPathComponent("transient", isDirectory: true)
    .standardizedFileURL.resolvingSymlinksInPath().path
  let path = url.standardizedFileURL.resolvingSymlinksInPath().path
  guard path.hasPrefix(dir + "/"), !path.dropFirst(dir.count + 1).contains("/") else {
    throw TransientFileException()
  }
  return url
}

private func topViewController() -> UIViewController? {
  guard let root = UIApplication.shared.connectedScenes
    .compactMap({ ($0 as? UIWindowScene)?.keyWindow?.rootViewController }).first
  else { return nil }
  var top = root
  while let shown = top.presentedViewController { top = shown }
  return top
}

/// Resolves the export once: true when the person picked a place, false when they cancelled.
private final class ExportPickerDelegate: NSObject, UIDocumentPickerDelegate {
  private var promise: Promise?
  private let source: URL
  private let done: () -> Void

  init(promise: Promise, source: URL, done: @escaping () -> Void) {
    self.promise = promise
    self.source = source
    self.done = done
  }

  private func finish(_ picked: Bool) {
    // A sweep (session end, lock) may delete the file while the picker is up; then the pick
    // copied nothing, and the screen must not say the export was saved.
    promise?.resolve(picked && FileManager.default.fileExists(atPath: self.source.path))
    promise = nil
    done()
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    finish(true)
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finish(false) }
}

public class TransientFileModule: Module {
  // The picker holds its delegate weakly; keep it until the picker closes.
  private var exportDelegate: ExportPickerDelegate?

  public func definition() -> ModuleDefinition {
    Name("TransientFile")

    AsyncFunction("protectUnlessOpen") { (uri: String) in
      let url = try transientURL(uri)
      try FileManager.default.setAttributes(
        [.protectionKey: FileProtectionType.completeUnlessOpen], ofItemAtPath: url.path)
    }

    AsyncFunction("share") { (uri: String, promise: Promise) in
      let url = try transientURL(uri)
      DispatchQueue.main.async {
        guard let root = UIApplication.shared.connectedScenes
          .compactMap({ ($0 as? UIWindowScene)?.keyWindow?.rootViewController }).first
        else {
          promise.reject(TransientFileException())
          return
        }
        var top = root
        while let shown = top.presentedViewController { top = shown }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        sheet.completionWithItemsHandler = { _, _, _, _ in promise.resolve(nil) }
        sheet.popoverPresentationController?.sourceView = top.view
        top.present(sheet, animated: true)
      }
    }

    AsyncFunction("revoke") { (_: String) in }

    AsyncFunction("exportFile") { (uri: String, promise: Promise) in
      let url = try transientURL(uri)
      DispatchQueue.main.async {
        // One picker at a time: a second call would orphan the first promise, and its file would
        // wait for the 15-minute sweep. A presenter being dismissed would drop the picker silently.
        guard self.exportDelegate == nil, let top = topViewController(), !top.isBeingDismissed
        else {
          promise.reject(TransientFileException())
          return
        }
        // asCopy: the picker copies the file out; the original stays ours to delete.
        let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
        let delegate = ExportPickerDelegate(promise: promise, source: url) { [weak self] in
          self?.exportDelegate = nil
        }
        self.exportDelegate = delegate
        picker.delegate = delegate
        top.present(picker, animated: true)
      }
    }
  }
}
