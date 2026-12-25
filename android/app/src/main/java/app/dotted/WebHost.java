package app.dotted;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/** Answers every request of the page from the app's assets. */
final class WebHost extends WebViewClient {
    static final String HOST = "dotted.local";
    static final String HOME = "https://" + HOST + "/";
    static final String INCOMING = "/__incoming/";

    private final MainActivity app;

    WebHost(MainActivity app) {
        this.app = app;
    }

    static boolean isLocal(Uri uri) {
        return "https".equals(uri.getScheme()) && HOST.equals(uri.getAuthority());
    }

    /** Called on a background thread. */
    @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri uri = request.getUrl();
        String scheme = uri.getScheme();
        if ("data".equals(scheme) || "blob".equals(scheme)) return null; // the page's own, in memory
        if (!isLocal(uri)) return nothing(403, "Forbidden");

        String path = uri.getPath();
        if (path != null && path.startsWith(INCOMING)) {
            InputStream in = app.incoming.open(path.substring(INCOMING.length()));
            return in == null ? nothing(404, "Not Found") : answer(200, "OK", "application/pdf", in);
        }
        String asset = Names.asset(path);
        if (asset == null) return nothing(404, "Not Found");
        try {
            return answer(200, "OK", Names.mime(asset), app.getAssets().open(asset));
        } catch (IOException e) {
            return nothing(404, "Not Found");
        }
    }

    private static WebResourceResponse nothing(int status, String reason) {
        return answer(status, reason, "text/plain", new ByteArrayInputStream(new byte[0]));
    }

    private static WebResourceResponse answer(int status, String reason, String mime, InputStream body) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store"); // it is already on the device, and updates must show
        headers.put("X-Content-Type-Options", "nosniff");
        return new WebResourceResponse(mime, Names.isText(mime) ? "utf-8" : null, status, reason, headers, body);
    }

    @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri uri = request.getUrl();
        if (isLocal(uri)) return false;
        String scheme = uri.getScheme();
        if (request.isForMainFrame() && ("https".equals(scheme) || "http".equals(scheme))) {
            try {
                app.startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE));
            } catch (ActivityNotFoundException | SecurityException e) {
                app.toast(R.string.no_app);
            }
        }
        return true;
    }

    /** Android may reclaim the page's process in the background; without this the whole app would go with it. */
    @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        app.replaceWebView(view);
        return true;
    }
}
