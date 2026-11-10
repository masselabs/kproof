package com.masselabs.kproof.nativebridge

/**
 * The link that opens the mobile ID app with a request (App2App).
 *
 * The request (M200) goes into `data` as URL-safe base64 exactly as it is,
 * NOT percent-encoded again: the mobile ID app decodes the raw value, and a
 * `%3D` in place of the `=` padding makes it answer 20102 "encoding error"
 * (measured on the test bed app, 2026-11-10; the integration guide's Android
 * example also puts the base64 in unchanged). URL-safe base64 has no
 * character that needs escaping in a query value. `data_type=byte`: the
 * answer comes back as a byte array, half the size of a string extra.
 */
object IdAppRequest {
  private val M200 = Regex("^[A-Za-z0-9_-]+={0,2}$")

  fun isM200(value: String): Boolean = value.isNotEmpty() && value.length % 4 == 0 && M200.matches(value)

  fun uri(scheme: String, m200: String): String {
    require(isM200(m200)) { "the request is not URL-safe base64" }
    return "$scheme://verify?data_type=byte&data=$m200"
  }
}
