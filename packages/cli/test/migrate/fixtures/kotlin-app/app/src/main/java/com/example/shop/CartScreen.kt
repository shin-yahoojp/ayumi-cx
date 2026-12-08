package com.example.shop

import android.os.Bundle

class CartScreen {
    fun show(count: Int) {
        Insight.get().track("Cart Viewed", mapOf("items" to count, "promo" to "spring"))
        Insight.get().track("Cart Emptied")
        Insight.get().setScreen("Cart")
    }
}
