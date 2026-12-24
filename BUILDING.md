# Building

Requirements (Ubuntu): `aapt apksigner zipalign dalvik-exchange android-sdk-platform-23 openjdk-17-jdk-headless python3 curl`

    KS_PASS='your-keystore-password' bash build.sh

`build.sh` downloads the Android 30 platform jar on first run. If `grg.keystore` is missing, a new one is created.
To publish updates that install over earlier releases, keep using the same keystore. Never commit it.

The APK is written to `out/`.
