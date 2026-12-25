#include <jni.h>
#include <string>

#include "dgb/ad_blocker.hpp"
#include "dgb/cookie_policy.hpp"
#include "dgb/storage_manager.hpp"

namespace {

dgb::AdBlocker& shared_blocker() {
  static dgb::AdBlocker instance;
  return instance;
}

std::string jstring_to_std(JNIEnv* env, jstring input) {
  if (!input) return {};
  const char* chars = env->GetStringUTFChars(input, nullptr);
  if (!chars) return {};
  std::string out(chars);
  env->ReleaseStringUTFChars(input, chars);
  return out;
}

}  // namespace

extern "C" {

JNIEXPORT jboolean JNICALL
Java_com_dgb_mobile_DgbGeckoBridge_nativeShouldBlockUrl(
    JNIEnv* env, jobject /*thiz*/, jstring url) {
  return shared_blocker().should_block_url(jstring_to_std(env, url)) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL
Java_com_dgb_mobile_DgbGeckoBridge_nativeIsSyncableCookieDomain(
    JNIEnv* env, jobject /*thiz*/, jstring domain) {
  return dgb::CookiePolicy::is_syncable_domain(jstring_to_std(env, domain))
             ? JNI_TRUE
             : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_com_dgb_mobile_DgbGeckoBridge_nativeClearHttpCache(
    JNIEnv* env, jobject /*thiz*/, jstring profile_path) {
  return static_cast<jlong>(
      dgb::StorageManager::clear_transient_caches(jstring_to_std(env, profile_path)));
}

}  // extern "C"
