# Building

The Android APK is built on Ubuntu 22.04 with Java 17 and the Android command-line build tools.

## Local build

Requirements: OpenJDK 17, Python 3, curl, aapt, dalvik-exchange, zipalign, apksigner, and keytool.

Set the password for the dedicated release keystore in the environment variable `KS_PASS`. Set `KS_ALIAS` if the key alias is not `grg`. Then run:

```bash
bash build.sh
```

The build script compiles against the Android 30 platform jar (downloaded when absent), packages the APK, applies the required binary-manifest compatibility patch, aligns it, signs it, and verifies the signature. The APK is written to `out/GRG-AutoVoter-0.3.2.8.apk`.

## GitHub Actions release build

The workflow `.github/workflows/android-build.yml` is manually triggered from the Actions tab. Before running it, add these repository Actions secrets:

- `ANDROID_KEYSTORE_BASE64`: Base64-encoded contents of the new release keystore.
- `ANDROID_KEYSTORE_PASSWORD`: the keystore/key password.
- `ANDROID_KEY_ALIAS`: the key alias (for example, `grg`).

Generate a new keystore locally; do not reuse the old `grg.keystore` from the supplied archive because its password was exposed. Keep the keystore and its password out of the repository and chat. The workflow restores the keystore from the secret, builds and verifies the APK, and uploads only the APK as a 14-day workflow artifact. It does not publish a GitHub Release automatically.

For a new release key on Windows PowerShell:

```powershell
keytool -genkeypair -keystore grg-release.keystore -storepass "<NEW_STRONG_PASSWORD>" -keypass "<NEW_STRONG_PASSWORD>" -alias grg -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=GuruShots Auto Voter"
[Convert]::ToBase64String([IO.File]::ReadAllBytes("grg-release.keystore")) | Set-Clipboard
```

Paste the clipboard value into the `ANDROID_KEYSTORE_BASE64` secret. Add the same new password as `ANDROID_KEYSTORE_PASSWORD` and `grg` as `ANDROID_KEY_ALIAS`. Store a secure offline backup of the keystore and password. Anyone with the keystore and password can sign app updates.

This is the first public release, so the new signing certificate will define the update identity for future releases. Do not lose it.

## Security

Never commit signing keys, passwords, APK signing credentials, or local environment files. The previous archive's signing key/password must be treated as compromised and must not be used for this release.
