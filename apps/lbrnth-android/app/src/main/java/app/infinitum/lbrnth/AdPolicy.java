package app.infinitum.lbrnth;

/**
 * Checks each ad request from the Labyrinth page before the native side loads anything.
 * The page sends {type, app, appId, unit, nonPersonalized}; only the configured app ID and the configured
 * ad units are accepted, so the page cannot load arbitrary units through this app.
 */
public final class AdPolicy {
    private AdPolicy() {}

    /** Returns null when the request is allowed, otherwise a short reason. */
    public static String check(String type, String appId, String unit,
                               String expectedAppId, String bannerUnit, String interstitialUnit) {
        if (type == null) return "missing type";
        switch (type) {
            case "consent-request":
            case "banner-hide":
            case "privacy-options":
                return null;
            case "banner":
                if (!bannerUnit.equals(unit)) return "unit not allowed";
                break;
            case "interstitial":
                if (!interstitialUnit.equals(unit)) return "unit not allowed";
                break;
            default:
                return "unknown type";
        }
        if (appId != null && !expectedAppId.equals(appId)) return "app id mismatch";
        return null;
    }

    /**
     * Non-personalized unless the host has a recorded personalized-ads choice. This app records none yet,
     * so every request is non-personalized.
     */
    public static boolean nonPersonalized(boolean personalizedChoiceRecorded) {
        return !personalizedChoiceRecorded;
    }
}
