plugins {
    id("com.android.application")
}

// Labyrinth host app. The /labyrinth page runs in a WebView; ads come from Google AdMob through the
// InfinitumAds bridge (see docs/LBRNTH-BUILD.md, Mobile ads). Ad IDs are Google TEST ids until production
// ids are supplied (packages/lbrnth/src/ads.ts). Pass the Labyrinth page URL with -PlabyrinthUrl=https://...
val labyrinthUrl: String = (findProperty("labyrinthUrl") as String?) ?: ""

android {
    namespace = "app.infinitum.lbrnth"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.infinitum.lbrnth"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
        buildConfigField("String", "LABYRINTH_URL", "\"$labyrinthUrl\"")
        // TEST ids (Google). Replace with the LABYRINTH production ids when they exist.
        buildConfigField("String", "ADMOB_APP_ID", "\"ca-app-pub-3940256099942544~3347511713\"")
        buildConfigField("String", "ADMOB_BANNER_ID", "\"ca-app-pub-3940256099942544/6300978111\"")
        buildConfigField("String", "ADMOB_INTERSTITIAL_ID", "\"ca-app-pub-3940256099942544/1033173712\"")
    }

    buildTypes {
        debug {
            isDebuggable = true
        }
        release {
            isMinifyEnabled = false
            // No signing config: release keys are supplied by the operator and never committed.
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures { buildConfig = true }
}

dependencies {
    implementation("androidx.core:core:1.16.0")
    // Pinned to the versions the veil-android graph already resolves and caches.
    implementation("androidx.lifecycle:lifecycle-runtime:2.8.7")
    implementation("androidx.profileinstaller:profileinstaller:1.3.1")
    implementation("com.google.android.gms:play-services-ads:24.7.0")
    implementation("com.google.android.ump:user-messaging-platform:3.2.0")
    testImplementation("junit:junit:4.13.2")
}
