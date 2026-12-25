package app.dotted;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetFileDescriptor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.DocumentsContract;
import android.util.Base64;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * Files the page writes, piece by piece, and then saves or shares. Each lives alone in
 * cache/out/{token}/, so the token is all that is needed to pick up again after a restart.
 */
final class Outgoing {
    private static final String STATE = "saving";
    private static final long KEEP_MILLIS = 60 * 60 * 1000;

    private final MainActivity app;
    private final Context context;
    private final Map<String, FileOutputStream> open = new HashMap<>();
    private volatile String saving; // the token the "save as" screen is up for
    private String sharing;         // the token the share sheet is up for
    private boolean pageForgot;     // the page that asked for the save died with the process

    Outgoing(MainActivity app) {
        this.app = app;
        this.context = app.getApplicationContext();
    }

    // --- Called by the page, on the bridge's own thread ---

    synchronized String begin(String name) {
        sweep();
        String token = MainActivity.newToken();
        File dir = FilesProvider.folder(context, FilesProvider.OUT, token);
        try {
            if (!dir.mkdirs()) throw new IOException("mkdirs");
            open.put(token, new FileOutputStream(new File(dir, Names.clean(name))));
            return token;
        } catch (IOException e) {
            remove(dir);
            return "";
        }
    }

    synchronized void write(String token, String base64) {
        FileOutputStream out = open.get(token);
        if (out == null) return;
        try {
            out.write(Base64.decode(base64, Base64.DEFAULT));
        } catch (IOException | RuntimeException e) { // disk full, or not base64
            abandon(token, out);
        }
    }

    synchronized void end(String token, String action) {
        FileOutputStream out = open.remove(token);
        if (out == null) {
            report(token, "failed", context.getString(R.string.cannot_write));
            return;
        }
        try {
            out.close();
        } catch (IOException e) {
            abandon(token, out);
            report(token, "failed", context.getString(R.string.cannot_write));
            return;
        }
        app.runOnUiThread(() -> {
            if ("save".equals(action)) save(token);
            else if ("share".equals(action)) share(token);
            else fail(token, "Unknown action");
        });
    }

    private void abandon(String token, FileOutputStream out) {
        open.remove(token);
        try {
            out.close();
        } catch (IOException e) {
            // It is being thrown away.
        }
        remove(token);
    }

    // --- Main thread ---

    private void save(String token) {
        File file = file(token);
        if (saving != null || file == null) {
            fail(token, context.getString(R.string.cannot_write));
            return;
        }
        saving = token;
        try {
            app.startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(Names.mime(file.getName()))
                    .putExtra(Intent.EXTRA_TITLE, file.getName()), MainActivity.SAVE);
        } catch (ActivityNotFoundException e) {
            saving = null;
            fail(token, context.getString(R.string.no_app));
        }
    }

    void onSaveResult(int result, Intent data) {
        String token = saving;
        saving = null;
        if (token == null) return;
        Uri target = result == Activity.RESULT_OK && data != null ? data.getData() : null;
        if (target == null) {
            remove(token);
            report(token, "cancelled", null);
            return;
        }
        boolean tell = pageForgot;
        pageForgot = false;
        app.background(() -> {
            File file = file(token);
            boolean isNew = length(target) == 0;
            try {
                if (file == null) throw new IOException("The copy is gone");
                copy(file, target);
                report(token, "saved", null);
                if (tell) app.toast(R.string.saved);
            } catch (IOException | RuntimeException e) {
                if (isNew) discard(target); // don't leave an empty file behind, but never delete an older one
                report(token, "failed", context.getString(R.string.cannot_write));
                if (tell) app.toast(R.string.cannot_write);
            } finally {
                remove(token);
            }
        });
    }

    private void share(String token) {
        File file = file(token);
        if (sharing != null || file == null) {
            fail(token, context.getString(R.string.cannot_write));
            return;
        }
        Uri uri = FilesProvider.uri(FilesProvider.OUT, token, file.getName());
        Intent send = new Intent(Intent.ACTION_SEND)
                .setType(Names.mime(file.getName()))
                .putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        send.setClipData(ClipData.newRawUri(file.getName(), uri)); // this is what carries the grant
        PendingIntent picked = PendingIntent.getBroadcast(context, 0,
                new Intent(context, ShareReceiver.class).putExtra(ShareReceiver.TOKEN, token),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        sharing = token;
        try {
            app.startActivityForResult(Intent.createChooser(send, null, picked.getIntentSender()), MainActivity.SHARE);
        } catch (ActivityNotFoundException e) {
            sharing = null;
            fail(token, context.getString(R.string.no_app));
        }
    }

    void onShareResult() {
        String token = sharing;
        sharing = null;
        if (token == null) return;
        // The sheet's result says nothing; the broadcast does, and may be a moment behind.
        app.later(500, () -> report(token, token.equals(ShareReceiver.chosen) ? "shared" : "cancelled", null));
        // The file stays for the app that got it; sweep() takes it away later.
    }

    void save(Bundle out) {
        if (saving != null) out.putString(STATE, saving);
    }

    void restore(Bundle saved) {
        saving = saved.getString(STATE);
        pageForgot = saving != null;
    }

    // --- Files ---

    /** The one file belonging to a token, or null. */
    private File file(String token) {
        if (!Names.isToken(token)) return null;
        File[] files = FilesProvider.folder(context, FilesProvider.OUT, token).listFiles();
        return files != null && files.length == 1 ? files[0] : null;
    }

    private void copy(File from, Uri to) throws IOException {
        ContentResolver resolver = context.getContentResolver();
        OutputStream target;
        try {
            target = resolver.openOutputStream(to, "wt"); // truncates; plain "w" need not
        } catch (IOException | RuntimeException e) {
            target = resolver.openOutputStream(to, "w");
        }
        if (target == null) throw new IOException("The provider gave no stream");
        try (InputStream in = new FileInputStream(from); OutputStream out = target) {
            byte[] buffer = new byte[64 * 1024];
            for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
        }
    }

    private long length(Uri uri) {
        try (AssetFileDescriptor f = context.getContentResolver().openAssetFileDescriptor(uri, "r")) {
            return f == null ? -1 : f.getLength();
        } catch (IOException | RuntimeException e) {
            return -1;
        }
    }

    private void discard(Uri uri) {
        try {
            DocumentsContract.deleteDocument(context.getContentResolver(), uri);
        } catch (IOException | RuntimeException e) {
            // The provider doesn't do deletes.
        }
    }

    private void remove(String token) {
        if (Names.isToken(token)) remove(FilesProvider.folder(context, FilesProvider.OUT, token));
    }

    private static void remove(File file) {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) remove(child);
        file.delete();
    }

    /** Clears what earlier shares, photos and crashes left in the cache. */
    synchronized void sweep() {
        long old = System.currentTimeMillis() - KEEP_MILLIS;
        for (String kind : new String[] {FilesProvider.OUT, FilesProvider.PHOTO}) {
            File[] dirs = new File(context.getCacheDir(), kind).listFiles();
            if (dirs == null) continue;
            for (File dir : dirs) {
                String token = dir.getName();
                if (dir.lastModified() < old && !open.containsKey(token) && !token.equals(saving)) remove(dir);
            }
        }
    }

    private void fail(String token, String message) {
        remove(token);
        report(token, "failed", message);
    }

    private void report(String token, String status, String message) {
        try {
            JSONObject detail = new JSONObject().put("token", token).put("status", status).putOpt("message", message);
            app.dispatch("new CustomEvent('dotted-file-result',{detail:" + detail + "})");
        } catch (JSONException e) {
            throw new IllegalStateException(e); // only for non-finite numbers, and there are none
        }
    }
}
