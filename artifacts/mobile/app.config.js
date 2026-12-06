module.exports = ({ config }) => ({
  ...config,
  name: "Hadaf",
  slug: "mobile",
  version: "1.0.4",
  orientation: "portrait",
  icon: "./assets/images/icon.png",
  scheme: "mobile",
  userInterfaceStyle: "light",
  newArchEnabled: true,
  splash: {
    image: "./assets/images/splash-icon.png",
    resizeMode: "contain",
    backgroundColor: "#ffffff",
  },
  ios: {
    supportsTablet: false,
    bundleIdentifier: "in.co.hadaf.app",
    buildNumber: config.ios?.buildNumber || "1",
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
      NSFamilyControlsUsageDescription:
        "Hadaf uses Screen Time to show your most-used apps and block distracting apps during focus sessions.",
    },
    entitlements: {
      "com.apple.developer.family-controls": true,
      "com.apple.security.application-groups": ["group.in.co.hadaf.app"],
    },
  },
  android: {
    versionCode: config.android?.versionCode || 35,
    softwareKeyboardLayoutMode: "resize",
    usesCleartextTraffic: true,
    adaptiveIcon: {
      foregroundImage: "./assets/images/android-icon-foreground.png",
      backgroundImage: "./assets/images/android-icon-background.png",
      monochromeImage: "./assets/images/android-icon-monochrome.png",
      backgroundColor: "#ffffff",
    },
    package: "in.co.hadaf.app",
    permissions: [
      "android.permission.PACKAGE_USAGE_STATS",
      "android.permission.FOREGROUND_SERVICE",
      "android.permission.FOREGROUND_SERVICE_SPECIAL_USE",
      "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.RECEIVE_BOOT_COMPLETED",
      "android.permission.VIBRATE",
      "android.permission.POST_NOTIFICATIONS",
    ],
  },
  web: {
    favicon: "./assets/images/favicon.png",
  },
  plugins: [
    "expo-dev-client",
    [
      "expo-router",
      {
        origin: "https://replit.com/",
      },
    ],
    "expo-font",
    "expo-web-browser",
    "./modules/hadaf-native/plugin.js",
    [
      "expo-build-properties",
      {
        ios: {
          deploymentTarget: "16.0",
        },
        android: {
          enableProguardInReleaseBuilds: true,
          enableShrinkResourcesInReleaseBuilds: true,
          extraProguardRules: [
            "-keep class com.hadaf.hadafnative.** { *; }",
            "-keep class expo.modules.** { *; }",
            "-keep class com.revenuecat.** { *; }",
            "-keep class com.swmansion.reanimated.** { *; }",
            "-dontwarn com.facebook.react.**",
            "-dontwarn expo.modules.**",
          ].join("\n"),
          packagingOptions: {
            exclude: ["META-INF/versions/9/OSGI-INF/MANIFEST.MF"],
          },
        },
      },
    ],
  ],
  experiments: {
    typedRoutes: true,
    reactCompiler: true,
  },
  extra: {
    ...(config?.extra || {}),
  },
});
