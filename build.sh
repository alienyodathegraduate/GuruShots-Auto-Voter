set -e
J=/usr/lib/android-sdk/platforms/android-23/android.jar
rm -rf obj out; mkdir -p obj/gen out
[ -f a30.jar ] || curl -sSfL -o a30.jar https://raw.githubusercontent.com/Sable/android-platforms/master/android-30/android.jar
aapt package -f -m -J obj/gen -M AndroidManifest.xml -S res -I a30.jar
javac -nowarn -source 8 -target 8 -cp $J -d obj src/ro/grg/autovoter/*.java obj/gen/ro/grg/autovoter/R.java
dalvik-exchange --dex --min-sdk-version=26 --output=out/classes.dex obj
aapt package -f -0 arsc -M AndroidManifest.xml -S res -A assets -I a30.jar -F out/u.apk
(cd out && aapt add u.apk classes.dex >/dev/null)
python3 patch.py out/u.apk out/p.apk
zipalign -f 4 out/p.apk out/a.apk
[ -f grg.keystore ] || keytool -genkeypair -keystore grg.keystore -storepass "${KS_PASS:?seteaza KS_PASS}" -keypass "${KS_PASS:?seteaza KS_PASS}" -alias grg -keyalg RSA -keysize 2048 -validity 10000 -dname CN=GRG
apksigner sign --ks grg.keystore --ks-pass pass:"${KS_PASS:?seteaza KS_PASS}" --out out/GRG-AutoVoter-0.3.2.8.apk out/a.apk
apksigner verify --verbose out/GRG-AutoVoter-0.3.2.8.apk | head -5
