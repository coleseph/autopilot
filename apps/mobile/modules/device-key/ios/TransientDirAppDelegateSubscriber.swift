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
      // T-928 D6: practice audio lives in Library/Caches/ExpoAudio (where expo-audio writes), unreadable while the phone is
      // locked and excluded from backup. Created here so it is protected before any recording.
      var practice = caches.appendingPathComponent("ExpoAudio", isDirectory: true)
      try? files.createDirectory(
        at: practice,
        withIntermediateDirectories: true,
        attributes: [.protectionKey: FileProtectionType.complete]
      )
      try? files.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: practice.path)
      try? practice.setResourceValues(values)
    }
    return true
  }
}
