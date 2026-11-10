package com.masselabs.kproof.nativebridge

import java.util.UUID

/**
 * Where the per-import attested key is made. The real one is the platform key
 * store (AndroidAttestedKeyStore); the JVM tests use a fake, so the policy below
 * runs without a device.
 */
interface AttestedKeyStore {
  /** Whether this device declares a secure element for keys. */
  fun hasStrongBox(): Boolean

  /** An EC P-256 signing key under [alias] whose attestation certificate carries [challenge]. */
  fun generate(alias: String, challenge: ByteArray, strongBox: Boolean)

  /** The key's certificate chain, DER, leaf first, as the key store returns it. */
  fun chain(alias: String): List<ByteArray>

  fun delete(alias: String)
}

data class AttestedChain(val chain: List<ByteArray>, val strongBox: Boolean)

/**
 * One attested key per import: made in the secure element when the device has
 * one, otherwise in the trusted environment; its certificate chain is returned
 * and the key is deleted, whatever happened. Only the chain leaves; the key was
 * never used to sign anything and is never kept.
 */
class AppIntegrityCore(
  private val store: AttestedKeyStore,
  private val newAlias: () -> String = { "kproof.attestation.${UUID.randomUUID()}" },
) {
  fun attestedChain(challenge: ByteArray): AttestedChain {
    require(challenge.size == CHALLENGE_BYTES) { "the attestation challenge must be $CHALLENGE_BYTES bytes, not ${challenge.size}" }
    val alias = newAlias()
    var result: AttestedChain? = null
    var failure: Throwable? = null
    try {
      var strongBox = store.hasStrongBox()
      if (strongBox) {
        try {
          store.generate(alias, challenge, true)
        } catch (e: Exception) {
          // A declared secure element that cannot make this key (some devices
          // refuse attestation there): the trusted environment is the next tier.
          deleteQuietly(alias)
          strongBox = false
        }
      }
      if (!strongBox) store.generate(alias, challenge, false)
      val chain = store.chain(alias)
      if (chain.size < 2) throw IllegalStateException("the key store returned ${chain.size} certificate(s), not a chain")
      if (chain.any { it.isEmpty() }) throw IllegalStateException("the key store returned an empty certificate")
      result = AttestedChain(chain, strongBox)
    } catch (e: Throwable) {
      failure = e
    }
    try {
      store.delete(alias)
    } catch (e: Exception) {
      // A key left behind is reported: the caller then sends no attestation.
      if (failure == null) failure = IllegalStateException("the attested key could not be deleted", e)
    }
    failure?.let { throw it }
    return result!!
  }

  private fun deleteQuietly(alias: String) {
    try {
      store.delete(alias)
    } catch (e: Exception) {
      // The final delete below runs again on the same alias and reports a failure.
    }
  }

  companion object {
    const val CHALLENGE_BYTES = 32
  }
}
