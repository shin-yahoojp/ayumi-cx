import 'package:flutter/material.dart';

void onLike(String postId) {
  counter.logEvent('Post Liked', {'post': postId, 'reactions': 1});
  counter.logEvent('Feed Refreshed');
  counter.setUserProperties({'theme': 'dark'});
}
