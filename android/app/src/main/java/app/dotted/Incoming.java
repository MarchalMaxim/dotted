package app.dotted;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Parcelable;
import android.os.Process;
import android.provider.OpenableColumns;
import android.system.ErrnoException;
import android.system.Os;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.LinkedHashMap;
import java.util.Map;

/** Files handed over by "Open with" and "Share to", waiting for the page to fetch them. */
final class Incoming {
    private static final String STATE = "incoming";
    private static final int KEEP = 4;

    private final MainActivity app;
    private final Context context;
    private final Map<String, Uri> uris = new LinkedHashMap<>();
    private Uri arriving;
    private Uri waiting;
    private String waitingJson = "";

    Incoming(MainActivity app) {
        this.app = app;
        this.context = app.getApplicationContext();
    }

    /** Main thread. Looks the name up in the background, since a cloud provider may be slow to answer. */
    void accept(Intent intent) {
        Uri uri = fileIn(intent);
        if (uri != null) accept(uri);
    }

    private void accept(Uri uri) {
        synchronized (this) {
            arriving = uri;
        }
        app.background(() -> {
            String id = MainActivity.newToken();
            String json;
            try {
                json = new JSONObject().put("id", id).put("name", Names.clean(nameOf(uri))).toString();
            } catch (JSONException e) {
                return;
            }
            synchronized (this) {
                if (!uri.equals(arriving)) return; // a newer file came in meanwhile
                arriving = null;
                uris.put(id, uri);
                if (uris.size() > KEEP) uris.remove(uris.keySet().iterator().next());
                waiting = uri;
                waitingJson = json;
            }
            app.dispatch("new Event('dotted-incoming')");
        });
    }

    @SuppressWarnings("deprecation") // the replacement needs Android 13
    private static Uri fileIn(Intent intent) {
        // Reopened from the recents list: the old intent comes again, but its file was dealt with long ago.
        if (intent == null || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return null;
        try {
            if (Intent.ACTION_VIEW.equals(intent.getAction())) return intent.getData();
            if (!Intent.ACTION_SEND.equals(intent.getAction())) return null;
            Parcelable stream = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (stream instanceof Uri) return (Uri) stream;
            ClipData clip = intent.getClipData();
            return clip != null && clip.getItemCount() > 0 ? clip.getItemAt(0).getUri() : null;
        } catch (RuntimeException e) { // extras another app packed badly
            return null;
        }
    }

    /** The page's side: JSON for the waiting file, once, or "". */
    synchronized String take() {
        String json = waitingJson;
        waitingJson = "";
        waiting = null;
        return json;
    }

    synchronized void save(Bundle out) {
        Uri pending = arriving != null ? arriving : waiting;
        if (pending != null) out.putString(STATE, pending.toString());
    }

    void restore(Bundle saved) {
        String uri = saved.getString(STATE);
        if (uri != null) accept(Uri.parse(uri));
    }

    /** Any thread. The bytes, or null after telling the user it didn't work. */
    InputStream open(String id) {
        Uri uri;
        synchronized (this) {
            uri = uris.get(id);
        }
        if (uri == null) return null;
        try {
            InputStream in = open(uri);
            if (in != null) return in;
        } catch (IOException | RuntimeException e) {
            // Gone, not permitted, or the app that sent it broke.
        }
        app.toast(R.string.cannot_open);
        return null;
    }

    private InputStream open(Uri uri) throws IOException {
        if (ContentResolver.SCHEME_FILE.equals(uri.getScheme())) {
            FileInputStream in = new FileInputStream(uri.getPath());
            try {
                // Another app must not be able to point us at our own private files.
                if (Os.fstat(in.getFD()).st_uid != Process.myUid()) return in;
            } catch (ErrnoException e) {
                // Treated like a refusal.
            }
            in.close();
            return null;
        }
        if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())
                || FilesProvider.AUTHORITY.equals(uri.getAuthority())) return null;
        return context.getContentResolver().openInputStream(uri);
    }

    private String nameOf(Uri uri) {
        if (ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) {
            String[] columns = {OpenableColumns.DISPLAY_NAME};
            try (Cursor c = context.getContentResolver().query(uri, columns, null, null, null)) {
                if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0);
            } catch (RuntimeException e) {
                // Fall back to the address.
            }
        }
        return uri.getLastPathSegment();
    }
}
