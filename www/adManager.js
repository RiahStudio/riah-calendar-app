/* ============================================================
 * adManager.js — reusable AdMob plumbing for Riah apps
 * ------------------------------------------------------------
 * Drop into any Capacitor app: <script src="adManager.js"></script>
 * BEFORE the app script. Exposes window.AdManager.
 *
 * GO-LIVE CHECKLIST (swap the TEST ids for real ones):
 *   1. Create an AdMob account (admob.google.com), register the app.
 *   2. Copy the App ID  -> AD_CONFIG.appId   (and strings.xml admob_app_id)
 *   3. Copy the unit IDs -> AD_CONFIG.bannerUnit / interstitialUnit
 *   4. Set AD_CONFIG.testMode = false
 *   5. Rebuild. Play Store: declare ads + privacy policy + ad ID.
 *
 * The app's own settings toggle ("Show occasional ads") flips
 * localStorage key "showAds" -> "false" to disable.
 * ============================================================ */
(function () {
  var AD_CONFIG = {
    enabled: true,                                   // master switch
    testMode: false,                                  // false when real units are in
    appId: "ca-app-pub-3940256099942544~3347511713", // Google test app id: swap in your own
    bannerUnit: "ca-app-pub-3940256099942544/6300978111",        // Google test banner: swap in your own
    interstitialUnit: "ca-app-pub-3940256099942544/1033173712",  // TEST interstitial
    minUseMs: 60000,     // no ads in the first minute of a session (calendar apps are quick-use)
    maxPerSession: 1,    // "very rarely": max 1 banner impression per session
    views: ["agenda", "tasks"] // only these views may show the banner (month/week/day/year stay clean)
  };

  var st = { inited: false, sessionStart: Date.now(), shown: 0, visible: false };

  function nativeAds() { return typeof window.Ads !== "undefined"; }
  // PAID REMOVAL FLAG: there is no free toggle. Ads are always on for free
  // users; localStorage "showAds" === "false" is set ONLY by a paid
  // remove-ads purchase (Play Billing writes it at store launch; for now a
  // test path sets it directly). Default = ads on.
  function userEnabled() {
    try { return localStorage.getItem("showAds") !== "false"; } catch (e) { return true; }
  }

  function init() {
    if (!AD_CONFIG.enabled || !nativeAds()) return;
    window.Ads.initialize({ appId: AD_CONFIG.appId, testMode: AD_CONFIG.testMode })
      .then(function () { st.inited = true; })
      .catch(function () { st.inited = false; });
  }

  // Called by the app on every view change. Enforces: allowed view +
  // warm session + under cap + user enabled.
  function onViewChange(view) {
    if (!st.inited || !userEnabled()) { hide(); return; }
    var warm = (Date.now() - st.sessionStart) >= AD_CONFIG.minUseMs;
    var underCap = st.shown < AD_CONFIG.maxPerSession;
    if (AD_CONFIG.views.indexOf(view) !== -1 && warm && underCap) {
      showBanner();
    } else {
      hide();
    }
  }

  function showBanner() {
    if (st.visible) return;
    window.Ads.loadBanner({ unitId: AD_CONFIG.bannerUnit }).then(function () {
      return window.Ads.showBanner();
    }).then(function (r) {
      if (r && r.shown) {
        st.visible = true;
        st.shown++;
        document.body.classList.add("ad-space");
      }
    }).catch(function () {});
  }

  function hide() {
    if (!st.visible) return;
    window.Ads.hideBanner().then(function () {
      st.visible = false;
      document.body.classList.remove("ad-space");
    }).catch(function () {});
  }

  // re-evaluate after the user flips the settings toggle
  function refresh() { onViewChange(lastView); }
  var lastView = null;
  function track(view) { lastView = view; onViewChange(view); }

  window.AdManager = { init: init, track: track, refresh: refresh, config: AD_CONFIG };
})();
