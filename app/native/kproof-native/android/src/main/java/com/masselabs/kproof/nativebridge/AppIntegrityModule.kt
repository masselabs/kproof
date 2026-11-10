package com.masselabs.kproof.nativebridge

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.spec.ECGenParameterSpec
import java.util.concurrent.Executors

/** The platform key store: hardware-backed keys with an attestation certificate chain. */
class AndroidAttestedKeyStore(private val context: Context) : AttestedKeyStore {
  private fun keyStore(): KeyStore = KeyStore.getInstance(PROVIDER).apply { load(null) }

  override fun hasStrongBox(): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
      context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)

  override fun generate(alias: String, challenge: ByteArray, strongBox: Boolean) {
    val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
      .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
      .setDigests(KeyProperties.DIGEST_SHA256)
      .setAttestationChallenge(challenge)
    if (strongBox) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) throw IllegalStateException("a secure element key needs Android 9")
      spec.setIsStrongBoxBacked(true)
    }
    KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, PROVIDER).apply { initialize(spec.build()) }.generateKeyPair()
  }

  override fun chain(alias: String): List<ByteArray> =
    keyStore().getCertificateChain(alias)?.map { it.encoded }
      ?: throw IllegalStateException("the key store holds no certificate chain for the attested key")

  override fun delete(alias: String) {
    keyStore().deleteEntry(alias)
  }

  private companion object {
    const val PROVIDER = "AndroidKeyStore"
  }
}

/**
 * React Native face of AppIntegrityCore: a base64 challenge in, the attested
 * key's certificate chain (base64 DER, leaf first) out.
 */
class AppIntegrityModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val core = AppIntegrityCore(AndroidAttestedKeyStore(context.applicationContext))
  private val worker = Executors.newSingleThreadExecutor()

  override fun getName(): String = "KProofAppIntegrity"

  @ReactMethod
  fun attestedKeyChain(challenge: String, promise: Promise) {
    worker.execute {
      val bytes = try {
        Base64.decode(challenge, Base64.NO_WRAP)
      } catch (e: IllegalArgumentException) {
        promise.reject("INTEGRITY_INVALID_INPUT", "the challenge is not base64", e)
        return@execute
      }
      try {
        val out = core.attestedChain(bytes)
        val chain = Arguments.createArray()
        out.chain.forEach { chain.pushString(Base64.encodeToString(it, Base64.NO_WRAP)) }
        val map = Arguments.createMap()
        map.putArray("chain", chain)
        map.putBoolean("strongBox", out.strongBox)
        promise.resolve(map)
      } catch (e: IllegalArgumentException) {
        promise.reject("INTEGRITY_INVALID_INPUT", e.message, e)
      } catch (e: Exception) {
        promise.reject("INTEGRITY_KEY_FAILED", "${e.javaClass.simpleName}: ${e.message}", e)
      }
    }
  }
}
