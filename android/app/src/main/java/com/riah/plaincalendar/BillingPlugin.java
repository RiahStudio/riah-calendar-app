package com.riah.plaincalendar;

import android.app.Activity;
import android.content.Context;

import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.PurchasesUpdatedListener;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.List;

/**
 * Minimal Play Billing plumbing for one-time (non-consumable) products.
 * Reusable pattern for any future app. The only product used today is the
 * remove-ads unlock ("remove_ads", one-time). Entitlement is reported back to
 * the JS layer, which persists localStorage showAds=false (adManager reads it).
 *
 * NOTE: billing only works when the app is installed from Google Play
 * (sideloaded APKs have no billing connection -> available=false). On a
 * sideload, the "Remove ads" drawer item stays hidden — correct behavior.
 */
@CapacitorPlugin(name = "Billing")
public class BillingPlugin extends Plugin implements PurchasesUpdatedListener {
    private static final String SKU_REMOVE_ADS = "remove_ads";

    private BillingClient billing;
    private boolean connected = false;
    private boolean owned = false;

    private void ensureClient(Context ctx) {
        if (billing == null) {
            billing = BillingClient.newBuilder(ctx)
                    .setListener(this)
                    .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
                    .build();
        }
    }

    /** Connect + report {available, owned}. */
    @PluginMethod
    public void initialize(final PluginCall call) {
        ensureClient(getContext());
        if (connected) {
            replyAvailability(call);
            return;
        }
        billing.startConnection(new BillingClientStateListener() {
            @Override public void onBillingSetupFinished(BillingResult result) {
                connected = result.getResponseCode() == BillingClient.BillingResponseCode.OK;
                if (connected) {
                    queryOwned(call);
                } else {
                    JSObject ret = new JSObject();
                    ret.put("available", false);
                    ret.put("owned", false);
                    call.resolve(ret);
                }
            }
            @Override public void onBillingServiceDisconnected() {
                connected = false;
            }
        });
    }

    private void queryOwned(final PluginCall call) {
        billing.queryPurchasesAsync(
                QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.INAPP).build(),
                (result, purchases) -> {
                    owned = false;
                    if (purchases != null) {
                        for (Purchase p : purchases) {
                            if (p.getPurchaseState() == Purchase.PurchaseState.PURCHASED
                                    && p.getProducts().contains(SKU_REMOVE_ADS)) {
                                owned = true;
                                break;
                            }
                        }
                    }
                    replyAvailability(call);
                });
    }

    private void replyAvailability(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("available", connected);
        ret.put("owned", owned);
        call.resolve(ret);
    }

    /** Launch the Google purchase sheet for remove_ads. */
    @PluginMethod
    public void purchase(final PluginCall call) {
        if (!connected || billing == null) {
            JSObject ret = new JSObject();
            ret.put("launched", false);
            ret.put("available", false);
            call.resolve(ret);
            return;
        }
        QueryProductDetailsParams params = QueryProductDetailsParams.newBuilder()
                .setProductList(java.util.Collections.singletonList(
                        QueryProductDetailsParams.Product.newBuilder()
                                .setProductId(SKU_REMOVE_ADS)
                                .setProductType(BillingClient.ProductType.INAPP)
                                .build()))
                .build();
        billing.queryProductDetailsAsync(params, (result, details) -> {
            java.util.List<ProductDetails> list = details == null ? null : details.getProductDetailsList();
            if (result.getResponseCode() != BillingClient.BillingResponseCode.OK || list == null || list.isEmpty()) {
                JSObject ret = new JSObject();
                ret.put("launched", false);
                ret.put("available", connected);
                call.resolve(ret);
                return;
            }
            ProductDetails sku = list.get(0);
            Activity a = getActivity();
            if (a == null) {
                JSObject ret = new JSObject();
                ret.put("launched", false);
                call.resolve(ret);
                return;
            }
            BillingFlowParams flow = BillingFlowParams.newBuilder().setProductDetailsParamsList(
                    java.util.Collections.singletonList(
                            BillingFlowParams.ProductDetailsParams.newBuilder()
                                    .setProductDetails(sku)
                                    .build()))
                    .build();
            BillingResult launch = billing.launchBillingFlow(a, flow);
            JSObject ret = new JSObject();
            ret.put("launched", launch.getResponseCode() == BillingClient.BillingResponseCode.OK);
            ret.put("available", connected);
            ret.put("owned", owned);
            call.resolve(ret);
        });
    }

    /** Purchase updates (Google Play service + our own flow). */
    @Override
    public void onPurchasesUpdated(BillingResult result, List<Purchase> purchases) {
        if (purchases == null) return;
        boolean nowOwned = false;
        for (Purchase p : purchases) {
            if (p.getPurchaseState() == Purchase.PurchaseState.PURCHASED
                    && p.getProducts().contains(SKU_REMOVE_ADS)) {
                nowOwned = true;
            }
        }
        if (nowOwned && !owned) {
            owned = true;
            JSObject ret = new JSObject();
            ret.put("purchased", true);
            ret.put("owned", true);
            notifyListeners("entitlement", ret);
        }
    }
}
