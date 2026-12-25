#!/usr/bin/env bash
# Builds dotted.apk with nothing but the Android SDK's own command-line tools: no Gradle.
#   android/build.sh [--debug] [web folder, default ../dist]
# Needs: JDK 17+, zip, unzip, and curl if the SDK packages have to be fetched.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
app="$here/app"
out="$here/build"
work="$out/work"
cache="$HOME/.cache/dotted-android"
sdk_url="https://dl.google.com/android/repository"
api=35
tools=35.0.0

say() { printf '%s\n' "$*" >&2; }
die() { say "error: $*"; exit 1; }

debug=()
[ "${1:-}" = "--debug" ] && { debug=(--debug-mode); shift; } # lets chrome://inspect in
web="${1:-$here/../dist}"
[ -f "$web/index.html" ] || die "no index.html in $web. Run 'npm run build' first, or name the web folder."
web="$(cd "$web" && pwd)"

for tool in java javac keytool zip unzip; do
  command -v "$tool" >/dev/null || die "$tool is missing"
done

# --- SDK: an installed one if it has what is needed, otherwise two packages in our own cache ---

sha1() { if command -v sha1sum >/dev/null; then sha1sum "$1"; else shasum -a 1 "$1"; fi | cut -d' ' -f1; }

# fetch <package path> <target folder>
fetch() {
  local os entry file sum tmp
  case "$(uname -s)" in Darwin) os=macosx ;; Linux) os=linux ;; *) os=windows ;; esac
  mkdir -p "$cache"
  tmp="$(mktemp -d "$cache/fetch.XXXXXX")"
  trap "rm -rf '$tmp'" EXIT
  say "Fetching $1 from dl.google.com (terms: https://developer.android.com/studio/terms)"
  curl -fsSL --retry 2 -o "$tmp/catalogue.xml" "$sdk_url/repository2-3.xml" \
    || die "can't reach dl.google.com. Allow that host, or set ANDROID_HOME to an SDK with platforms;android-$api and build-tools;$tools."
  entry="$(java "$here/tools/SdkPackage.java" "$tmp/catalogue.xml" "$1" "$os")" || die "$1 isn't in Google's catalogue"
  file="${entry% *}"; sum="${entry#* }"
  curl -fL --retry 2 -o "$tmp/package.zip" "$sdk_url/$file" || die "download of $file failed"
  [ "$(sha1 "$tmp/package.zip")" = "$sum" ] || die "$file doesn't match its published checksum"
  mkdir "$tmp/unpacked"
  unzip -q "$tmp/package.zip" -d "$tmp/unpacked"
  mkdir -p "$(dirname "$2")"
  rm -rf "$2"
  mv "$tmp/unpacked"/* "$2" # each package holds one folder, whatever its name
  rm -rf "$tmp"
}

jar=""
bin=""
for sdk in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" "$cache/sdk"; do
  [ -n "$sdk" ] || continue
  [ -z "$jar" ] && [ -f "$sdk/platforms/android-$api/android.jar" ] && jar="$sdk/platforms/android-$api/android.jar"
  for dir in "$sdk"/build-tools/$api.*; do
    [ -z "$bin" ] && [ -x "$dir/aapt2" ] && [ -x "$dir/d8" ] && bin="$dir"
  done
done
if [ -z "$jar" ]; then
  fetch "platforms;android-$api" "$cache/sdk/platforms/android-$api"
  jar="$cache/sdk/platforms/android-$api/android.jar"
fi
if [ -z "$bin" ]; then
  fetch "build-tools;$tools" "$cache/sdk/build-tools/$tools"
  bin="$cache/sdk/build-tools/$tools"
fi
[ -f "$jar" ] || die "no android.jar at $jar"
[ -x "$bin/aapt2" ] || die "no aapt2 in $bin"

# --- Build ---

setting() { sed -n "s/^ *$1 = '\{0,1\}\([^']*\)'\{0,1\} *\$/\1/p" "$app/build.gradle" | head -n 1; }
id="$(setting applicationId)"
min="$(setting minSdk)"
[ -n "$id" ] && [ -n "$min" ] || die "can't read the settings in app/build.gradle"

rm -rf "$work"
mkdir -p "$work/gen" "$work/classes" "$work/apk/assets/www"

# Gradle takes the package from its own settings; aapt2 wants it in the manifest.
sed "s/<manifest /<manifest package=\"$id\" /" "$app/src/main/AndroidManifest.xml" > "$work/AndroidManifest.xml"
"$bin/aapt2" compile --dir "$app/src/main/res" -o "$work/res.zip"
"$bin/aapt2" link -o "$work/unaligned.apk" -I "$jar" --manifest "$work/AndroidManifest.xml" --java "$work/gen" \
  --min-sdk-version "$min" --target-sdk-version "$(setting targetSdk)" \
  --version-code "$(setting versionCode)" --version-name "$(setting versionName)" \
  ${debug[@]+"${debug[@]}"} "$work/res.zip"

# --release 8 also keeps out Java library calls that Android $min doesn't have.
find "$app/src/main/java" "$work/gen" -name '*.java' > "$work/sources"
javac -nowarn -Xlint:-options --release 8 -encoding UTF-8 -cp "$jar" -d "$work/classes" "@$work/sources"
find "$work/classes" -name '*.class' > "$work/classlist"
"$bin/d8" --release --min-api "$min" --lib "$jar" --output "$work/apk" "@$work/classlist"

cp -R "$web/." "$work/apk/assets/www/"
find "$work/apk" \( -name '*.map' -o -name '.DS_Store' \) -exec rm -f {} +
TZ=UTC find "$work/apk" -exec touch -t 202001010000 {} + # the same input gives the same file
(cd "$work/apk" && find . -type f | sed 's|^\./||' | LC_ALL=C sort \
  | TZ=UTC zip -q -X -9 -n .woff2:.png:.jpg:.webp "$work/unaligned.apk" -@)
"$bin/zipalign" -f -p 4 "$work/unaligned.apk" "$work/aligned.apk"

# --- Sign: with your own key if DOTTED_KEYSTORE names one, otherwise with the usual local debug key ---

keystore="${DOTTED_KEYSTORE:-$HOME/.android/debug.keystore}"
export DOTTED_KEYSTORE_PASS="${DOTTED_KEYSTORE_PASS:-android}"
alias="${DOTTED_KEY_ALIAS:-androiddebugkey}"
if [ ! -f "$keystore" ]; then
  [ -z "${DOTTED_KEYSTORE:-}" ] || die "no keystore at $keystore"
  say "Creating a debug key in $keystore. Keep it: only an app signed with the same key can update this one."
  mkdir -p "$(dirname "$keystore")"
  keytool -genkeypair -keystore "$keystore" -storetype PKCS12 -storepass "$DOTTED_KEYSTORE_PASS" -alias "$alias" \
    -keyalg RSA -keysize 2048 -validity 10950 -dname 'CN=Android Debug,O=Android,C=US'
fi
apk="$out/dotted.apk"
"$bin/apksigner" sign --ks "$keystore" --ks-key-alias "$alias" --ks-pass env:DOTTED_KEYSTORE_PASS \
  --out "$apk" "$work/aligned.apk"

# --- Check what came out ---

"$bin/apksigner" verify "$apk" || die "the signature doesn't verify"
"$bin/zipalign" -c -p 4 "$apk" >/dev/null || die "the package isn't aligned"
contents="$(unzip -l "$apk")"
for entry in classes.dex resources.arsc AndroidManifest.xml assets/www/index.html; do
  case "$contents" in *" $entry"*) ;; *) die "$entry is missing from the package" ;; esac
done
badging="$("$bin/aapt2" dump badging "$apk")"
case "$badging" in *uses-permission*) die "the package asks for a permission, and it must not" ;; esac
printf '%s\n' "$badging" | grep -E '^(package|minSdk|sdkVersion|targetSdk|launchable)' >&2 || true
say "$apk ($(($(wc -c < "$apk") / 1024)) KB)"
