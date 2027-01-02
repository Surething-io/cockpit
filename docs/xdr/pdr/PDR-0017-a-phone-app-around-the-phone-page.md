# PDR-0017 The phone app is a thin shell around /m, for Android and iOS, and holds several computers

Status: accepted · 2027-01-01

## Problem
On the phone Cockpit was a browser tab or a third-party web wrapper. Some of those stop scrolling in ways the page cannot prevent, and each address is an entry of its own: nothing says that another computer has a session waiting.

## Decision
- One Expo app in `mobile/` for Android and iOS. It shows the page each computer serves at `/m`, unchanged, so a Cockpit update reaches the phone without an app update.
- It holds several computers, like the desktop app. A thin bar above the page, on both systems, names the computer and carries a dot when another one has sessions to look at. It opens the list, where computers are added, renamed, reordered, given a new link and removed.
- A computer is added by scanning the code of Open on phone, or by pasting the same link. The code is read on the phone, without Google services.
- Any other web app can be added by its address, as in the desktop app. Only its page is loaded.
- The token is kept, in the Keychain or Keystore: the app asks every computer for its status, and the page cannot hand its cookie to the app. A token that is refused is deleted at once. Removing a computer deletes its token and its cookies.
- The page gets no access to the app. The one thing taken from it is whether it is light or dark, for the bar.
- It has the version of the npm package. Each release carries an Android APK, signed with an own key. iOS is released as source: whoever wants it builds it with an own Apple account, others add `/m` to the Home Screen.
- The list shows the app's version at its end. On Android the same rule as the desktop app on a computer without Cockpit says that there is a newer one: only if the release changes the phone app, asked from the npm package at most once a day or on a tap. The line then downloads the APK in the browser; installing it is up to the user.
- `opencockpit.dev/android` leads to the newest APK. Open on phone links to the page that explains the app, without a second code: the one shown there signs in, and two get mixed up.

## Rejected
- A native interface: every engine, tool and message type would be built a second time and fall behind the page.
- Two native projects, in Kotlin and Swift: the same screens written twice.
- An installed web page only: it holds one address, and the system's web wrapper decides how it scrolls.
- No bar on Android, where Back leads to the list: the name and the dot would be missing there, and the two systems would differ.
- iOS through TestFlight or the App Store now: it needs a paid account, and a shell around a web page may be refused, before anybody has asked for it.
- Downloading and installing updates inside the app: Android wants an extra permission for it, and the browser already does it.
- A system notification about a newer version: it needs a permission as well, for something that can wait until the list is open.

## Cost
Every release has a new APK, also when the phone app did not change. Losing the release key means that everybody has to install the app anew. An own toolchain and dependencies next to the root package. Up to three pages stay in memory. Every computer is asked every 20 seconds while the app is in front. Cookies ignore the port, so two Cockpits on one host name sign each other out; the app signs in again with the token when the page is opened anew. No notifications: on iOS they need a push service that somebody has to run.

## Verified by
- `desktop/src/machines.test.mjs` for what links, answers and names mean; both apps use that module. `mobile/src/release.test.mjs` for when a newer version is offered. The rest of the app has only a type check (`npm run types`).
- By hand on an Android emulator and an iOS simulator against stub servers. There is no automated app test.

## Revisit when
People need to be told about a waiting session while the app is closed, or iPhone users ask for an app they can install.

## Related
- [PDR-0015](PDR-0015-desktop-app-shows-several-computers.md)
