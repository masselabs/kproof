import Foundation

/// Objective-C face of SessionKeyCore for the React Native module
/// (KProofSessionKey.m). Foundation only: the bridge stays in Objective-C so
/// nothing here depends on how React is packaged.
@objc(KProofSessionKeyStore)
public final class SessionKeyStore: NSObject {
  private let core = SessionKeyCore()

  /// {"handle": String, "publicKey": base64 of the SubjectPublicKeyInfo}
  @objc public func generate() throws -> [String: String] {
    let (handle, spki) = try core.generate()
    return ["handle": handle, "publicKey": spki.base64EncodedString()]
  }

  /// base64 in, base64 out.
  @objc public func unwrap(_ handle: String, block: String) throws -> String {
    guard let data = Data(base64Encoded: block) else {
      throw NSError(domain: "KProofSessionKey", code: 1, userInfo: [NSLocalizedDescriptionKey: "the block is not base64"])
    }
    do {
      return try core.unwrap(handle: handle, block: data).base64EncodedString()
    } catch {
      throw NSError(domain: "KProofSessionKey", code: 2, userInfo: [NSLocalizedDescriptionKey: String(describing: error)])
    }
  }

  @objc public func discard(_ handle: String) {
    core.discard(handle: handle)
  }
}
