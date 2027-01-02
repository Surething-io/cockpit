import { readFileSync } from 'fs';
import { join } from 'path';
import type { ExpoConfig } from 'expo/config';

// The version of the npm package, like the desktop app: one release has one number.
const { version } = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as { version: string };
const [major, minor, patch] = version.split(/[.-]/).map(Number);

const config: ExpoConfig = {
  name: 'OpenCockpit',
  slug: 'opencockpit',
  version,
  // What this build was made from, to tell whether a release changes the app (src/release.mjs).
  extra: { shellHash: process.env.SHELL_HASH },
  orientation: 'default',
  icon: './assets/icon.png',
  userInterfaceStyle: 'automatic',
  ios: {
    // Apple gives an identifier to one account only, so whoever builds the app needs an own one.
    bundleIdentifier: process.env.IOS_BUNDLE_ID || 'dev.opencockpit.mobile',
    supportsTablet: true,
    infoPlist: {
      // A Cockpit on the same network is often plain http. The app itself asks it for its status too.
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: true },
      // The languages of src/strings.ts: iOS tells an app only about a language it says it has.
      CFBundleLocalizations: ['en', 'zh-Hans'],
      NSLocalNetworkUsageDescription: 'OpenCockpit connects to Cockpit on your computer.',
    },
  },
  android: {
    package: 'dev.opencockpit.mobile',
    versionCode: major * 1_000_000 + minor * 1_000 + patch,
    adaptiveIcon: {
      foregroundImage: './assets/icon-foreground.png', monochromeImage: './assets/icon-foreground.png', backgroundColor: '#18181b',
    },
    predictiveBackGestureEnabled: false,
    // The template and expo-secure-store ask for these; nothing here uses them.
    blockedPermissions: [
      'android.permission.SYSTEM_ALERT_WINDOW', 'android.permission.VIBRATE',
      'android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE',
      'android.permission.USE_BIOMETRIC', 'android.permission.USE_FINGERPRINT',
    ],
  },
  plugins: [
    'expo-system-ui',
    ['expo-secure-store', { faceIDPermission: false }],
    // The page's image picker offers the camera too; iOS ends an app that lacks these texts.
    ['expo-camera', {
      cameraPermission: 'Scan the code of a computer, or take a photo to attach to a message.',
      microphonePermission: 'Record a video to attach to a message.',
      recordAudioAndroid: false,
    }],
    './plugins/withConsumedInsets',
    './plugins/withoutImageDecoders',
    ['expo-build-properties', {
      android: {
        usesCleartextTraffic: true,
        useDayNightTheme: true,
        buildArchs: ['arm64-v8a'],
        enableMinifyInReleaseBuilds: true,
        enableShrinkResourcesInReleaseBuilds: true,
        // Compresses the native libraries: half the download, for more room once installed. A store
        // compresses by itself, so turn it off for one.
        useLegacyPackaging: true,
      },
    }],
  ],
};

export default config;
