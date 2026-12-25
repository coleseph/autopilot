// T-911 R1a (a): Library/Caches/transient exists before any JavaScript runs and is excluded from
// backup. Caches is never backed up anyway; this is the second guard the design names.
import ExpoModulesCore
import Foundation
import UIKit

public class TransientDirAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let files = FileManager.default
    if let caches = files.urls(for: .cachesDirectory, in: .userDomainMask).first {
      var dir = caches.appendingPathComponent("transient", isDirectory: true)
      try? files.createDirectory(at: dir, withIntermediateDirectories: true)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? dir.setResourceValues(values)
    }
    return true
  }
}
