// T-911 R1 and R8, applied before any JavaScript runs:
// - URLCache gets no disk capacity, so no response `fetch` makes is ever written to
//   Library/Caches/Cache.db (the API also answers `Cache-Control: no-store`).
// - Application Support is excluded from backup, in case a library writes there.
import ExpoModulesCore
import Foundation
import UIKit

public class DevicePrivacyAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    URLCache.shared = URLCache(memoryCapacity: 4 * 1024 * 1024, diskCapacity: 0, directory: nil)
    let files = FileManager.default
    if var support = files.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
      try? files.createDirectory(at: support, withIntermediateDirectories: true)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? support.setResourceValues(values)
    }
    return true
  }
}
