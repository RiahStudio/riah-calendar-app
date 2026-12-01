package com.riah.plaincalendar;

import android.app.Activity;
import android.view.ViewGroup;
import android.widget.FrameLayout;
// NOTE: android.graphics.Gravity is NOT imported — the android-36 android.jar
// in this environment is missing that class (verified). Gravity.BOTTOM = 80.

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.ads.AdError;
import com.google.android.gms.ads.AdRequest;
import com.google.android.gms.ads.AdSize;
import com.google.android.gms.ads.AdView;
import com.google.android.gms.ads.FullScreenContentCallback;
import com.google.android.gms.ads.LoadAdError;
import com.google.android.gms.ads.MobileAds;
import com.google.android.gms.ads.interstitial.InterstitialAd;
import com.google.android.gms.ads.interstitial.InterstitialAdLoadCallback;

/**
 * Minimal AdMob plumbing plugin (test-mode friendly).
 * Reusable pattern for any future app: initialize, bottom banner, interstitial.
 * Real ad units are swapped via config on the JS side (adManager.js); the plugin
 * itself is unit-ID agnostic.
 *
 * NOTE: UMP consent (EU/UK) deliberately NOT wired yet — the classic
 * com.google.android.ump:ump-user-messaging-platform artifact is no longer
 * resolvable from Google Maven in this environment (group missing from the
 * master index). Add consent via AdMob console "Privacy & messaging" + a
 * current UMP coordinate before EU launch. See ADS-PLUMBING.md.
 */
@CapacitorPlugin(name = "Ads")
public class AdsPlugin extends Plugin {
    private AdView banner = null;
    private InterstitialAd interstitial = null;

    /** Initialize Mobile Ads (consent-light: no UMP yet). */
    @PluginMethod
    public void initialize(PluginCall call) {
        MobileAds.initialize(getContext(), status -> {
            JSObject ret = new JSObject();
            ret.put("initialized", true);
            call.resolve(ret);
        });
    }

    /** Preload a banner (call before showBanner). */
    @PluginMethod
    public void loadBanner(PluginCall call) {
        String unitId = call.getString("unitId", "");
        if (banner == null) {
            banner = new AdView(getContext());
            banner.setAdUnitId(unitId);
            banner.setAdSize(AdSize.BANNER);
        }
        banner.loadAd(new AdRequest.Builder().build());
        call.resolve(new JSObject().put("loaded", true));
    }

    /** Attach the banner to the bottom of the activity content view. */
    @PluginMethod
    public void showBanner(PluginCall call) {
        if (banner == null) { call.resolve(new JSObject().put("shown", false)); return; }
        detachBanner();
        Activity a = getActivity();
        if (a != null) {
            ViewGroup root = a.findViewById(android.R.id.content);
            if (root instanceof FrameLayout) {
                FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.WRAP_CONTENT,
                        80 /* Gravity.BOTTOM */);
                ((FrameLayout) root).addView(banner, lp);
            } else {
                root.addView(banner, new ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT));
            }
        }
        call.resolve(new JSObject().put("shown", true));
    }

    /** Remove the banner from the view hierarchy. */
    @PluginMethod
    public void hideBanner(PluginCall call) {
        detachBanner();
        call.resolve(new JSObject().put("hidden", true));
    }

    private void detachBanner() {
        if (banner != null && banner.getParent() != null) {
            ((ViewGroup) banner.getParent()).removeView(banner);
        }
    }

    /** Preload an interstitial. */
    @PluginMethod
    public void loadInterstitial(PluginCall call) {
        String unitId = call.getString("unitId", "");
        InterstitialAd.load(getContext(), unitId, new AdRequest.Builder().build(),
                new InterstitialAdLoadCallback() {
                    @Override public void onAdLoaded(InterstitialAd ad) {
                        interstitial = ad;
                        call.resolve(new JSObject().put("loaded", true));
                    }
                    @Override public void onAdFailedToLoad(LoadAdError err) {
                        interstitial = null;
                        JSObject ret = new JSObject();
                        ret.put("loaded", false);
                        ret.put("error", err == null ? "unknown" : err.getMessage());
                        call.resolve(ret);
                    }
                });
    }

    /** Show the loaded interstitial, if any. */
    @PluginMethod
    public void showInterstitial(PluginCall call) {
        if (interstitial == null) { call.resolve(new JSObject().put("shown", false)); return; }
        interstitial.setFullScreenContentCallback(new FullScreenContentCallback() {
            @Override public void onAdDismissedFullScreenContent() { interstitial = null; }
            @Override public void onAdFailedToShowFullScreenContent(AdError e) { interstitial = null; }
        });
        interstitial.show(getActivity());
        call.resolve(new JSObject().put("shown", true));
    }
}
