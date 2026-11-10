package com.masselabs.kproof.nativebridge

import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.concurrent.Executors

/** React Native face of SessionKeyCore: base64 in, base64 out. */
class SessionKeyModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val core = SessionKeyCore()
  private val worker = Executors.newSingleThreadExecutor()

  override fun getName(): String = "KProofSessionKey"

  @ReactMethod
  fun generate(promise: Promise) {
    worker.execute {
      try {
        val (handle, spki) = core.generate()
        val out = Arguments.createMap()
        out.putString("handle", handle)
        out.putString("publicKey", Base64.encodeToString(spki, Base64.NO_WRAP))
        promise.resolve(out)
      } catch (e: Exception) {
        promise.reject("KEY_GENERATE", e.message, e)
      }
    }
  }

  @ReactMethod
  fun unwrap(handle: String, block: String, promise: Promise) {
    worker.execute {
      try {
        val plain = core.unwrap(handle, Base64.decode(block, Base64.NO_WRAP))
        promise.resolve(Base64.encodeToString(plain, Base64.NO_WRAP))
      } catch (e: Exception) {
        promise.reject("KEY_UNWRAP", e.message, e)
      }
    }
  }

  @ReactMethod
  fun discard(handle: String, promise: Promise) {
    core.discard(handle)
    promise.resolve(null)
  }
}
