package com.riah.plaincalendar;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        registerPlugin(CalendarBridgePlugin.class);
        registerPlugin(AdsPlugin.class);
        registerPlugin(BillingPlugin.class);
        super.onCreate(savedInstanceState);
        // Event reminders are posted by ReminderReceiver; Android 13+ needs the user's OK once.
        ReminderReceiver.ensureChannel(this);
        if (android.os.Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                   != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { android.Manifest.permission.POST_NOTIFICATIONS }, 7301);
        }
        // edge-to-edge: transparent system bars (AFTER super so Capacitor's own
        // setup doesn't override them); the web layer pads with env(safe-area-inset-*)
        android.view.Window w = getWindow();
        w.setStatusBarColor(android.graphics.Color.TRANSPARENT);
        w.setNavigationBarColor(android.graphics.Color.TRANSPARENT);
        android.view.View decor = w.getDecorView();
        decor.setOnApplyWindowInsetsListener((v, insets) -> {
            // REAL system-bar insets -> CSS vars (no env() dependency).
            // Insets are PHYSICAL px; CSS vars are LOGICAL px — divide by density,
            // or every inset lands ~2.8x too big on modern phones (QA round 9).
            android.graphics.Insets si = insets.getInsets(
                android.view.WindowInsets.Type.systemBars() | android.view.WindowInsets.Type.displayCutout());
            float dens = getResources().getDisplayMetrics().density;
            int topCss = Math.round(si.top / dens);
            int botCss = Math.round(si.bottom / dens);
            String js = "document.documentElement.style.setProperty('--safe-top', '" + topCss + "px');"
                      + "document.documentElement.style.setProperty('--safe-bottom', '" + botCss + "px');"
                      + "var _d=document.getElementById('monthDock');if(_d)_d.offsetHeight;"
                      + "if(typeof layoutMonthGrid==='function'){layoutMonthGrid();requestAnimationFrame(function(){layoutMonthGrid();});}";
            if (bridge != null && bridge.getWebView() != null) {
                bridge.getWebView().post(() -> bridge.getWebView().evaluateJavascript(js, null));
            }
            return insets;
        });
    }

    @Override
    public void onResume() {
        super.onResume();
        if (bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().postDelayed(() -> {
                if (bridge != null && bridge.getWebView() != null) {
                    bridge.getWebView().evaluateJavascript(
                        "if(typeof window.__calResume==='function')window.__calResume();", null);
                }
            }, 400);
        }
    }

    /** Android back: let the web layer close drawer/sheets first; exit only if it reports nothing open. */
    @Override
    public void onBackPressed() {
        if (bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().evaluateJavascript(
                "(function(){ if(window.__hermesBack) return window.__hermesBack(); return 'none'; })()",
                value -> {
                    String v = value == null ? "\"none\"" : value.trim();
                    if (!v.contains("handled")) onBackPressedFallthrough();
                });
            return;
        }
        super.onBackPressed();
    }

    private void onBackPressedFallthrough() {
        super.onBackPressed();
    }
}
