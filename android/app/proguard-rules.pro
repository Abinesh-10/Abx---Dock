# The WebView calls these by name through addJavascriptInterface.
-keepclassmembers class com.abxdock.app.Bridge {
    @android.webkit.JavascriptInterface <methods>;
}
