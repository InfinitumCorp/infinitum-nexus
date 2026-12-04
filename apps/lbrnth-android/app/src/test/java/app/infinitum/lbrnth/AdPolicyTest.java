package app.infinitum.lbrnth;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class AdPolicyTest {
    private static final String APP = "ca-app-pub-3940256099942544~3347511713";
    private static final String BANNER = "ca-app-pub-3940256099942544/6300978111";
    private static final String INTER = "ca-app-pub-3940256099942544/1033173712";

    private static String check(String type, String appId, String unit) {
        return AdPolicy.check(type, appId, unit, APP, BANNER, INTER);
    }

    @Test
    public void consentAndHideNeedNoUnit() {
        assertNull(check("consent-request", APP, null));
        assertNull(check("banner-hide", null, null));
        assertNull(check("privacy-options", APP, null));
    }

    @Test
    public void configuredUnitsAreAllowed() {
        assertNull(check("banner", APP, BANNER));
        assertNull(check("interstitial", APP, INTER));
    }

    @Test
    public void otherUnitsAreRefused() {
        assertEquals("unit not allowed", check("banner", APP, INTER));
        assertEquals("unit not allowed", check("interstitial", APP, BANNER));
        assertEquals("unit not allowed", check("banner", APP, "ca-app-pub-7308175971826620/1111111111"));
    }

    @Test
    public void wrongAppIdIsRefused() {
        assertEquals("app id mismatch", check("banner", "ca-app-pub-7308175971826620~8759597812", BANNER));
    }

    @Test
    public void unknownOrMissingTypeIsRefused() {
        assertEquals("unknown type", check("video", APP, BANNER));
        assertEquals("missing type", check(null, APP, BANNER));
    }

    @Test
    public void adsAreNonPersonalizedUnlessAChoiceIsRecorded() {
        assertTrue(AdPolicy.nonPersonalized(false));
        assertFalse(AdPolicy.nonPersonalized(true));
    }
}
