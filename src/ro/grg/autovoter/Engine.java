package ro.grg.autovoter;

import android.app.Activity;
import android.content.*;
import android.net.Uri;
import android.os.Bundle;
import android.view.*;
import android.webkit.*;
import android.webkit.CookieManager;
import android.widget.*;
import org.json.*;
import java.io.*;
import java.net.*;
import java.util.*;
import java.util.concurrent.*;

import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.util.SparseArray;

// Traieste cat procesul aplicatiei, independent de ecran.
class Engine {
    private static Engine instance;
    static synchronized Engine get(Context c) { if (instance == null) instance = new Engine(c.getApplicationContext()); return instance; }

    private static final String MOBILE_PATH = "/rest_mobile/get_my_active_challenges";
    private static final String IOS_UA = "GuruShotsIOS/2.41.9 (com.gurushots.app; build:511; iOS 16.7.11) Alamofire/5.10.2";
    private final Context app;
    private final String key = UUID.randomUUID().toString();
    private final ExecutorService pool = Executors.newFixedThreadPool(4);
    private final Handler main = new Handler(Looper.getMainLooper());
    private final SparseArray<Runnable> timers = new SparseArray<>();
    private final PowerManager.WakeLock lock;
    private final String userAgent;
    private final WebView bg;
    volatile WebView ui;
    volatile boolean visible;
    volatile String pageUrl = "";

    private Engine(Context c) {
        app = c;
        lock = ((PowerManager) app.getSystemService(Context.POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "grg:auto");
        lock.setReferenceCounted(false);
        bg = makeWebView(app);
        userAgent = bg.getSettings().getUserAgentString();
        bg.setWebViewClient(new WebViewClient() {
            private boolean started;
            @Override public void onPageFinished(WebView v, String url) {
                if (started) return;
                started = true;
                v.evaluateJavascript(shim("bg") + asset("background.js") + "\n;window.__grgStart();", null);
            }
        });
        bg.loadDataWithBaseURL("https://grg.invalid/", "<html><body></body></html>", "text/html", "utf-8", null);
    }

    WebView makeWebView(Context c) {
        WebView w = new WebView(c);
        w.getSettings().setJavaScriptEnabled(true);
        w.getSettings().setDomStorageEnabled(true);
        w.addJavascriptInterface(new Bridge(), "GrgNative");
        try { // pastreaza procesul JavaScript activ cand nu e vizibil (Android 8+)
            WebView.class.getMethod("setRendererPriorityPolicy", int.class, boolean.class).invoke(w, 2, false);
        } catch (Exception ignored) { }
        return w;
    }

    void updateLock() {
        if ("true".equals(prefs().getString("autoExposureEnabled", null))) lock.acquire(); else release();
    }
    void release() { if (lock.isHeld()) lock.release(); }
    void inject(WebView v, ValueCallback<String> result) {
        v.evaluateJavascript("(function(){if(window.__GRG_SHIM__)return 'ok';if(!document.body)return 'wait';try{(function(){"
            + shim("ui") + asset("content.js").replace("\"v0.3.2\"", "\"v" + appVersion() + "\"") + "\n})();var s=document.createElement('style');s.textContent='#grg-autovoter-panel{left:0!important;top:0!important;right:0!important;bottom:0!important;width:100%!important;max-width:none!important;height:100%!important;max-height:none!important;border:0!important;border-radius:0!important}#grg-autovoter-panel .grg-min{display:none!important}#grg-autovoter-panel .grg-auto-field{justify-content:space-between!important;margin:0!important}#grg-autovoter-panel .grg-auto-field input,#grg-autovoter-panel .grg-auto-field select{height:36px!important;margin:0!important}#grg-autovoter-panel input[type=checkbox]{-webkit-appearance:checkbox!important;appearance:auto!important;display:inline-block!important;visibility:visible!important;opacity:1!important;position:static!important;pointer-events:auto!important;width:24px!important;height:24px!important;min-width:24px!important;margin:0 10px 0 0!important;accent-color:#FFC928}';document.documentElement.appendChild(s);window.__GRG_SHIM__=true;return 'ok';}catch(e){return String(e);}})()", result);
    }
    void toggle() {
        ui.evaluateJavascript("window.__grgDeliver&&__grgDeliver(0,'{\"type\":\"GRG_TOGGLE_PANEL\"}',location.href)", null);
    }
    String appVersion() {
        try { return app.getPackageManager().getPackageInfo(app.getPackageName(), 0).versionName; }
        catch (Exception e) { return "?"; }
    }
    private final Runnable refreshPanel = new Runnable() { public void run() { refresh(); } };
    void refresh() {
        if (ui != null) ui.evaluateJavascript("(function(){var p=document.getElementById('grg-autovoter-panel');var b=p&&p.querySelector('.grg-refresh');if(b)b.click();})()", null);
    }
    boolean loggedIn() { return !token().isEmpty(); }

    private String token() {
        String all = CookieManager.getInstance().getCookie("https://gurushots.com/");
        if (all != null) for (String s : all.split(";")) if (s.trim().startsWith("gs_t=")) return Uri.decode(s.trim().substring(5));
        return "";
    }

    private String asset(String name) {
        try (InputStream in = app.getAssets().open(name)) {
            return read(in);
        } catch (IOException e) { throw new RuntimeException(e); }
    }

    private static String read(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] b = new byte[8192];
        for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
        return out.toString("UTF-8");
    }

    private String shim(String role) {
        String version = "?";
        try { version = new JSONObject(asset("manifest.json")).getString("version"); } catch (JSONException ignored) { }
        return asset("shim.js").replace("__KEY__", key).replace("__ROLE__", role).replace("__VERSION__", version) + "\n";
    }

    private void js(final WebView w, final String code) {
        main.post(new Runnable() { public void run() { if (w != null && (w == bg || w == ui)) w.evaluateJavascript(code, null); } });
    }

    private SharedPreferences prefs() { return app.getSharedPreferences("grg", Context.MODE_PRIVATE); }

    // Fiecare apel cere cheia aleatoare, cunoscuta doar de scripturile injectate.
    private class Bridge {
        @JavascriptInterface public String load(String k, String name) { return key.equals(k) ? prefs().getString(name, null) : null; }
        @JavascriptInterface public void save(String k, String name, String value) { if (key.equals(k)) { prefs().edit().putString(name, value).apply(); if ("autoExposureEnabled".equals(name)) main.post(new Runnable() { public void run() { updateLock(); } }); } }
        @JavascriptInterface public String pageUrl(String k) { return !key.equals(k) ? "" : !pageUrl.isEmpty() ? pageUrl : token().isEmpty() ? "" : "https://gurushots.com/"; }

        @JavascriptInterface public void send(String k, final String from, final int id, final String json) {
            if (!key.equals(k)) return;
            final boolean toUi = "bg".equals(from);
            main.post(new Runnable() { public void run() {
                if (toUi && json.contains("GRG_GET_AUTO_EXPOSURE_TOKEN")) {
                    try { js(bg, "__grgResolve(" + id + "," + JSONObject.quote(new JSONObject().put("token", token()).toString()) + ")"); }
                    catch (JSONException ignored) { }
                    return;
                }
                if (toUi && json.contains("GRG_AUTO_EXPOSURE_REFRESH")) {
                    if (ui != null) ui.evaluateJavascript("window.__grgDeliver&&__grgDeliver(0," + JSONObject.quote(json) + ",location.href)", null);
                    js(bg, "__grgResolve(" + id + ",null)");
                    return;
                }
                if (toUi && (!visible || ui == null || pageUrl.isEmpty())) { js(bg, "__grgResolve(" + id + ",null,'Panoul nu este vizibil')"); return; }
                WebView target = toUi ? ui : bg;
                target.evaluateJavascript("window.__grgDeliver&&__grgDeliver(" + id + "," + JSONObject.quote(json) + "," + JSONObject.quote(pageUrl) + ")", null);
            } });
        }

        @JavascriptInterface public void reply(String k, String from, int id, String json) {
            if (!key.equals(k)) return;
            js("bg".equals(from) ? ui : bg, "window.__grgResolve&&__grgResolve(" + id + "," + JSONObject.quote(json) + ")");
        }

        @JavascriptInterface public void fetch(String k, final int id, final String url, final String method, final String headers, final String body) {
            if (!key.equals(k)) return;
            pool.execute(new Runnable() { public void run() { request(id, url, method, headers, body); } });
        }

        // Temporizatoare native: cele din WebView sunt incetinite cu ecranul stins.
        @JavascriptInterface public void timer(String k, final int id, final double delay) {
            if (!key.equals(k)) return;
            main.post(new Runnable() { public void run() {
                Runnable r = new Runnable() { public void run() { timers.remove(id); js(bg, "__grgTimer(" + id + ")"); } };
                timers.put(id, r);
                main.postDelayed(r, (long) Math.max(0, delay));
            } });
        }
        @JavascriptInterface public void cancel(String k, final int id) {
            if (!key.equals(k)) return;
            main.post(new Runnable() { public void run() { Runnable r = timers.get(id); if (r != null) main.removeCallbacks(r); timers.remove(id); } });
        }
    }

    private void request(int id, String url, String method, String headers, String body) {
        HttpURLConnection c = null;
        try {
            URL u = new URL(url);
            if (!"https".equals(u.getProtocol()) || !"api.gurushots.com".equals(u.getHost())) throw new IOException("URL blocat");
            c = (HttpURLConnection) u.openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(30000);
            c.setRequestMethod(method);
            c.setRequestProperty("User-Agent", MOBILE_PATH.equals(u.getPath()) ? IOS_UA : userAgent);
            JSONObject h = new JSONObject(headers);
            for (Iterator<String> it = h.keys(); it.hasNext(); ) { String n = it.next(); c.setRequestProperty(n, h.getString(n)); }
            if ("POST".equals(method)) {
                byte[] data = body.getBytes("UTF-8");
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(data.length); // fara retrimitere automata a voturilor
                try (OutputStream out = c.getOutputStream()) { out.write(data); }
            }
            int status = c.getResponseCode();
            InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
            String text = "";
            if (in != null) try (InputStream s = in) { text = read(s); }
            if (u.getPath().endsWith("/submit_votes")) {
                main.removeCallbacks(refreshPanel);
                main.postDelayed(refreshPanel, 6000);
            }
            js(bg, "__grgFetched(" + id + "," + status + "," + JSONObject.quote(text) + ")");
        } catch (Exception e) {
            js(bg, "__grgFetched(" + id + ",0,''," + JSONObject.quote(String.valueOf(e.getMessage())) + ")");
        } finally {
            if (c != null) c.disconnect();
        }
    }

}
