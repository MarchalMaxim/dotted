#!/usr/bin/env bash
# Checks the shell without the Android SDK: compiles it against Robolectric's copy of the framework
# (Android 15, from Maven Central, 186 MB once), checks the resources and runs the logic checks.
# It makes no app; build.sh does that.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cache="$HOME/.cache/dotted-android"
version=15-robolectric-13954326
sum=78f2fb1d753164d153cf9e5bb60003fa8d57b0a1
jar="${FRAMEWORK_JAR:-$cache/android-all-$version.jar}"
sha1() { if command -v sha1sum >/dev/null; then sha1sum "$1"; else shasum -a 1 "$1"; fi | cut -d' ' -f1; }

if [ ! -f "$jar" ]; then
  mkdir -p "$cache"
  curl -fL -o "$jar.part" "https://repo1.maven.org/maven2/org/robolectric/android-all/$version/android-all-$version.jar"
  [ "$(sha1 "$jar.part")" = "$sum" ] || { echo "error: checksum mismatch" >&2; exit 1; }
  mv "$jar.part" "$jar"
fi

work="$here/build/check"
rm -rf "$work"
mkdir -p "$work/gen" "$work/classes"
java -cp "$jar" "$here/checks/ResourceCheck.java" "$here/app/src/main" "$work/gen"
find "$here/app/src/main/java" "$work/gen" "$here/checks/LogicCheck.java" -name '*.java' > "$work/sources"
javac -Xlint:all,-options,-classfile,-deprecation -Werror --release 8 -encoding UTF-8 -cp "$jar" -d "$work/classes" "@$work/sources"
echo "java: compiles"
LC_ALL=C.UTF-8 java -cp "$work/classes:$jar" app.dotted.LogicCheck
