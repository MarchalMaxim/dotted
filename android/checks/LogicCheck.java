package app.dotted;

import android.content.ContentProvider;
import android.content.Context;
import android.content.ContextWrapper;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

/** Checks for the parts that decide which file is touched. Runs on an ordinary JVM against the framework classes. */
public final class LogicCheck {
    private static int count;

    public static void main(String[] args) throws Exception {
        names();
        assets();
        colors();
        provider();
        outgoing();
        System.out.println("logic: " + count + " checks passed");
    }

    private static void names() {
        same("form.pdf", Names.clean("form.pdf"));
        same("Årsredovisning 2025.pdf", Names.clean(" Årsredovisning 2025.pdf "));
        same("_.._etc_passwd.pdf", Names.clean("/../etc/passwd"));
        same("_.._x.pdf", Names.clean("..\\..\\x.pdf"));
        same("document.pdf", Names.clean(null));
        same("document.pdf", Names.clean(".."));
        same("pdf.pdf", Names.clean(".pdf"));
        same("aefdp.exe.pdf", Names.clean("a\u202Eefdp.exe\0.pdf\n"));
        same("Rev. 2 final.pdf", Names.clean("Rev. 2 final"));
        String emoji = new String(new char[200]).replace("\0", "\uD83D\uDE00");
        String cut = Names.clean(emoji + ".pdf");
        yes(cut.endsWith("\uDE00.pdf") && cut.getBytes(StandardCharsets.UTF_8).length <= 180);
        for (String s : new String[] {"/../etc/passwd", "a/b", "..", "x.pdf", emoji, ".a.b. "}) {
            same(Names.clean(s), Names.clean(Names.clean(s)));
        }
    }

    private static void assets() {
        same("www/index.html", Names.asset("/"));
        same("www/index.html", Names.asset(""));
        same("www/assets/a-1.js", Names.asset("/assets/a-1.js"));
        for (String bad : new String[] {"/../x", "/a/../../x", "//x", "/a//b", "/a/", "/./a", "/a\\b", "x", "/a\0"}) {
            same(null, Names.asset(bad));
        }
        same(null, Names.asset(Uri.parse("https://dotted.local/%2e%2e/%2e%2e/classes.dex").getPath()));
        same("text/javascript", Names.mime("www/pdf.worker.min.mjs"));
        same("application/wasm", Names.mime("www/openjpeg.WASM"));
        same("application/octet-stream", Names.mime("www/cmaps/UniJIS-H.bcmap"));
        yes(WebHost.isLocal(Uri.parse("https://dotted.local/a")));
        for (String bad : new String[] {"http://dotted.local/", "https://dotted.local:8443/", "https://x@dotted.local/",
                "https://dotted.local.evil.com/", "content://dotted.local/"}) {
            yes(!WebHost.isLocal(Uri.parse(bad)));
        }
    }

    private static void colors() {
        same(0xFFFFD84A, Names.color("#FFD84A"));
        same(0xFFFFFFFF, Names.color("#fff"));
        same(null, Names.color("red"));
        same(null, Names.color("#12345G"));
        yes(!Names.isDark(0xFFFFD84A) && !Names.isDark(0xFFFFFFFF) && Names.isDark(0xFF17181C) && Names.isDark(0xFF1D3FBF));
    }

    private static void provider() throws Exception {
        File cache = Files.createTempDirectory("dotted").toFile();
        Context context = contextOver(cache);
        FilesProvider provider = hollow(FilesProvider.class);
        Field field = ContentProvider.class.getDeclaredField("mContext");
        field.setAccessible(true);
        field.set(provider, context);

        String token = MainActivity.newToken();
        yes(Names.isToken(token));
        File file = new File(FilesProvider.folder(context, FilesProvider.OUT, token), "Blå form.pdf");
        yes(file.getParentFile().mkdirs());
        Files.write(file.toPath(), new byte[1234]);
        Uri uri = Uri.parse(FilesProvider.uri(FilesProvider.OUT, token, file.getName()).toString());
        try (Cursor c = provider.query(uri, null, null, null, null)) {
            yes(c.moveToFirst());
            same("Blå form.pdf", c.getString(c.getColumnIndex(OpenableColumns.DISPLAY_NAME)));
            same(1234L, c.getLong(c.getColumnIndex(OpenableColumns.SIZE)));
        }
        same("application/pdf", provider.getType(uri));
        refused(provider, uri, "w");
        String base = "content://" + FilesProvider.AUTHORITY + "/";
        Files.write(new File(cache, "secret.pdf").toPath(), new byte[1]);
        for (String bad : new String[] {"", "secret.pdf", "out/" + token, "out/" + token + "/..%2F..%2Fsecret.pdf",
                "out/../secret.pdf", "out/" + token + "/../../secret.pdf", "databases/" + token + "/Blå form.pdf"}) {
            refused(provider, Uri.parse(base + bad), "r");
            try (Cursor c = provider.query(Uri.parse(base + bad), null, null, null, null)) {
                same(0, c.getCount());
            }
        }
    }

    private static void outgoing() throws Exception {
        File cache = Files.createTempDirectory("dotted").toFile();
        MainActivity app = hollow(MainActivity.class);
        Field base = ContextWrapper.class.getDeclaredField("mBase");
        base.setAccessible(true);
        base.set(app, contextOver(cache));
        Outgoing outgoing = new Outgoing(app);

        String token = outgoing.begin("../form");
        yes(Names.isToken(token));
        outgoing.write(token, "SGVs"); // each chunk is complete base64 of its own
        outgoing.write(token, "bG8=");
        outgoing.write("no such token", "bG8=");
        File file = new File(cache, "out/" + token + "/_form.pdf");
        same("Hello", new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));

        String broken = outgoing.begin("b.pdf");
        outgoing.write(broken, "not base64!");
        yes(!new File(cache, "out/" + broken).exists());

        yes(file.getParentFile().setLastModified(1)); // old, but still being written
        File stale = new File(cache, "photo/" + MainActivity.newToken());
        yes(stale.mkdirs() && new File(stale, "photo.jpg").createNewFile() && stale.setLastModified(1));
        outgoing.sweep();
        yes(file.exists() && !stale.exists());
    }

    private static Context contextOver(File cache) {
        return new ContextWrapper(null) {
            @Override public File getCacheDir() { return cache; }
            @Override public Context getApplicationContext() { return this; }
        };
    }

    /** An instance whose constructor never ran, since the framework's want a real device. */
    private static <T> T hollow(Class<T> type) throws Exception {
        Class<?> unsafe = Class.forName("sun.misc.Unsafe");
        Field field = unsafe.getDeclaredField("theUnsafe");
        field.setAccessible(true);
        return type.cast(unsafe.getMethod("allocateInstance", Class.class).invoke(field.get(null), type));
    }

    private static void refused(FilesProvider provider, Uri uri, String mode) {
        try {
            provider.openFile(uri, mode);
        } catch (FileNotFoundException e) {
            count++;
            return;
        }
        throw new AssertionError("Opened " + uri + " with " + mode);
    }

    private static void same(Object wanted, Object got) {
        if (wanted == null ? got != null : !wanted.equals(got)) throw new AssertionError("Wanted " + wanted + ", got " + got);
        count++;
    }

    private static void yes(boolean ok) {
        if (!ok) throw new AssertionError();
        count++;
    }
}
