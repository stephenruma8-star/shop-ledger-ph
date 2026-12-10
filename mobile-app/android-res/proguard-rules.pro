# Shop Ledger PH - R8 keep rules.
# Capacitor resolves plugins and JS bridges by class name at runtime, and the
# ML Kit / SQLCipher layers use reflection + manifest services, so keep those
# trees intact. Resource shrinking still trims unused resources.

-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,LineNumberTable

# Capacitor core + official/community plugins
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.** { *; }
-keep class com.getcapacitor.community.** { *; }
-keep class com.epicshaggy.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod public *;
}

# Project plugins
-keep class shop.** { *; }

# Libraries that rely on reflection / manifest entries
-keep class androidx.** { *; }
-keep class com.google.** { *; }
-keep class com.google.firebase.** { *; }
-keep class net.sqlcipher.** { *; }
-keep class net.zetetic.** { *; }
-keep class org.json.** { *; }

-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn com.google.**
-dontwarn org.apache.**
-dontwarn net.sqlcipher.**