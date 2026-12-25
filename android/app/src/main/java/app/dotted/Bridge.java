package app.dotted;

import android.content.pm.PackageManager;
import android.webkit.JavascriptInterface;

/** window.DottedNative. Every method here is called on a background thread; see README.md for the contract. */
final class Bridge {
    private final MainActivity app;

    Bridge(MainActivity app) {
        this.app = app;
    }

    @JavascriptInterface public String version() {
        try {
            return app.getPackageManager().getPackageInfo(app.getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException e) {
            return "";
        }
    }

    @JavascriptInterface public String takeIncoming() {
        return app.incoming.take();
    }

    @JavascriptInterface public String beginFile(String name) {
        return app.outgoing.begin(name);
    }

    @JavascriptInterface public void writeChunk(String token, String base64) {
        app.outgoing.write(token, base64);
    }

    @JavascriptInterface public void endFile(String token, String action) {
        app.outgoing.end(token, action);
    }

    @JavascriptInterface public void setBars(boolean dark) {
        app.runOnUiThread(() -> app.setBars(dark));
    }

    @JavascriptInterface public void setBarColor(String hex) {
        Integer color = Names.color(hex);
        if (color != null) app.runOnUiThread(() -> app.setBarColor(color));
    }

    @JavascriptInterface public void haptic() {
        app.runOnUiThread(app::tick);
    }
}
