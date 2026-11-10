package com.masselabs.kproof.nativebridge

import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.spec.MGF1ParameterSpec
import java.security.spec.RSAKeyGenParameterSpec
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Cipher
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource

/**
 * A per-import RSA-2048 key pair, in memory only, addressed by a random
 * handle. The private key never leaves this class: callers get the public key
 * (X.509 SubjectPublicKeyInfo) and the result of a decryption. Plain JVM code,
 * tested without a device (src/test).
 */
class SessionKeyCore {
  class Failure(message: String) : Exception(message)

  private val keys = ConcurrentHashMap<String, PrivateKey>()

  fun generate(): Pair<String, ByteArray> {
    val generator = KeyPairGenerator.getInstance("RSA")
    generator.initialize(RSAKeyGenParameterSpec(2048, RSAKeyGenParameterSpec.F4))
    val pair = generator.generateKeyPair()
    val handle = UUID.randomUUID().toString()
    keys[handle] = pair.private
    return handle to pair.public.encoded
  }

  /** RSA-OAEP with SHA-256 for both the digest and MGF1, empty label. */
  fun unwrap(handle: String, block: ByteArray): ByteArray {
    if (block.size != BLOCK_BYTES) throw Failure("the block is ${block.size} bytes, not $BLOCK_BYTES")
    val key = keys[handle] ?: throw Failure("no key for this handle")
    val cipher = Cipher.getInstance("RSA/ECB/OAEPPadding")
    cipher.init(Cipher.DECRYPT_MODE, key, OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT))
    return try {
      cipher.doFinal(block)
    } catch (e: Exception) {
      throw Failure("decryption failed: ${e.javaClass.simpleName}")
    }
  }

  fun discard(handle: String) {
    keys.remove(handle)
  }

  val count: Int
    get() = keys.size

  companion object {
    const val BLOCK_BYTES = 256
  }
}
