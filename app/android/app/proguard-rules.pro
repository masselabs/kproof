# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Add any project specific keep options here:

# R8 runs on release builds. These are found by name at run time, which R8
# cannot see:
# - the app's own native modules (React Native resolves them by class name);
-keep class com.masselabs.kproof.** { *; }
# - the prover's bindings (registered by name; its library ships an empty rules file);
-keep class com.moproffi.** { *; }
# - VisionCamera, reached from C++ through JNI by name;
-keep class com.mrousavy.camera.** { *; }
# - the keychain library's storage classes.
-keep class com.oblador.keychain.** { *; }
# The WebView bridge's @JavascriptInterface methods are kept by
# proguard-android-optimize.txt itself.
