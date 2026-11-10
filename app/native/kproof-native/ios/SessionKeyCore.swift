import Foundation
import Security

/// A per-import RSA-2048 key pair, kept in memory only (never written to the
/// keychain) and addressed by a random handle. The private key never leaves
/// this file: callers get the public key and the result of a decryption.
///
/// Plain Swift + Security, no React Native, so it can be compiled and tested
/// on its own (native/kproof-native/ios-test/run.sh).
public final class SessionKeyCore {
  public enum Failure: Error, CustomStringConvertible {
    case generate(String)
    case noKey
    case badInput(String)
    case decrypt(String)

    public var description: String {
      switch self {
      case .generate(let m): return "key generation failed: \(m)"
      case .noKey: return "no key for this handle"
      case .badInput(let m): return m
      case .decrypt(let m): return "decryption failed: \(m)"
      }
    }
  }

  /// SubjectPublicKeyInfo prefix for an RSA public key whose PKCS#1 encoding is 270 bytes (2048-bit modulus, exponent 65537).
  static let spkiPrefix: [UInt8] = [
    0x30, 0x82, 0x01, 0x22, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00, 0x03, 0x82, 0x01, 0x0f, 0x00,
  ]
  static let blockBytes = 256

  private var keys: [String: SecKey] = [:]
  private let lock = NSLock()

  public init() {}

  /// Returns the handle and the public key as an X.509 SubjectPublicKeyInfo.
  public func generate() throws -> (handle: String, spki: Data) {
    let attributes: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeRSA,
      kSecAttrKeySizeInBits as String: 2048,
      kSecPrivateKeyAttrs as String: [kSecAttrIsPermanent as String: false],
    ]
    var error: Unmanaged<CFError>?
    guard let privateKey = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
      throw Failure.generate(error?.takeRetainedValue().localizedDescription ?? "unknown")
    }
    guard let publicKey = SecKeyCopyPublicKey(privateKey),
          let pkcs1 = SecKeyCopyExternalRepresentation(publicKey, &error) as Data? else {
      throw Failure.generate(error?.takeRetainedValue().localizedDescription ?? "no public key")
    }
    guard pkcs1.count == 270 else { throw Failure.generate("unexpected public key length \(pkcs1.count)") }
    let handle = UUID().uuidString
    lock.lock()
    keys[handle] = privateKey
    lock.unlock()
    return (handle, Data(SessionKeyCore.spkiPrefix) + pkcs1)
  }

  /// RSA-OAEP with SHA-256 for both the digest and MGF1, empty label.
  public func unwrap(handle: String, block: Data) throws -> Data {
    guard block.count == SessionKeyCore.blockBytes else { throw Failure.badInput("the block is \(block.count) bytes, not \(SessionKeyCore.blockBytes)") }
    lock.lock()
    let key = keys[handle]
    lock.unlock()
    guard let privateKey = key else { throw Failure.noKey }
    var error: Unmanaged<CFError>?
    guard let plain = SecKeyCreateDecryptedData(privateKey, .rsaEncryptionOAEPSHA256, block as CFData, &error) as Data? else {
      throw Failure.decrypt(error?.takeRetainedValue().localizedDescription ?? "unknown")
    }
    return plain
  }

  public func discard(handle: String) {
    lock.lock()
    keys.removeValue(forKey: handle)
    lock.unlock()
  }

  public var count: Int {
    lock.lock()
    defer { lock.unlock() }
    return keys.count
  }
}
