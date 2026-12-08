package com.example.shop;

import java.util.Map;

public class Wishlist {
    void add(String sku) {
        insight.track("Wish Added", Map.of("sku", sku, "rank", 1));
    }
}
