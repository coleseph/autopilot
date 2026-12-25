// T-911 R1a: the native half of the short-lived user files (docs/design/T-911-R1a.md).
// - protectUnlessOpen: the upload file alone gets CompleteUnlessOpen, so a background PUT keeps
//   reading an already-open file after the phone locks, while nothing can open it anew (f).
// - share: the system share sheet, resolved when the sheet closes, so the caller deletes then (h).
// - revoke: nothing to revoke on iOS; the sheet copies through the file URL it was given.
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
  let dir = caches.appendingPathComponent("transient", isDirectory: true).standardizedFileURL.path
  let path = url.standardizedFileURL.path
  guard path.hasPrefix(dir + "/"), !path.dropFirst(dir.count + 1).contains("/") else {
    throw TransientFileException()
  }
  return url
}

public class TransientFileModule: Module {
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
  }
}
