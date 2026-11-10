package com.masselabs.kproof.nativebridge

import android.app.Activity
import android.content.Intent
import android.net.Uri
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.nio.charset.StandardCharsets

/**
 * Opens the mobile ID app with a request and resolves with what it returns
 * through the activity result (App2App, indirect mode): the result code, the
 * `success` flag and the `data` extra, read as bytes or as a string according
 * to `data_type`. Nothing is logged.
 */
class IdAppModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context), ActivityEventListener {
  private var pending: Promise? = null

  init {
    context.addActivityEventListener(this)
  }

  override fun getName(): String = "KProofIdApp"

  private fun intentFor(scheme: String, packageName: String, m200: String): Intent =
    Intent("verify", Uri.parse(IdAppRequest.uri(scheme, m200))).setPackage(packageName)

  /** walletScheme / walletPackage may be empty: then the mobile ID app is opened directly. */
  @ReactMethod
  fun launch(m200: String, idAppScheme: String, idAppPackage: String, walletScheme: String, walletPackage: String, promise: Promise) {
    val activity = context.currentActivity
    if (activity == null) {
      promise.reject("NO_ACTIVITY", "no foreground activity")
      return
    }
    if (!IdAppRequest.isM200(m200)) {
      promise.reject("BAD_REQUEST", "the request is not URL-safe base64")
      return
    }
    if (pending != null) {
      promise.reject("BUSY", "the mobile ID app is already open for another import")
      return
    }
    val pm = activity.packageManager
    val wallet = if (walletScheme.isNotEmpty() && walletPackage.isNotEmpty()) intentFor(walletScheme, walletPackage, m200) else null
    val direct = intentFor(idAppScheme, idAppPackage, m200)
    val intent = when {
      wallet != null && wallet.resolveActivity(pm) != null -> wallet
      direct.resolveActivity(pm) != null -> direct
      else -> null
    }
    if (intent == null) {
      promise.reject("NO_APP", "no app on this phone opens $idAppScheme://verify for $idAppPackage")
      return
    }
    pending = promise
    try {
      activity.startActivityForResult(intent, REQUEST_CODE)
    } catch (e: Exception) {
      pending = null
      promise.reject("NO_APP", e.javaClass.simpleName)
    }
  }

  override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
    if (requestCode != REQUEST_CODE) return
    val promise = pending ?: return
    pending = null
    val out = Arguments.createMap()
    out.putInt("resultCode", resultCode)
    if (data != null && data.hasExtra("success")) out.putBoolean("success", data.getBooleanExtra("success", false)) else out.putNull("success")
    val payload: String? = when {
      data == null || !data.hasExtra("data") -> null
      data.getStringExtra("data_type") == "byte" -> data.getByteArrayExtra("data")?.let { String(it, StandardCharsets.UTF_8) }
      else -> data.getStringExtra("data")
    }
    if (payload == null) out.putNull("data") else out.putString("data", payload)
    promise.resolve(out)
  }

  override fun onNewIntent(intent: Intent) {}

  companion object {
    const val REQUEST_CODE = 4711
  }
}
