package app.infinitum.lbrnth;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class UrlPolicyTest {
    private static final String HOME = "https://labyrinth.example.test/labyrinth";

    @Test
    public void sameHttpsHostStaysInApp() {
        assertTrue(UrlPolicy.inApp("https://labyrinth.example.test/labyrinth/repo?x=1", HOME, false));
    }

    @Test
    public void otherHostsLeaveTheApp() {
        assertFalse(UrlPolicy.inApp("https://evil.example.test/labyrinth", HOME, false));
        assertFalse(UrlPolicy.inApp("https://labyrinth.example.test.evil.test/", HOME, false));
    }

    @Test
    public void plainHttpIsRefusedInRelease() {
        assertFalse(UrlPolicy.inApp("http://labyrinth.example.test/labyrinth", HOME, false));
        assertFalse(UrlPolicy.inApp("http://127.0.0.1:3000/labyrinth", "http://127.0.0.1:3000/labyrinth", false));
    }

    @Test
    public void localhostHttpAllowedOnlyForDebug() {
        assertTrue(UrlPolicy.inApp("http://127.0.0.1:3000/labyrinth", "http://127.0.0.1:3000/labyrinth", true));
    }

    @Test
    public void emptyOrBadInputIsRefused() {
        assertFalse(UrlPolicy.inApp(HOME, "", false));
        assertFalse(UrlPolicy.inApp("not a url ::", HOME, false));
        assertFalse(UrlPolicy.inApp(null, HOME, false));
        assertFalse(UrlPolicy.inApp("javascript:alert(1)", HOME, false));
    }
}
