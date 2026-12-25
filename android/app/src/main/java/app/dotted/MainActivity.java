package app.dotted;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.DisplayCutout;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** The only screen: a WebView inside a frame that keeps it clear of the system bars and the keyboard. */
public final class MainActivity extends Activity {
    static final int PICK = 1;
    static final int SAVE = 2;
    static final int SHARE = 3;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    Incoming incoming;
    Outgoing outgoing;
    private Picker picker;
    private FrameLayout frame;
    private WebView web; // null once destroyed
    private boolean backPending;

    static String newToken() {
        return UUID.randomUUID().toString().replace("-", "");
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        incoming = new Incoming(this);
        outgoing = new Outgoing(this);
        picker = new Picker(this);

        frame = new FrameLayout(this);
        setContentView(frame);
        drawBehindBars();
        web = newWebView();
        setBarColor(getColor(R.color.canary)); // that of the page's first screen

        if (saved == null) {
            incoming.accept(getIntent());
        } else {
            incoming.restore(saved);
            outgoing.restore(saved);
        }
        background(outgoing::sweep);
        if (saved == null || web.restoreState(saved) == null) web.loadUrl(WebHost.HOME);

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"}) // only bundled pages ever load
    private WebView newWebView() {
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        WebView view = new WebView(this);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true); // IndexedDB comes along with it
        settings.setAllowFileAccess(false);
        settings.setGeolocationEnabled(false);
        // Text laid over a PDF has to be exactly the size the page asked for.
        settings.setTextZoom(100);
        settings.setMinimumFontSize(1);
        settings.setMinimumLogicalFontSize(1);
        view.setOverScrollMode(View.OVER_SCROLL_NEVER);
        view.setVerticalScrollBarEnabled(false);
        view.setHorizontalScrollBarEnabled(false);
        view.setBackgroundColor(Color.TRANSPARENT); // the frame's colour shows until the page has painted
        view.setWebViewClient(new WebHost(this));
        view.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> callback, FileChooserParams params) {
                return picker.show(callback, params);
            }
        });
        view.addJavascriptInterface(new Bridge(this), "DottedNative");
        frame.addView(view, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        return view;
    }

    void replaceWebView(WebView dead) {
        frame.removeView(dead);
        dead.destroy();
        if (dead != web) return;
        picker.answer(null);
        web = newWebView();
        web.loadUrl(WebHost.HOME);
    }

    // --- System bars, cutout and keyboard ---

    @SuppressWarnings("deprecation") // the older calls are for the older versions
    private void drawBehindBars() {
        Window window = getWindow();
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams attributes = window.getAttributes();
            attributes.layoutInDisplayCutoutMode = Build.VERSION.SDK_INT >= 30
                    ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                    : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(attributes);
        }
        if (Build.VERSION.SDK_INT >= 29) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }
        if (Build.VERSION.SDK_INT >= 30) window.setDecorFitsSystemWindows(false);
        frame.setOnApplyWindowInsetsListener((view, insets) -> pad(insets));
    }

    /** Shrinks the page to what is left over, then keeps the insets from it so they don't count twice. */
    @SuppressWarnings("deprecation")
    private WindowInsets pad(WindowInsets insets) {
        if (Build.VERSION.SDK_INT >= 30) {
            int types = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime();
            Insets in = insets.getInsets(types); // the largest of them on each side
            frame.setPadding(in.left, in.top, in.right, in.bottom);
            // Zeroes rather than CONSUMED: newer WebViews act on insets, and must hear that there are none.
            return new WindowInsets.Builder(insets).setInsets(types, Insets.NONE).setDisplayCutout(null).build();
        }
        int left = insets.getSystemWindowInsetLeft();
        int top = insets.getSystemWindowInsetTop();
        int right = insets.getSystemWindowInsetRight();
        int bottom = insets.getSystemWindowInsetBottom(); // the keyboard included, with adjustResize
        if (Build.VERSION.SDK_INT >= 28) {
            DisplayCutout cutout = insets.getDisplayCutout();
            if (cutout != null) {
                left = Math.max(left, cutout.getSafeInsetLeft());
                top = Math.max(top, cutout.getSafeInsetTop());
                right = Math.max(right, cutout.getSafeInsetRight());
                bottom = Math.max(bottom, cutout.getSafeInsetBottom());
                insets = insets.consumeDisplayCutout();
            }
        }
        frame.setPadding(left, top, right, bottom);
        return insets.consumeSystemWindowInsets();
    }

    void setBarColor(int color) {
        frame.setBackgroundColor(color);
        setBars(Names.isDark(color));
    }

    /** Dark bars get light icons. */
    @SuppressWarnings("deprecation")
    void setBars(boolean dark) {
        View decor = getWindow().getDecorView();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController bars = decor.getWindowInsetsController();
            int both = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            if (bars != null) bars.setSystemBarsAppearance(dark ? 0 : both, both);
        } else {
            int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
            if (!dark) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            decor.setSystemUiVisibility(flags);
        }
    }

    // --- Back ---

    @SuppressWarnings("deprecation") // still what Android 12 and older call
    @Override public void onBackPressed() {
        goBack();
    }

    /** The page may use it to close something; otherwise the app steps aside with its work intact. */
    private void goBack() {
        if (backPending) return;
        backPending = true;
        Runnable leave = () -> {
            if (backPending) moveTaskToBack(true);
            backPending = false;
        };
        main.postDelayed(leave, 1500); // a page that hangs must not trap anyone
        web.evaluateJavascript("(function(){try{return !!(window.dottedBack&&window.dottedBack())}"
                + "catch(e){return false}})()", handled -> {
            main.removeCallbacks(leave);
            if ("true".equals(handled)) backPending = false;
            else leave.run();
        });
    }

    // --- Coming and going ---

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        incoming.accept(intent);
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        if (request == PICK) picker.onResult(result, data);
        else if (request == SAVE) outgoing.onSaveResult(result, data);
        else if (request == SHARE) outgoing.onShareResult();
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
        incoming.save(out);
        outgoing.save(out);
    }

    @Override protected void onDestroy() {
        picker.answer(null);
        WebView old = web;
        web = null;
        frame.removeView(old);
        old.destroy();
        worker.shutdown(); // a copy that is under way still finishes
        super.onDestroy();
    }

    // --- Helpers for the other classes, from any thread ---

    /** Fires an event in the page; the argument is a JavaScript expression. */
    void dispatch(String event) {
        runOnUiThread(() -> {
            if (web != null) web.evaluateJavascript("window.dispatchEvent(" + event + ")", null);
        });
    }

    void background(Runnable work) {
        worker.execute(work);
    }

    void later(long millis, Runnable work) {
        main.postDelayed(work, millis);
    }

    void toast(int text) {
        runOnUiThread(() -> Toast.makeText(getApplicationContext(), text, Toast.LENGTH_LONG).show());
    }

    void tick() {
        frame.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
    }
}
