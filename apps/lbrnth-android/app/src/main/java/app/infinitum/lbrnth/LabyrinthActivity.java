package app.infinitum.lbrnth;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;

import com.google.ads.mediation.admob.AdMobAdapter;
import com.google.android.gms.ads.AdRequest;
import com.google.android.gms.ads.AdSize;
import com.google.android.gms.ads.AdView;
import com.google.android.gms.ads.FullScreenContentCallback;
import com.google.android.gms.ads.LoadAdError;
import com.google.android.gms.ads.MobileAds;
import com.google.android.gms.ads.interstitial.InterstitialAd;
import com.google.android.gms.ads.interstitial.InterstitialAdLoadCallback;
import com.google.android.ump.ConsentDebugSettings;
import com.google.android.ump.ConsentForm;
import com.google.android.ump.ConsentInformation;
import com.google.android.ump.ConsentRequestParameters;
import com.google.android.ump.FormError;
import com.google.android.ump.UserMessagingPlatform;

import org.json.JSONObject;

/**
 * Hosts the Labyrinth /labyrinth page in a WebView and serves its ads through the InfinitumAds bridge
 * (window.InfinitumAds.postMessage(json); the page listens for window.infinitumAdsConsent(state)).
 * No ad is requested until Google's User Messaging Platform reports that ads may be requested.
 */
public final class LabyrinthActivity extends Activity {
    private static final String BRIDGE = "InfinitumAds";

    private WebView web;
    private FrameLayout bannerSlot;
    private AdView banner;
    private InterstitialAd interstitial;
    private ConsentInformation consent;
    private boolean canRequestAds = false;
    private boolean privacyOptionsRequired = false;
    private final Handler main = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        String url = BuildConfig.LABYRINTH_URL;
        if (url == null || url.isEmpty()) {
            TextView msg = new TextView(this);
            msg.setText(R.string.not_configured);
            msg.setGravity(Gravity.CENTER);
            msg.setPadding(48, 48, 48, 48);
            setContentView(msg);
            return;
        }

        FrameLayout root = new FrameLayout(this);
        web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.addJavascriptInterface(new Bridge(), BRIDGE);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String target = request.getUrl().toString();
                if (UrlPolicy.inApp(target, BuildConfig.LABYRINTH_URL, BuildConfig.DEBUG)) return false;
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(target)));
                return true;
            }
        });
        bannerSlot = new FrameLayout(this);
        bannerSlot.setVisibility(View.GONE);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        FrameLayout.LayoutParams slotParams = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM);
        root.addView(bannerSlot, slotParams);
        setContentView(root);
        web.loadUrl(url);
        requestConsent();
    }

    private void requestConsent() {
        ConsentRequestParameters params = new ConsentRequestParameters.Builder().setTagForUnderAgeOfConsent(false).build();
        consent = UserMessagingPlatform.getConsentInformation(this);
        consent.requestConsentInfoUpdate(this, params, () -> {
            UserMessagingPlatform.loadAndShowConsentFormIfRequired(this, (FormError error) -> refreshConsent());
            refreshConsent();
        }, (FormError error) -> refreshConsent());
    }

    private void refreshConsent() {
        canRequestAds = consent != null && consent.canRequestAds();
        privacyOptionsRequired = consent != null
                && consent.getPrivacyOptionsRequirementStatus() == ConsentInformation.PrivacyOptionsRequirementStatus.REQUIRED;
        if (canRequestAds) MobileAds.initialize(this, status -> { });
        pushConsent();
    }

    private void pushConsent() {
        try {
            JSONObject state = new JSONObject();
            state.put("canRequestAds", canRequestAds);
            state.put("nonPersonalized", AdPolicy.nonPersonalized(false));
            state.put("privacyOptionsRequired", privacyOptionsRequired);
            String js = "window.infinitumAdsConsent && window.infinitumAdsConsent(" + state + ")";
            main.post(() -> { if (web != null) web.evaluateJavascript(js, null); });
        } catch (Exception ignored) {
        }
    }

    private void showBanner(String unit) {
        if (banner == null) {
            banner = new AdView(this);
            banner.setAdUnitId(unit);
            banner.setAdSize(AdSize.BANNER);
            bannerSlot.addView(banner);
        }
        banner.loadAd(adRequest());
        bannerSlot.setVisibility(View.VISIBLE);
    }

    private void hideBanner() {
        bannerSlot.setVisibility(View.GONE);
    }

    private void showInterstitial(String unit) {
        InterstitialAd.load(this, unit, adRequest(), new InterstitialAdLoadCallback() {
            @Override
            public void onAdLoaded(InterstitialAd ad) {
                interstitial = ad;
                ad.show(LabyrinthActivity.this);
            }

            @Override
            public void onAdFailedToLoad(LoadAdError error) {
                interstitial = null;
            }
        });
    }

    /** Non-personalized requests only, until a personalized-ads choice is recorded (see AdPolicy). */
    private AdRequest adRequest() {
        AdRequest.Builder b = new AdRequest.Builder();
        if (AdPolicy.nonPersonalized(false)) {
            android.os.Bundle extras = new android.os.Bundle();
            extras.putString("npa", "1");
            b.addNetworkExtrasBundle(AdMobAdapter.class, extras);
        }
        return b.build();
    }

    /** Receives JSON messages from the Labyrinth page. Called on a WebView thread. */
    private final class Bridge {
        @JavascriptInterface
        public void postMessage(String json) {
            try {
                JSONObject m = new JSONObject(json);
                String type = m.optString("type", null);
                String appId = m.has("appId") ? m.optString("appId") : null;
                String unit = m.has("unit") ? m.optString("unit") : null;
                String refused = AdPolicy.check(type, appId, unit, BuildConfig.ADMOB_APP_ID,
                        BuildConfig.ADMOB_BANNER_ID, BuildConfig.ADMOB_INTERSTITIAL_ID);
                if (refused != null) return;
                main.post(() -> dispatch(type, unit));
            } catch (Exception ignored) {
            }
        }
    }

    private void dispatch(String type, String unit) {
        switch (type) {
            case "consent-request":
                requestConsent();
                break;
            case "banner":
                if (canRequestAds) showBanner(unit);
                break;
            case "banner-hide":
                hideBanner();
                break;
            case "interstitial":
                if (canRequestAds) showInterstitial(unit);
                break;
            case "privacy-options":
                if (consent != null && privacyOptionsRequired) {
                    UserMessagingPlatform.showPrivacyOptionsForm(this, (FormError error) -> refreshConsent());
                }
                break;
            default:
                break;
        }
    }

    @Override
    protected void onDestroy() {
        if (banner != null) banner.destroy();
        web = null;
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }
}
