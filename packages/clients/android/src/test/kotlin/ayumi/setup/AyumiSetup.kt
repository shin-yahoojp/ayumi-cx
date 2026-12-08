package ayumi.setup

import ayumi.*
import android.app.Application

object AyumiSetup {
  fun start(application: Application) {
    Ayumi.start(
      application,
      AyumiConfig(endpoint = "https://ayumi.example.com", clientKey = "ck_android_0123456789abcdef0123456789abcdef"),
    )
  }
}
