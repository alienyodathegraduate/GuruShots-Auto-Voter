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

import android.os.PowerManager;
import android.os.Handler;
import android.provider.Settings;

public class MainActivity extends Activity {
    private static final String HOME = "https://gurushots.com/";
    private Engine engine;
    private WebView ui;
    private String injectState = "wait", lastError = "";
    private boolean opened, panelVisible;
    private LinearLayout bar;
    private final Handler handler = new Handler();
    private final Runnable poll = new Runnable() {
        public void run() { check(); handler.postDelayed(this, 1500); }
    };

    private void check() {
        final String url = ui.getUrl();
        if (url == null || !isSite(url)) return;
        engine.inject(ui, new ValueCallback<String>() {
            public void onReceiveValue(String value) {
                injectState = value == null ? "wait" : value.replace("\"", "");
                if (!"ok".equals(injectState)) return;
                engine.pageUrl = url;
                ui.evaluateJavascript("(function(){var p=document.getElementById('grg-autovoter-panel');return !!p&&!p.hidden&&p.style.display!=='none'})()", new ValueCallback<String>() {
                    public void onReceiveValue(String visible) {
                        panelVisible = "true".equals(visible);
                        boolean logged = engine.loggedIn();
                        // Panou pe tot ecranul cat esti autentificat; altfel site-ul, pentru login.
                        if (!logged) { opened = false; if (panelVisible) engine.toggle(); }
                        else if (!opened) { opened = true; if (!panelVisible) engine.toggle(); }
                        bar.setVisibility(panelVisible && logged ? View.GONE : View.VISIBLE);
                    }
                });
            }
        });
    }

    private void report() {
        Toast.makeText(this, "Stare: " + injectState + "\nAdresa: " + ui.getUrl() + "\n" + lastError, Toast.LENGTH_LONG).show();
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        engine = Engine.get(this);
        ui = engine.makeWebView(this);
        engine.ui = ui;
        engine.pageUrl = "";
        CookieManager.getInstance().setAcceptThirdPartyCookies(ui, true);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setFitsSystemWindows(true);
        bar = new LinearLayout(this);
        bar.setBackgroundColor(0xFFFFC928);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(24, 0, 8, 0);
        TextView label = new TextView(this);
        label.setText("GRG AutoVoter 0.3.2.8");
        label.setTextColor(0xFF000000);
        bar.addView(label, new LinearLayout.LayoutParams(0, -2, 1));
        Button button = new Button(this);
        button.setText("Panou");
        button.setTextColor(0xFF000000);
        button.setBackgroundColor(0xFFFFC928);
        button.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                if ("ok".equals(injectState)) engine.toggle();
                else report();
            }
        });
        button.setOnLongClickListener(new View.OnLongClickListener() {
            public boolean onLongClick(View v) { report(); return true; }
        });
        bar.addView(button);
        Button info = new Button(this);
        info.setText("Info");
        info.setTextColor(0xFF000000);
        info.setBackgroundColor(0xFFFFC928);
        info.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { report(); }
        });
        bar.addView(info);
        root.addView(bar, new LinearLayout.LayoutParams(-1, -2));
        root.addView(ui, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(root);

        ui.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage c) {
                if (c.messageLevel() == ConsoleMessage.MessageLevel.ERROR && c.message().contains("GRG")) lastError = c.message();
                return false;
            }
        });
        ui.setWebViewClient(new WebViewClient() {
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                String scheme = u.getScheme();
                boolean web = "https".equals(scheme) || "http".equals(scheme);
                if (web && !"ko-fi.com".equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException ignored) { }
                return true;
            }
            @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) { engine.pageUrl = ""; injectState = "wait"; opened = false; panelVisible = false; bar.setVisibility(View.VISIBLE); }
            @Override public void onPageFinished(WebView v, String url) {
                if (!isSite(url)) return;
                check();
            }
            @Override public void doUpdateVisitedHistory(WebView v, String url, boolean reload) {
                if (!engine.pageUrl.isEmpty() && isSite(url)) engine.pageUrl = url;
            }
        });
        ui.loadUrl(HOME);

        startService(new Intent(this, KeepService.class));
        if (android.os.Build.VERSION.SDK_INT >= 33) requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1);
        PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
        if (state == null && !power.isIgnoringBatteryOptimizations(getPackageName())) {
            try { startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))); }
            catch (ActivityNotFoundException ignored) { }
        }
    }

    private static boolean isSite(String url) {
        Uri u = Uri.parse(url);
        return "https".equals(u.getScheme()) && ("gurushots.com".equals(u.getHost()) || "www.gurushots.com".equals(u.getHost()));
    }

    @Override public void onBackPressed() {
        if (!panelVisible && ui.canGoBack()) ui.goBack(); else moveTaskToBack(true);
    }
    @Override protected void onStart() { super.onStart(); engine.visible = true; handler.post(poll); engine.refresh(); }
    @Override protected void onStop() { engine.visible = false; handler.removeCallbacks(poll); CookieManager.getInstance().flush(); super.onStop(); }
    @Override protected void onDestroy() {
        if (engine.ui == ui) { engine.ui = null; engine.pageUrl = ""; injectState = "wait"; opened = false; panelVisible = false; bar.setVisibility(View.VISIBLE); }
        ui.destroy();
        super.onDestroy();
    }
}
