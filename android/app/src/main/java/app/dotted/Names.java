package app.dotted;

import java.util.Locale;

/** Pure string rules for file names, asset paths and MIME types. No Android classes, so it runs anywhere. */
final class Names {
    private static final int MAX_NAME_BYTES = 180;

    private Names() {}

    /** A single safe file name: no separators, control or direction characters, no leading dots, not too long. */
    static String clean(String raw) {
        StringBuilder out = new StringBuilder();
        String s = raw == null ? "" : raw;
        for (int i = 0; i < s.length(); ) {
            int c = s.codePointAt(i);
            i += Character.charCount(c);
            int type = Character.getType(c);
            if (type == Character.CONTROL || type == Character.FORMAT || type == Character.SURROGATE
                    || type == Character.LINE_SEPARATOR || type == Character.PARAGRAPH_SEPARATOR) continue;
            if ("/\\:*?\"<>|".indexOf(c) >= 0) c = '_';
            out.appendCodePoint(c);
        }
        String name = out.toString().trim();
        while (name.startsWith(".")) name = name.substring(1).trim();
        while (name.endsWith(".")) name = name.substring(0, name.length() - 1).trim();

        String ext = extension(name);
        String stem = ext.isEmpty() ? name : name.substring(0, name.length() - ext.length() - 1).trim();
        if (stem.isEmpty()) stem = "document";
        if (ext.isEmpty()) ext = "pdf";
        return cut(stem, MAX_NAME_BYTES - ext.length() - 1) + "." + ext;
    }

    /** The extension without its dot, or "" when what follows the last dot doesn't look like one. */
    static String extension(String name) {
        int dot = name.lastIndexOf('.');
        String ext = dot < 0 ? "" : name.substring(dot + 1);
        return ext.matches("[A-Za-z0-9]{1,8}") ? ext : "";
    }

    private static String cut(String s, int maxBytes) {
        int bytes = 0;
        for (int i = 0; i < s.length(); ) {
            int c = s.codePointAt(i);
            bytes += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
            if (bytes > maxBytes) return s.substring(0, i).trim();
            i += Character.charCount(c);
        }
        return s;
    }

    /** The asset behind a decoded URL path, or null when the path isn't a plain one. */
    static String asset(String urlPath) {
        String p = urlPath == null || urlPath.isEmpty() || urlPath.equals("/") ? "/index.html" : urlPath;
        if (!p.startsWith("/") || p.endsWith("/") || p.indexOf('\\') >= 0 || p.indexOf('\0') >= 0) return null;
        for (String part : p.substring(1).split("/", -1)) {
            if (part.isEmpty() || part.equals(".") || part.equals("..")) return null;
        }
        return "www" + p;
    }

    /** Tokens are 32 hex digits, so one can never name another folder. */
    static boolean isToken(String s) {
        return s != null && s.matches("[0-9a-f]{32}");
    }

    static String mime(String name) {
        switch (extension(name).toLowerCase(Locale.ROOT)) {
            case "html": return "text/html";
            case "js":
            case "mjs": return "text/javascript";
            case "css": return "text/css";
            case "json":
            case "map": return "application/json";
            case "webmanifest": return "application/manifest+json";
            case "wasm": return "application/wasm";
            case "svg": return "image/svg+xml";
            case "png": return "image/png";
            case "jpg":
            case "jpeg": return "image/jpeg";
            case "webp": return "image/webp";
            case "ico": return "image/x-icon";
            case "woff": return "font/woff";
            case "woff2": return "font/woff2";
            case "ttf": return "font/ttf";
            case "otf": return "font/otf";
            case "pdf": return "application/pdf";
            case "txt": return "text/plain";
            default: return "application/octet-stream"; // .bcmap, .pfb, .icc and the like
        }
    }

    static boolean isText(String mime) {
        return mime.startsWith("text/") || mime.endsWith("json") || mime.endsWith("+xml");
    }

    /** "#RRGGBB" or "#RGB" as an opaque ARGB int, or null. */
    static Integer color(String hex) {
        if (hex == null) return null;
        String h = hex.trim();
        if (h.matches("#[0-9a-fA-F]{3}")) {
            h = "#" + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2) + h.charAt(3) + h.charAt(3);
        }
        return h.matches("#[0-9a-fA-F]{6}") ? 0xFF000000 | Integer.parseInt(h.substring(1), 16) : null;
    }

    /** True when white icons read better than black ones on this colour. */
    static boolean isDark(int argb) {
        double r = Math.pow(((argb >> 16) & 255) / 255.0, 2.2);
        double g = Math.pow(((argb >> 8) & 255) / 255.0, 2.2);
        double b = Math.pow((argb & 255) / 255.0, 2.2);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.18;
    }
}
