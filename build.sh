#!/usr/bin/env bash
set -euo pipefail

ANDROID_JAR="${ANDROID_JAR:-a30.jar}"
KEYSTORE="${ANDROID_KEYSTORE:-grg.keystore}"
KEY_ALIAS="${KS_ALIAS:-grg}"

command -v aapt >/dev/null
command -v javac >/dev/null
command -v dalvik-exchange >/dev/null
command -v zipalign >/dev/null
command -v apksigner >/dev/null
command -v keytool >/dev/null
command -v python3 >/dev/null
command -v curl >/dev/null

if [[ ! -f "$ANDROID_JAR" ]]; then
  curl --fail --location --silent --show-error \
    https://raw.githubusercontent.com/Sable/android-platforms/master/android-30/android.jar \
    --output "$ANDROID_JAR"
fi
test -s "$ANDROID_JAR"

rm -rf obj out
mkdir -p obj/gen out

aapt package -f -m -J obj/gen -M AndroidManifest.xml -S res -I "$ANDROID_JAR"
javac -nowarn -source 8 -target 8 -cp "$ANDROID_JAR" -d obj \
  src/ro/grg/autovoter/*.java obj/gen/ro/grg/autovoter/R.java
dalvik-exchange --dex --min-sdk-version=26 --output=out/classes.dex obj
aapt package -f -0 arsc -M AndroidManifest.xml -S res -A assets -I "$ANDROID_JAR" -F out/u.apk
(cd out && aapt add u.apk classes.dex >/dev/null)
python3 patch.py out/u.apk out/p.apk
zipalign -f 4 out/p.apk out/a.apk

: "${KS_PASS:?Set KS_PASS to the new release keystore password}"
if [[ ! -f "$KEYSTORE" ]]; then
  keytool -genkeypair -keystore "$KEYSTORE" -storepass "$KS_PASS" \
    -keypass "$KS_PASS" -alias "$KEY_ALIAS" -keyalg RSA -keysize 2048 \
    -validity 10000 -dname "CN=GuruShots Auto Voter"
fi

apksigner sign --ks "$KEYSTORE" --ks-key-alias "$KEY_ALIAS" \
  --ks-pass env:KS_PASS --key-pass env:KS_PASS \
  --out out/GRG-AutoVoter-0.3.2.8.apk out/a.apk
apksigner verify --verbose --print-certs out/GRG-AutoVoter-0.3.2.8.apk
aapt dump badging out/GRG-AutoVoter-0.3.2.8.apk | head -n 1
sha256sum out/GRG-AutoVoter-0.3.2.8.apk
