package com.masselabs.kproof.nativebridge

import android.app.Activity
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * Sends the app to the back so whatever opened it resumes, after a request has
 * its answer (src/services/returnToRequester.ts). `moveTaskToBack(true)` brings
 * the task behind forward exactly as it was left: the same browser tab, no
 * reload, no new tab, and it never names the other app. Public since API 1;
 * ZKProofport's AppSwitcherModule does the same. iOS has no counterpart.
 *
 * `nonRoot = true` moves the task even when this activity is its root, which is
 * the case when the request is what launched the app.
 */
class AppSwitcherModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {

  override fun getName(): String = "KProofAppSwitcher"

  /** Resolves true when the task moved, false when it could not. Never rejects. */
  @ReactMethod
  fun moveTaskToBack(promise: Promise) {
    val activity: Activity? = context.currentActivity
    if (activity == null) {
      promise.resolve(false)
      return
    }
    try {
      promise.resolve(activity.moveTaskToBack(true))
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }
}
