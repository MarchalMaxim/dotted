package app.dotted;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.util.List;

/**
 * Lends single files out of the cache to other apps: a PDF being shared, or an empty photo for the
 * camera to fill. Not exported, so each file is reachable only through a grant the app itself gives.
 * URIs are content://app.dotted.files/{out|photo}/{token}/{name}.
 */
public final class FilesProvider extends ContentProvider {
    static final String AUTHORITY = "app.dotted.files";
    static final String OUT = "out";
    static final String PHOTO = "photo";

    static File folder(Context context, String kind, String token) {
        return new File(new File(context.getCacheDir(), kind), token);
    }

    static Uri uri(String kind, String token, String name) {
        return new Uri.Builder().scheme("content").authority(AUTHORITY)
                .appendPath(kind).appendPath(token).appendPath(name).build();
    }

    private File file(Uri uri) throws FileNotFoundException {
        List<String> p = uri.getPathSegments();
        if (p.size() == 3 && (p.get(0).equals(OUT) || p.get(0).equals(PHOTO))
                && Names.isToken(p.get(1)) && Names.clean(p.get(2)).equals(p.get(2))) {
            File f = new File(folder(getContext(), p.get(0), p.get(1)), p.get(2));
            if (f.isFile()) return f;
        }
        throw new FileNotFoundException("No such file");
    }

    @Override public boolean onCreate() {
        return true;
    }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File f = file(uri);
        if (!mode.equals("r") && !uri.getPathSegments().get(0).equals(PHOTO)) {
            throw new FileNotFoundException("Read only");
        }
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.parseMode(mode));
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
        String[] columns = projection != null ? projection
                : new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        MatrixCursor cursor = new MatrixCursor(columns, 1);
        try {
            File f = file(uri);
            Object[] row = new Object[columns.length];
            for (int i = 0; i < columns.length; i++) {
                if (OpenableColumns.DISPLAY_NAME.equals(columns[i])) row[i] = f.getName();
                else if (OpenableColumns.SIZE.equals(columns[i])) row[i] = f.length();
            }
            cursor.addRow(row);
        } catch (FileNotFoundException e) {
            // An empty cursor is how "not there" is said here.
        }
        return cursor;
    }

    @Override public String getType(Uri uri) {
        String name = uri.getLastPathSegment();
        return Names.mime(name == null ? "" : name);
    }

    @Override public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException();
    }

    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) {
        throw new UnsupportedOperationException();
    }

    @Override public int delete(Uri uri, String selection, String[] args) {
        throw new UnsupportedOperationException();
    }
}
