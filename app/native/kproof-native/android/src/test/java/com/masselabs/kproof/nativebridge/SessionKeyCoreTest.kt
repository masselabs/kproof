package com.masselabs.kproof.nativebridge

import java.security.KeyFactory
import java.security.SecureRandom
import java.security.interfaces.RSAPublicKey
import java.security.spec.MGF1ParameterSpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class SessionKeyCoreTest {
  private val random = SecureRandom()

  private fun encrypt(spki: ByteArray, seed: ByteArray, digest: String, mgf: MGF1ParameterSpec): ByteArray {
    val pub = KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(spki))
    val c = Cipher.getInstance("RSA/ECB/OAEPPadding")
    c.init(Cipher.ENCRYPT_MODE, pub, OAEPParameterSpec(digest, "MGF1", mgf, PSource.PSpecified.DEFAULT))
    return c.doFinal(seed)
  }

  @Test
  fun publicKeyIsRsa2048WithF4() {
    val (_, spki) = SessionKeyCore().generate()
    val pub = KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(spki)) as RSAPublicKey
    assertEquals(2048, pub.modulus.bitLength())
    assertEquals(65537, pub.publicExponent.toInt())
    assertEquals(294, spki.size)
  }

  @Test
  fun unwrapsOaepSha256AndNothingElse() {
    val core = SessionKeyCore()
    val (handle, spki) = core.generate()
    repeat(20) {
      val seed = ByteArray(32).also(random::nextBytes)
      assertArrayEquals(seed, core.unwrap(handle, encrypt(spki, seed, "SHA-256", MGF1ParameterSpec.SHA256)))
    }
    val seed = ByteArray(32).also(random::nextBytes)
    assertThrows(SessionKeyCore.Failure::class.java) { core.unwrap(handle, encrypt(spki, seed, "SHA-256", MGF1ParameterSpec.SHA1)) }
    assertThrows(SessionKeyCore.Failure::class.java) { core.unwrap(handle, encrypt(spki, seed, "SHA-1", MGF1ParameterSpec.SHA1)) }
    assertThrows(SessionKeyCore.Failure::class.java) { core.unwrap(handle, ByteArray(255)) }
    assertThrows(SessionKeyCore.Failure::class.java) { core.unwrap("not-a-handle", ByteArray(256)) }
  }

  @Test
  fun keysAreIndependentAndDiscardRemoves() {
    val core = SessionKeyCore()
    val (a, spkiA) = core.generate()
    val (b, _) = core.generate()
    val seed = ByteArray(32).also(random::nextBytes)
    val toA = encrypt(spkiA, seed, "SHA-256", MGF1ParameterSpec.SHA256)
    assertThrows(SessionKeyCore.Failure::class.java) { core.unwrap(b, toA) }
    core.discard(a)
    assertEquals(1, core.count)
    assertThrows(SessionKeyCore.Failure::class.java) { core.unwrap(a, toA) }
  }
}
