# Dotted for Android

A small native shell: one activity with a WebView that shows the web app from `../dist`. Plain Java, no
libraries, Android 8.0 and up. It asks for no permissions.

## Build

```sh
npm run build        # in the folder above, makes dist/
android/build.sh     # makes android/build/dotted.apk
```

`build.sh` needs a JDK (17 or later), `zip` and `unzip`. It uses the SDK in `ANDROID_HOME` if that has
`platforms;android-35` and `build-tools;35.*`; otherwise it fetches both from dl.google.com into
`~/.cache/dotted-android` and checks them against Google's published checksums. Another web folder can be
given as an argument, and `--debug` lets `chrome://inspect` in.

The folder is also an ordinary Gradle project: open it in Android Studio, or run `gradle assembleDebug` here.
Both builds read the version from `app/build.gradle`.

`check.sh` needs no SDK. It compiles the code against Robolectric's copy of the framework (186 MB from
Maven Central, once), checks the resources, and runs the checks in `checks/`.

### Signing key

The app is signed with `~/.android/debug.keystore`, made on first use. Android installs an update only if
it has the same key; with another one the app has to be uninstalled first, and its drafts go with it. So for
builds on more than one machine, keep one key and pass it in: `DOTTED_KEYSTORE`, `DOTTED_KEYSTORE_PASS`,
`DOTTED_KEY_ALIAS`.

## Install

- On the phone: open `dotted.apk` from Files or the browser and allow installs from that app when asked.
- From a computer: `adb install -r android/build/dotted.apk`.

## The page and the shell

The page is served from `https://dotted.local/`. Everything else is refused, except that `http(s)` links open in
the browser. File inputs open the system's picker, with the camera as an extra choice for images.

`window.DottedNative`:

| Call | |
|---|---|
| `version(): string` | such as `0.1.0` |
| `takeIncoming(): string` | `''`, or `{"id","name"}` for a file from "Open with" or "Share to". Each file is given once; if two arrive, the later wins. Fetch it from `/__incoming/<id>`; a 404 means it couldn't be read, and the user has been told. |
| `beginFile(name): string` | a token, or `''` if nothing can be written. The name is made safe and gets `.pdf` if it has no extension. |
| `writeChunk(token, base64)` | adds bytes. Each chunk is complete base64 by itself. Errors are reported by `endFile`. |
| `endFile(token, 'save' \| 'share')` | opens "save as" or the share sheet. The outcome comes as an event. |
| `setBarColor('#RRGGBB')` | the colour behind the system bars and the keyboard, and icons to suit it |
| `setBars(dark: boolean)` | `true` when the bars are dark, so the icons turn light. Call it after `setBarColor` to overrule the icons. |
| `haptic()` | a light tick, if the user has touch feedback on |

Events on `window`:

- `dotted-incoming`: a file is waiting. Listen first and then call `takeIncoming()` once at the start, since the
  file may have come before the page did.
- `dotted-file-result`, with `detail: {token, status, message?}`. `status` is `saved`, `shared`, `cancelled` or
  `failed`. `shared` means that an app was picked, not that it did anything with the file.

`window.dottedBack()`, if the page defines it, is called for the back gesture. It must answer at once, with `true`
if it closed something; otherwise the app goes to the background.

Worth knowing on the page's side:

- Android can end the page's process while the app is in the background. The app then starts the page afresh, so
  drafts have to be stored as they change.
- System bars, cutout and keyboard are kept clear by the shell. `env(safe-area-inset-*)` is 0.
- The system's font size isn't applied, because text laid over a PDF has to keep its exact size.
- A service worker can't be registered here, and isn't needed.
