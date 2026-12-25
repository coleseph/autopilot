// T-911 R3: the T-901 device key. A P-256 key in the Android Keystore, in StrongBox where the
// device has one and in the TEE otherwise, usable only to sign and only while the device is
// unlocked. It is never exported; only the
// public point and signatures cross to JavaScript. The module reports where the key lives.
package com.autopilotjobs.devicekey

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

private const val KEYSTORE = "AndroidKeyStore"
private const val ALIAS = "autopilot.device-key.v1"
private const val B64 = Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING

class DeviceKeyException(what: String) : CodedException("device key: $what")

class DeviceKeyModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DeviceKey")

    AsyncFunction("create") { create() }

    AsyncFunction("sign") { data: String -> sign(data) }

    AsyncFunction("remove") { remove() }
  }

  private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

  private fun spec(strongBox: Boolean): KeyGenParameterSpec {
    val builder = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
      .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
      .setDigests(KeyProperties.DIGEST_SHA256)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      // Like iOS WhenUnlockedThisDeviceOnly: the key signs only while the device is unlocked.
      // A device that refuses this fails key creation; the flag is never dropped.
      builder.setUnlockedDeviceRequired(true)
      if (strongBox) builder.setIsStrongBoxBacked(true)
    }
    return builder.build()
  }

  private fun create(): Map<String, String> {
    remove()
    val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE)
    val pair = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      try {
        generator.initialize(spec(strongBox = true))
        generator.generateKeyPair()
      } catch (e: StrongBoxUnavailableException) {
        generator.initialize(spec(strongBox = false))
        generator.generateKeyPair()
      }
    } else {
      generator.initialize(spec(strongBox = false))
      generator.generateKeyPair()
    }
    val pub = pair.public as? ECPublicKey ?: throw DeviceKeyException("create")
    val point = byteArrayOf(0x04) + fixed32(pub.w.affineX) + fixed32(pub.w.affineY)
    return mapOf("point" to Base64.encodeToString(point, B64), "level" to level(pair.private))
  }

  private fun sign(data: String): String {
    val message = try {
      Base64.decode(data, B64)
    } catch (e: IllegalArgumentException) {
      throw DeviceKeyException("input")
    }
    val key = keyStore().getKey(ALIAS, null) as? PrivateKey ?: throw DeviceKeyException("missing")
    val signature = Signature.getInstance("SHA256withECDSA").run {
      initSign(key)
      update(message)
      sign()
    }
    return Base64.encodeToString(signature, B64)
  }

  private fun remove() {
    val store = keyStore()
    if (store.containsAlias(ALIAS)) store.deleteEntry(ALIAS)
  }

  /** Where the private key lives: StrongBox, the TEE, or (never expected) software. */
  private fun level(key: PrivateKey): String {
    val info = KeyFactory.getInstance(key.algorithm, KEYSTORE).getKeySpec(key, KeyInfo::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      return when (info.securityLevel) {
        KeyProperties.SECURITY_LEVEL_STRONGBOX -> "strongBox"
        KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT -> "tee"
        else -> "software"
      }
    }
    @Suppress("DEPRECATION")
    return if (info.isInsideSecureHardware) "tee" else "software"
  }

  /** A coordinate as exactly 32 big-endian bytes (BigInteger may add a sign byte or drop zeros). */
  private fun fixed32(n: BigInteger): ByteArray {
    val raw = n.toByteArray()
    return when {
      raw.size == 32 -> raw
      raw.size > 32 -> raw.copyOfRange(raw.size - 32, raw.size)
      else -> ByteArray(32 - raw.size) + raw
    }
  }
}
