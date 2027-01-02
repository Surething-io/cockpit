The OpenCockpit phone app lets you check progress, reply and start sessions from an Android phone. It opens the phone page of the Cockpit on your computer, so sessions and files stay on that computer, and one app holds several computers. There is no installable iPhone build yet: see [On an iPhone](#on-an-iphone).

## Install on Android

Scan the code with your phone to download the app, or open [opencockpit.dev/android](https://opencockpit.dev/android) in the phone's browser:

![QR code to download the Android app](/android-qr.svg)

1. Open the APK once it has downloaded.
2. The first time, Android asks whether your browser may **install unknown apps**. Allow it, go back and continue.
3. Some phones show one more warning or a security scan, because the app does not come from a store. Make sure you downloaded it from the address above, then continue.

The app needs Android 7 or later on a 64-bit ARM phone. It is not in an app store: the files are attached to each [GitHub Release](https://github.com/Surething-io/cockpit/releases), with checksums in `SHA256SUMS`.

## Connect to your computer

1. Start Cockpit on your computer and turn on [remote access](/en/docs/get-started/remote-access/). With Tailscale, install it on the phone too and join the same tailnet.
2. On the computer, click **Open on phone** in the project top bar of Cockpit. It shows a QR code.
3. In the phone app, tap **Scan the code** and point at it.

If you can't scan, open **Settings → Remote access** on the computer, click **Copy open link**, send it to the phone and tap **Paste an open link** in the app. The code and the link hold the access token, so treat them like a password.

> These are two different codes: the one on this page downloads the app, the one in Cockpit connects it to your computer.

## Several computers

The thin bar at the top names the current computer. Tap it to open the list. An orange dot on the bar means that another computer has sessions to look at.

- **Add**: tap **+** at the top right of the list, then scan or paste a link. The address of another web app works too.
- **Switch**: tap a computer. The last three pages you opened stay as you left them.
- **Rename, reorder, remove**: tap **⋯** next to a computer. Removing one only signs the app out; nothing on that computer changes.
- **Needs a new link**: the access token of that computer has changed. Scan its code again.

## Updating

Most Cockpit updates only need the computer: the phone page changes with it, and the app stays as it is.

When there is a newer app, **Download version …** appears at the bottom of the list. Tap it, then open the APK to install it over the old one. Your computers and sign-ins are kept. Otherwise that line shows the version you have; tap it to check for updates.

## On an iPhone

Open the Cockpit link in Safari, then choose **Share → Add to Home Screen** to open it like an app.

The iOS app is released as source only. With a Mac and an Apple account you can [build it and install it on your own iPhone](https://github.com/Surething-io/cockpit/blob/main/mobile/README.md#on-your-own-iphone).

## Troubleshooting

**Nothing downloads after scanning**

Some apps block installers in their built-in browser. Open [opencockpit.dev/android](https://opencockpit.dev/android) in the phone's own browser instead.

**The download is slow or fails**

The file is hosted on GitHub, which some networks reach poorly. Try another network, or download it on a computer and copy it to the phone.

**Android won't install it**

Search the system settings for **Install unknown apps** and allow the browser or file manager you open the APK with. Some phones also have an install protection that has to be off while you install.

**It conflicts with an installed app, or the signatures don't match**

The phone has a version you built yourself, signed with another key. Uninstall it first, then add your computers again.

**It can't reach the computer**

Check that the computer is on, that Cockpit is running, and that the phone is on the same tailnet. More in [Remote access](/en/docs/get-started/remote-access/#stop-and-troubleshoot).
