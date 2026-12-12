#!/usr/bin/env bash
# Build VEIL for Android straight from the Android SDK: no Gradle.
# Downloads only Tor and androidx.webkit, pinned by SHA-256 (scripts/fetch-deps.sh).
#   scripts/build.sh test     JVM tests for the URL rules
#   scripts/build.sh          debug-signed APK at build/veil-browser.apk
# Needs: JDK 17+, ANDROID_HOME with platforms/android-36 and build-tools/36.0.0.
# Strict mode without bashisms: on Windows `bash` can resolve to WSL, whose sh is dash and
# rejects `set -o pipefail`.
set -eu
cd "$(dirname "$0")/.."

# Ubuntu ships python3 only. Windows Git still has python on PATH.
PY="$(command -v python3 || command -v python || true)"
if [ -z "$PY" ]; then echo "Python 3 is required" >&2; exit 1; fi

SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/AppData/Local/Android/Sdk}}"
BT="$SDK/build-tools/${BUILD_TOOLS:-36.0.0}"
JAR="$SDK/platforms/${PLATFORM:-android-36}/android.jar"
EXT=""; case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) EXT=".exe";; esac
BAT=""; [ -n "$EXT" ] && BAT=".bat"
SEP=":"; [ -n "$EXT" ] && SEP=";"   # javac.exe wants ; between classpath entries
OUT=build

if [ "${1:-}" = "test" ]; then
  # The URL-rule tests need only javac and java, not the Android SDK. CI installs a JDK
  # (actions/setup-java in ci.yml) and must fail loudly if it is missing. A machine with no
  # JDK skips with a visible notice instead of breaking the monorepo-wide "pnpm -r test".
  if ! command -v javac >/dev/null 2>&1 || ! command -v java >/dev/null 2>&1; then
    if [ -n "${CI:-}" ] || [ -n "${VEIL_REQUIRE_JDK:-}" ]; then
      echo "veil-browser-android tests need a JDK 17+ (javac and java on PATH)" >&2; exit 1
    fi
    echo "SKIPPED veil-browser-android tests: no JDK on PATH (set VEIL_REQUIRE_JDK=1 to fail instead)" >&2
    exit 0
  fi
  rm -rf "$OUT/test" && mkdir -p "$OUT/test"
  javac -d "$OUT/test" src/main/java/app/infinitum/veil/browser/Privacy.java src/main/java/app/infinitum/veil/browser/Blocklist.java src/test/java/app/infinitum/veil/browser/PrivacyTest.java
  java -cp "$OUT/test" app.infinitum.veil.browser.PrivacyTest ../veil/lib/privacy.js
  exit 0
fi

# Windows tools (aapt2, javac) fail on paths over 260 characters, which deep checkouts
# and git worktrees reach. There the build works in a short temp folder, and only the
# finished APK is copied to build/.
FINAL="$OUT"
if [ -n "$EXT" ]; then OUT="$(mktemp -d)"; trap 'rm -rf "$OUT"' EXIT; fi
rm -rf "$OUT" && mkdir -p "$OUT/res" "$OUT/classes" "$OUT/dex"

# 1. Bundle the VEIL hub (the web app) into assets, and fetch Tor and androidx.webkit.
node scripts/sync-hub.js
bash scripts/fetch-deps.sh
DEPS=.deps

# 2. Resources.
RES=src/main/res
if [ -n "$EXT" ]; then RES="$OUT/src-res" && cp -r src/main/res "$RES"; fi
"$BT/aapt2$EXT" compile --dir "$RES" -o "$OUT/res.zip"
"$BT/aapt2$EXT" link -o "$OUT/unsigned.apk" -I "$JAR" \
  --manifest src/main/AndroidManifest.xml \
  --java "$OUT/gen" "$OUT/res.zip" --auto-add-overlay

# 3. Code.
javac --release 17 -nowarn -cp "$JAR$SEP$DEPS/webkit.jar$SEP$DEPS/core.jar" -d "$OUT/classes" \
  $(find src/main/java "$OUT/gen" -name '*.java')
"$BT/d8$BAT" --release --min-api 26 --lib "$JAR" --output "$OUT/dex" \
  $(find "$OUT/classes" -name '*.class') "$DEPS/webkit.jar" "$DEPS/core.jar"
# Dex and assets go in with zipfile, not aapt2 -A: aapt2 on Windows writes
# backslashes into asset paths, which Android cannot open.
"$PY" scripts/add-to-apk.py "$OUT/unsigned.apk" "$OUT/dex/classes.dex"
ASSETS=src/main/assets
if [ -n "$EXT" ]; then ASSETS="$OUT/src-assets" && cp -r src/main/assets "$ASSETS"; fi
"$PY" scripts/add-to-apk.py "$OUT/unsigned.apk" assets "$ASSETS"
# Tor runs as its own process from the app's native library folder (lib/<abi>/libTor.so).
# VEIL_ABIS picks which CPUs get Tor (default all three); VEIL_ABIS="" builds without Tor,
# and the app then browses directly and says "Tor off". A trimmed list leaves out
# x86_64 (emulators, Chromebooks) to stay under Cloudflare's 25 MiB per-file limit.
mkdir -p "$OUT/lib"
for abi in ${VEIL_ABIS-arm64-v8a armeabi-v7a x86_64}; do cp -r "$DEPS/lib/$abi" "$OUT/lib/"; done
"$PY" scripts/add-to-apk.py "$OUT/unsigned.apk" lib "$OUT/lib"
"$PY" scripts/add-to-apk.py "$OUT/unsigned.apk" assets/tor "$DEPS/assets"

# 4. Align and sign (debug key; release signing is a separate step).
"$BT/zipalign$EXT" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"
KS="${VEIL_KEYSTORE:-$HOME/.android/debug.keystore}"
"$BT/apksigner$BAT" sign --ks "$KS" --ks-pass "pass:${VEIL_KS_PASS:-android}" \
  --ks-key-alias "${VEIL_KS_ALIAS:-androiddebugkey}" --out "$OUT/veil-browser.apk" "$OUT/aligned.apk"
"$BT/apksigner$BAT" verify "$OUT/veil-browser.apk"
if [ "$OUT" != "$FINAL" ]; then mkdir -p "$FINAL" && cp "$OUT/veil-browser.apk" "$FINAL/"; fi
ls -la "$FINAL/veil-browser.apk"
case "$0" in *build.sh) ;; esac