package com.masselabs.kproof.nativebridge

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AppIntegrityCoreTest {
  private class FakeStore(
    var strongBoxDeclared: Boolean = true,
    var strongBoxFails: Boolean = false,
    var teeFails: Boolean = false,
    var chainOut: List<ByteArray> = listOf(byteArrayOf(1, 2), byteArrayOf(3), byteArrayOf(4, 5, 6)),
    var chainFails: Boolean = false,
    var deleteFails: Boolean = false,
  ) : AttestedKeyStore {
    val generated = mutableListOf<Pair<String, Boolean>>()
    val challenges = mutableListOf<ByteArray>()
    val deleted = mutableListOf<String>()
    val live = mutableSetOf<String>()

    override fun hasStrongBox() = strongBoxDeclared

    override fun generate(alias: String, challenge: ByteArray, strongBox: Boolean) {
      generated += alias to strongBox
      challenges += challenge.copyOf()
      if (strongBox && strongBoxFails) throw IllegalStateException("secure element refused")
      if (!strongBox && teeFails) throw IllegalStateException("key store refused")
      live += alias
    }

    override fun chain(alias: String): List<ByteArray> {
      if (chainFails) throw IllegalStateException("no chain")
      return chainOut
    }

    override fun delete(alias: String) {
      deleted += alias
      if (deleteFails) throw IllegalStateException("delete refused")
      live -= alias
    }
  }

  private val challenge = ByteArray(32) { it.toByte() }

  @Test
  fun secureElementFirstAndTheChainIsPassedThroughLeafFirst() {
    val store = FakeStore()
    val out = AppIntegrityCore(store) { "a1" }.attestedChain(challenge)
    assertEquals(listOf("a1" to true), store.generated)
    assertArrayEquals(challenge, store.challenges.single())
    assertTrue(out.strongBox)
    assertEquals(3, out.chain.size)
    for (i in out.chain.indices) assertSame(store.chainOut[i], out.chain[i])
    assertEquals(listOf("a1"), store.deleted)
    assertTrue(store.live.isEmpty())
  }

  @Test
  fun noSecureElementGoesStraightToTheTrustedEnvironment() {
    val store = FakeStore(strongBoxDeclared = false)
    val out = AppIntegrityCore(store) { "a1" }.attestedChain(challenge)
    assertEquals(listOf("a1" to false), store.generated)
    assertFalse(out.strongBox)
    assertTrue(store.live.isEmpty())
  }

  @Test
  fun aSecureElementThatRefusesFallsBackOnce() {
    val store = FakeStore(strongBoxFails = true)
    val out = AppIntegrityCore(store) { "a1" }.attestedChain(challenge)
    assertEquals(listOf("a1" to true, "a1" to false), store.generated)
    assertFalse(out.strongBox)
    assertTrue(store.live.isEmpty())
  }

  @Test
  fun theKeyIsDeletedWhenGenerationFails() {
    val store = FakeStore(strongBoxFails = true, teeFails = true)
    assertThrows(IllegalStateException::class.java) { AppIntegrityCore(store) { "a1" }.attestedChain(challenge) }
    assertEquals("a1", store.deleted.last())
    assertTrue(store.live.isEmpty())
  }

  @Test
  fun theKeyIsDeletedWhenTheChainCannotBeRead() {
    val store = FakeStore(chainFails = true)
    assertThrows(IllegalStateException::class.java) { AppIntegrityCore(store) { "a1" }.attestedChain(challenge) }
    assertEquals(listOf("a1"), store.deleted)
    assertTrue(store.live.isEmpty())
  }

  @Test
  fun aSingleCertificateOrAnEmptyOneIsNotAChain() {
    for (bad in listOf(listOf(byteArrayOf(1)), emptyList(), listOf(byteArrayOf(1), ByteArray(0)))) {
      val store = FakeStore(chainOut = bad)
      assertThrows(IllegalStateException::class.java) { AppIntegrityCore(store) { "a1" }.attestedChain(challenge) }
      assertTrue(store.live.isEmpty())
    }
  }

  @Test
  fun aKeyThatCannotBeDeletedIsAFailure() {
    val store = FakeStore(deleteFails = true)
    val e = assertThrows(IllegalStateException::class.java) { AppIntegrityCore(store) { "a1" }.attestedChain(challenge) }
    assertEquals("the attested key could not be deleted", e.message)
  }

  @Test
  fun anEarlierFailureIsNotHiddenByAFailedDelete() {
    val store = FakeStore(chainFails = true, deleteFails = true)
    val e = assertThrows(IllegalStateException::class.java) { AppIntegrityCore(store) { "a1" }.attestedChain(challenge) }
    assertEquals("no chain", e.message)
  }

  @Test
  fun theChallengeMustBe32Bytes() {
    for (size in listOf(0, 1, 31, 33, 64)) {
      val store = FakeStore()
      assertThrows(IllegalArgumentException::class.java) { AppIntegrityCore(store) { "a1" }.attestedChain(ByteArray(size)) }
      assertTrue(store.generated.isEmpty())
    }
  }

  @Test
  fun everyImportGetsItsOwnAlias() {
    val store = FakeStore()
    val core = AppIntegrityCore(store)
    core.attestedChain(challenge)
    core.attestedChain(challenge)
    assertEquals(2, store.generated.map { it.first }.toSet().size)
    assertTrue(store.live.isEmpty())
  }
}
