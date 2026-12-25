package app.dotted;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Parcelable;
import android.provider.MediaStore;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;

import java.io.File;
import java.io.IOException;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;

/** Answers the page's file inputs with the system's own pickers, which need no permission. */
final class Picker {
    private final MainActivity app;
    private ValueCallback<Uri[]> asking;
    private File photo;
    private Uri photoUri;

    Picker(MainActivity app) {
        this.app = app;
    }

    boolean show(ValueCallback<Uri[]> callback, WebChromeClient.FileChooserParams params) {
        answer(null); // an input left without an answer never opens again
        asking = callback;
        photo = null;
        photoUri = null;

        Set<String> types = mimeTypes(params.getAcceptTypes());
        boolean images = !types.isEmpty();
        for (String type : types) images &= type.startsWith("image/");

        // Documents come from the file browser, pictures from the gallery apps.
        Intent pick = new Intent(images ? Intent.ACTION_GET_CONTENT : Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(types.size() == 1 ? types.iterator().next() : images ? "image/*" : "*/*")
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE,
                        params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE);
        if (types.size() > 1) pick.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));

        Intent camera = images ? camera() : null;
        Intent show = pick;
        if (camera != null) {
            show = params.isCaptureEnabled() ? camera : Intent.createChooser(pick, null)
                    .putExtra(Intent.EXTRA_INITIAL_INTENTS, new Parcelable[] {camera});
        }
        try {
            app.startActivityForResult(show, MainActivity.PICK);
        } catch (ActivityNotFoundException e) {
            answer(null);
            app.toast(R.string.no_app);
        }
        return true;
    }

    void onResult(int result, Intent data) {
        if (result != Activity.RESULT_OK) {
            answer(null);
            return;
        }
        ClipData clip = data == null ? null : data.getClipData();
        if (clip != null && clip.getItemCount() > 0 && !Objects.equals(clip.getItemAt(0).getUri(), photoUri)) {
            Uri[] uris = new Uri[clip.getItemCount()];
            for (int i = 0; i < uris.length; i++) uris[i] = clip.getItemAt(i).getUri();
            answer(uris);
        } else if (data != null && data.getData() != null) {
            answer(new Uri[] {data.getData()});
        } else {
            answer(photo != null && photo.length() > 0 ? new Uri[] {photoUri} : null);
        }
    }

    void answer(Uri[] uris) {
        ValueCallback<Uri[]> callback = asking;
        asking = null;
        if (callback != null) callback.onReceiveValue(uris);
    }

    /** The camera app writes into a file of ours, so the app itself needs no camera permission. */
    private Intent camera() {
        String token = MainActivity.newToken();
        File dir = FilesProvider.folder(app, FilesProvider.PHOTO, token);
        photo = new File(dir, "photo.jpg");
        photoUri = FilesProvider.uri(FilesProvider.PHOTO, token, photo.getName());
        try {
            if (!dir.mkdirs() || !photo.createNewFile()) return null;
        } catch (IOException e) {
            return null;
        }
        Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                .putExtra(MediaStore.EXTRA_OUTPUT, photoUri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        camera.setClipData(ClipData.newRawUri(null, photoUri));
        return camera;
    }

    /** An accept attribute holds MIME types and extensions, sometimes still joined by commas. */
    private static Set<String> mimeTypes(String[] accept) {
        Set<String> types = new LinkedHashSet<>();
        if (accept == null) return types;
        for (String entry : accept) {
            for (String raw : entry.split(",")) {
                String type = raw.trim().toLowerCase(Locale.ROOT);
                if (type.startsWith(".")) type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.substring(1));
                if (type != null && type.indexOf('/') > 0) types.add(type);
            }
        }
        return types;
    }
}
