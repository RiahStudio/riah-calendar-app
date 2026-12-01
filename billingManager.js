/* ============================================================
 * billingManager.js — reusable Play Billing plumbing (Riah apps)
 * ------------------------------------------------------------
 * Drop into any Capacitor app after adManager.js:
 *   <script src="billingManager.js"></script>
 * Exposes window.BillingManager.
 *
 * Entitlement model: one-time product "remove_ads" (non-consumable).
 * On purchase/restore, writes localStorage showAds="false" — adManager's
 * userEnabled() reads it (default ads ON; removal is a paid feature).
 *
 * Sideloaded builds have no Play billing connection -> available=false ->
 * the "Remove ads" drawer item stays hidden. Correct by design.
 * ============================================================ */
(function () {
  var st = { available: false, owned: false, checked: false };

  function nativeBilling() { return typeof window.Billing !== "undefined"; }

  function applyEntitlement() {
    try { localStorage.setItem("showAds", "false"); } catch (e) {}
    if (window.AdManager) window.AdManager.refresh();
  }

  function init(cb) {
    if (!nativeBilling()) {
      st.checked = true;
      if (cb) cb({ available: false, owned: false });
      return;
    }
    window.Billing.initialize().then(function (r) {
      st.available = !!r.available;
      st.owned = !!r.owned;
      st.checked = true;
      if (st.owned) applyEntitlement();
      if (cb) cb({ available: st.available, owned: st.owned });
    }).catch(function () {
      st.checked = true;
      if (cb) cb({ available: false, owned: false });
    });
  }

  function purchase(cb) {
    if (!nativeBilling()) {
      if (cb) cb({ launched: false, available: false });
      return;
    }
    window.Billing.purchase().then(function (r) {
      if (r && r.purchased) { st.owned = true; applyEntitlement(); }
      if (cb) cb(r || {});
    }).catch(function () {
      if (cb) cb({ launched: false });
    });
  }

  window.BillingManager = {
    init: init,
    purchase: purchase,
    get state() { return st; }
  };

  // Native purchase events (Play initiated outside our flow / restore)
  if (nativeBilling()) {
    window.Billing.addListener("entitlement", function (d) {
      if (d && d.owned) { st.owned = true; applyEntitlement(); }
    });
  }
})();
