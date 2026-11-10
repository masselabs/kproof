package com.masselabs.kproof.nativebridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class IdAppRequestTest {
  @Test
  fun theRequestGoesInUnchangedWithItsPadding() {
    val m200 = "eyJ0eXBlIjoibWlwIn0-_w=="
    assertEquals("mobileid://verify?data_type=byte&data=eyJ0eXBlIjoibWlwIn0-_w==", IdAppRequest.uri("mobileid", m200))
  }

  @Test
  fun onlyUrlSafeBase64IsAccepted() {
    for (ok in listOf("AAAA", "AAA=", "AA==", "a-_9")) assertTrue(ok, IdAppRequest.isM200(ok))
    for (bad in listOf("", "AAA", "AA+A", "AA/A", "AA%3D", "AA A", "AA\nA", "A===", "AAAA&x=1", "<script>"))
      assertFalse(bad, IdAppRequest.isM200(bad))
    assertThrows(IllegalArgumentException::class.java) { IdAppRequest.uri("mobileid", "AA%3D") }
  }
}
