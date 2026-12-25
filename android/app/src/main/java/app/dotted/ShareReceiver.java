package app.dotted;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** The share sheet calls this when an app was picked; that is the only sign it wasn't just dismissed. */
public final class ShareReceiver extends BroadcastReceiver {
    static final String TOKEN = "token";
    static volatile String chosen = "";

    @Override public void onReceive(Context context, Intent intent) {
        String token = intent.getStringExtra(TOKEN);
        if (token != null) chosen = token;
    }
}
