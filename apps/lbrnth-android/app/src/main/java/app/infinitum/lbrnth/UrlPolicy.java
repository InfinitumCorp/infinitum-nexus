package app.infinitum.lbrnth;

import java.net.URI;
import java.util.Locale;

/** Decides which URLs the Labyrinth WebView may load itself. Everything else opens outside the app. */
public final class UrlPolicy {
    private UrlPolicy() {}

    /**
     * @param url        the requested URL
     * @param labyrinth  the configured Labyrinth page URL (https in release)
     * @param allowLocal true only in debug builds: plain http to localhost for development
     */
    public static boolean inApp(String url, String labyrinth, boolean allowLocal) {
        if (url == null || labyrinth == null || labyrinth.isEmpty()) return false;
        try {
            URI target = new URI(url);
            URI home = new URI(labyrinth);
            String scheme = target.getScheme() == null ? "" : target.getScheme().toLowerCase(Locale.ROOT);
            String host = target.getHost() == null ? "" : target.getHost().toLowerCase(Locale.ROOT);
            String homeHost = home.getHost() == null ? "" : home.getHost().toLowerCase(Locale.ROOT);
            if (host.isEmpty() || homeHost.isEmpty()) return false;
            if (!host.equals(homeHost)) return false;
            if (scheme.equals("https")) return true;
            return allowLocal && scheme.equals("http") && (host.equals("localhost") || host.equals("127.0.0.1"));
        } catch (Exception e) {
            return false;
        }
    }
}
