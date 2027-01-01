# OpenCockpit for phones

A thin Expo app around `/m`, the phone page every Cockpit already serves. The chat, its gestures and
its updates belong to that page; the app keeps the list of computers, switches between them, says how
each is doing and opens outside links in the browser. The page gets no access to native code; the app
only takes one word from it, `light` or `dark`. Why it is built this way:
[PDR-0017](../docs/xdr/pdr/PDR-0017-a-phone-app-around-the-phone-page.md).

What a link, a status answer and a name mean is shared with the desktop app
(`../desktop/src/machines.mjs`). Tokens are kept in the Keychain / Keystore, never in the list.

Its dependencies are separate from the root package (not an npm workspace). `android/` and `ios/`
are generated from `app.config.ts` and not committed.

```bash
npm install
npm run types
npm run apk -- --debug-key   # dist/OpenCockpit-<version>-android-debug.apk, for an emulator
npx expo run:ios --configuration Release --no-bundler --device "iPhone 17"   # simulator
```

The version is the one of the npm package. A release (`.github/workflows/publish.yml`) builds
`OpenCockpit-<version>-android.apk` next to the desktop app and signs it with the release key, from the
repository secrets `ANDROID_KEYSTORE_BASE64` and `ANDROID_KEYSTORE_PASSWORD`. Without that key no update
can be installed over an earlier release, so it is kept outside the repository as well. iOS is
released as source only.

On Android the app says when there is a newer one: it compares the fingerprint it was built with
(`../desktop/scripts/shellHash.mjs`) with the one the newest npm package records in
`desktop-checksums.json`, so a release that leaves the app alone is not offered. A build with
uncommitted changes, or without `npm run apk`, does not ask.

## On your own iPhone

Needs a Mac with Xcode and an Apple account; a free one will do. Add the account in Xcode → Settings →
Accounts, connect the iPhone and turn on its Developer Mode. Then, with an identifier of your own:

```bash
npm install
export IOS_BUNDLE_ID=com.example.cockpit
npx expo prebuild --platform ios --clean
npx expo run:ios --configuration Release --no-bundler --device
```

Before the first start, trust the certificate on the iPhone: Settings → General → VPN & Device
Management. With a free account the app stops opening after 7 days; run the last command again.
Without a Mac, open `/m` in Safari and add it to the Home Screen.

Needs JDK 21 and the Android SDK, or Xcode. Use `npx expo install <package>` to add a dependency, so
that its version fits the SDK.
