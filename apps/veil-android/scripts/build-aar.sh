#!/bin/sh
# Generate android/app/libs/veil.aar (and veil-sources.jar) from mobile/ with gomobile.
# The .aar is a build output: it is gitignored and must never be committed.
# Gradle runs the same steps automatically before preBuild when the .aar is missing
# (task :app:buildVeilAar), so a clean checkout builds with ./gradlew :app:assembleDebug.
#
# Needs: Go (GOTOOLCHAIN may pin a version), an Android SDK in ANDROID_HOME and an NDK in
# ANDROID_NDK_HOME (defaults to the newest $ANDROID_HOME/ndk/* when unset).
set -eu
root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
: "${ANDROID_HOME:?set ANDROID_HOME to the Android SDK}"
if [ -z "${ANDROID_NDK_HOME:-}" ]; then
  ANDROID_NDK_HOME=$(ls -d "$ANDROID_HOME"/ndk/* 2>/dev/null | sort | tail -n 1)
fi
: "${ANDROID_NDK_HOME:?no NDK found; install one with sdkmanager (BUILD.md pins 27.2.12479018)}"
export ANDROID_HOME ANDROID_NDK_HOME
mkdir -p "$root/android/app/libs"
bindir=$root/.gocache/bin
mkdir -p "$bindir"
(
  cd "$root/mobile"
  GOBIN=$bindir go install tool
)
export PATH="$bindir:$PATH"
gomobile init
(
  cd "$root/mobile"
  gomobile bind \
    -target=android/arm64,android/amd64 -androidapi 26 -javapkg=app.infinitum.veil \
    -o "$root/android/app/libs/veil.aar" .
)
echo "veil.aar: $root/android/app/libs/veil.aar"
