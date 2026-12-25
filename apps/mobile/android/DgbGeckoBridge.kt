// Android Native Bridge: Self-packaged Mozilla GeckoView + C++20 core-cpp JNI ad-blocker
// Provides isolated game storage directory, ad blocking, shell stripping, and cookie sync.

package com.dgb.mobile

import android.content.Context
import java.io.File
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoRuntimeSettings
import org.mozilla.geckoview.GeckoSession

class DgbGeckoBridge(private val context: Context) {

  companion object {
    init {
      System.loadLibrary("dgb_mobile_core")
    }
  }

  // Native JNI methods backed directly by packages/core-cpp (dgb_core_static)
  private external fun nativeShouldBlockUrl(url: String): Boolean
  private external fun nativeIsSyncableCookieDomain(domain: String): Boolean
  private external fun nativeClearHttpCache(profilePath: String): Long

  private var runtime: GeckoRuntime? = null

  /**
   * Creates an isolated GeckoRuntime storing IndexedDB game assets in a dedicated
   * non-cache app directory so OS cache-clearing never wipes downloaded game data.
   */
  fun ensureRuntime(profileName: String = "dmm-shared"): GeckoRuntime {
    runtime?.let { return it }

    val profileDir = File(context.filesDir, "dgb_profiles/$profileName").apply {
      mkdirs()
    }

    val settings = GeckoRuntimeSettings.Builder()
      .arguments(arrayOf("--profile", profileDir.absolutePath))
      .javaScriptEnabled(true)
      .consoleOutput(false)
      .build()

    return GeckoRuntime.create(context, settings).also { runtime = it }
  }

  /**
   * Creates a GeckoSession wired to our C++20 AdBlocker via NavigationDelegate.
   */
  fun createGameSession(userAgent: String): GeckoSession {
    val session = GeckoSession()
    session.settings.userAgentOverride = userAgent

    session.navigationDelegate = object : GeckoSession.NavigationDelegate {
      override fun onLoadRequest(
        session: GeckoSession,
        request: GeckoSession.NavigationDelegate.LoadRequest
      ): GeckoResult<AllowOrDeny> {
        return if (nativeShouldBlockUrl(request.uri)) {
          GeckoResult.fromValue(AllowOrDeny.DENY)
        } else {
          GeckoResult.fromValue(AllowOrDeny.ALLOW)
        }
      }
    }

    session.open(ensureRuntime())
    return session
  }

  fun isSyncableDomain(domain: String): Boolean = nativeIsSyncableCookieDomain(domain)

  fun clearTransientCache(profileName: String): Long {
    val profileDir = File(context.filesDir, "dgb_profiles/$profileName")
    return nativeClearHttpCache(profileDir.absolutePath)
  }
}
