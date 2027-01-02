package dev.opencockpit.sessioncookies

import android.webkit.CookieManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SessionCookiesModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SessionCookies")

    AsyncFunction("clear") { url: String ->
      val cookies = CookieManager.getInstance()
      cookies.getCookie(url).orEmpty().split(";").map { it.substringBefore("=").trim() }.filter { it.isNotEmpty() }
        .forEach { cookies.setCookie(url, "$it=; Path=/; Max-Age=0") }
      cookies.flush()
    }
  }
}
