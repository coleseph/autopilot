// T-911 R3: the T-901 device key. A P-256 key made in the Secure Enclave, usable only while the
// device is unlocked and never exported or backed up. Only the public point and signatures cross
// to JavaScript. The simulator has no Secure Enclave, so there (and only there) the key is an
// ordinary Keychain key with the same access class, reported as level "software". A real device
// without a Secure Enclave gets no key at all.
import CryptoKit
import ExpoModulesCore
import Foundation
import Security

public class DeviceKeyModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DeviceKey")

    AsyncFunction("create") { () throws -> [String: String] in
      try DeviceKeyStore.create()
    }

    AsyncFunction("sign") { (data: String) throws -> String in
      try DeviceKeyStore.sign(data)
    }

    AsyncFunction("remove") { () in
      DeviceKeyStore.remove()
    }
  }
}

enum DeviceKeyStore {
  private static var tag: Data {
    Data(((Bundle.main.bundleIdentifier ?? "app") + ".device-key.v1").utf8)
  }

  private static func failure(_ what: String) -> Exception {
    Exception(name: "DeviceKeyError", description: "device key: \(what)", code: "ERR_DEVICE_KEY")
  }

  static func create() throws -> [String: String] {
    remove()
    let enclave = SecureEnclave.isAvailable
    #if !targetEnvironment(simulator)
      guard enclave else { throw failure("no secure enclave") }
    #endif
    var error: Unmanaged<CFError>?
    let flags: SecAccessControlCreateFlags = enclave ? [.privateKeyUsage] : []
    guard
      let access = SecAccessControlCreateWithFlags(
        kCFAllocatorDefault, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, flags, &error)
    else { throw failure("access control") }
    var attributes: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits as String: 256,
      kSecPrivateKeyAttrs as String: [
        kSecAttrIsPermanent as String: true,
        kSecAttrApplicationTag as String: tag,
        kSecAttrAccessControl as String: access,
      ] as [String: Any],
    ]
    if enclave {
      attributes[kSecAttrTokenID as String] = kSecAttrTokenIDSecureEnclave
    }
    guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error),
      let pub = SecKeyCopyPublicKey(key),
      let point = SecKeyCopyExternalRepresentation(pub, &error) as Data?
    else { throw failure("create") }
    return ["point": base64url(point), "level": enclave ? "secureEnclave" : "software"]
  }

  static func sign(_ data: String) throws -> String {
    guard let message = fromBase64url(data) else { throw failure("input") }
    let query: [String: Any] = [
      kSecClass as String: kSecClassKey,
      kSecAttrApplicationTag as String: tag,
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
      kSecReturnRef as String: true,
    ]
    var item: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let found = item
    else { throw failure("missing") }
    // swiftlint:disable:next force_cast
    let key = found as! SecKey
    var error: Unmanaged<CFError>?
    guard
      let signature = SecKeyCreateSignature(
        key, .ecdsaSignatureMessageX962SHA256, message as CFData, &error) as Data?
    else { throw failure("sign") }
    return base64url(signature)
  }

  static func remove() {
    let query: [String: Any] = [
      kSecClass as String: kSecClassKey,
      kSecAttrApplicationTag as String: tag,
    ]
    SecItemDelete(query as CFDictionary)
  }

  private static func base64url(_ data: Data) -> String {
    data.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  private static func fromBase64url(_ text: String) -> Data? {
    var s = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while s.count % 4 != 0 { s += "=" }
    return Data(base64Encoded: s)
  }
}
