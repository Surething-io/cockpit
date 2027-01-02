The OpenCockpit desktop app for macOS and Windows gives Cockpit its own window and Dock / Start-menu entry. One window can hold the Cockpit of several computers: this one, and others you reach over [remote access](/en/docs/get-started/remote-access/). The app is not a second server. On this computer it uses your npm install, starts it when needed, and leaves it running when you close the window.

## Install

If Cockpit runs on this computer, install it first ([Node.js 22.19.0 or later](https://nodejs.org/en/download), then `npm i -g @surething/cockpit`). Then:

```bash
cockpit app install
```

This downloads the app built for your exact Cockpit version from GitHub Releases, verifies it against the SHA-256 shipped inside the npm package, and installs it to:

| OS | Location |
|---|---|
| macOS | `~/Applications/OpenCockpit.app` |
| Windows | `%LOCALAPPDATA%\Programs\OpenCockpit`, plus a Start-menu entry |

Open it like any other app. Linux has no desktop app; install the page as a [web app (PWA)](/en/docs/get-started/quickstart/#or-install-it-as-a-web-app-pwa) instead.

### Downloading by hand

To use only the Cockpit of other computers, you need neither Node.js nor Cockpit here: download the app and [add them](#several-computers).

The `.dmg` (macOS) and `.zip` (Windows) files are also attached to every [GitHub Release](https://github.com/Surething-io/cockpit/releases), with checksums in `SHA256SUMS`. The builds are **not code-signed**, so a file downloaded through a browser is stopped once:

- **macOS**: open the app, dismiss the warning, then go to **System Settings → Privacy & Security** and click **Open Anyway**. Or run `xattr -dr com.apple.quarantine /Applications/OpenCockpit.app`.
- **Windows**: unzip it anywhere and run `OpenCockpit.exe`. In the SmartScreen dialog, click **More info → Run anyway**.

`cockpit app install` avoids this: files written by Node carry no "downloaded from the internet" mark, and the checksum check stands in for the signature.

### Building it yourself

From a source checkout:

```bash
npm run desktop:build                    # output in desktop/dist/
cockpit app install --from desktop/dist  # install that build
```

`npm run install:local` builds and installs Cockpit from the checkout and restarts a running server onto it. The app is included when its own sources changed; add `-- --desktop` to rebuild it anyway, or `-- --no-restart` to switch later with `cockpit restart`.

## What happens when you open it

1. The app reads your login shell's environment (macOS) or the registry's `PATH` (Windows), so it finds `node`, `npm` and `cockpit` the way your terminal does. Agents and terminals started by Cockpit inherit the same environment.
2. On first start it adds this computer to its list if `cockpit` is installed. If not, a start page lets you install it here (`npm install -g @surething/cockpit`) or connect to another computer. If you choose to install and Node is missing or older than 22.19, it links to the Node.js download page.
3. When it opens this computer and no server is running for your data directory (`~/.cockpit`, or `COCKPIT_HOME`), it runs `cockpit start` — the same background server you'd get from a terminal.
4. It loads `http://localhost:<port>` in its window. Later starts return to the computer you used last.

Browser tabs on the same server keep working alongside the app.

## Several computers

The rail on the left lists your computers. It starts hidden: move the pointer to the left edge of the window, where a small handle marks it, and it slides out over the page. The handle turns orange when a session on another computer needs you. To keep the rail open, click the button at its top, or use **View → Computers**.

To add a computer:

1. On that computer, turn on [remote access](/en/docs/get-started/remote-access/), then go to **Settings → Remote access** and select **Copy open link**. For a server, see [Server Deployment](/en/docs/get-started/server-deployment/).
2. In the app, click **Add computer** in the rail, paste the link, and name the computer if you like.

The link holds the access token, so treat it like a password. The app signs in with it and does not save it. If the token changes later, the computer shows **needs a new link**: copy a new one and paste it there.

- **Switch** by clicking. Pages you have opened stay as they were.
- **Reorder** by dragging, or with `Alt+↑` and `Alt+↓` on the computer that has the keyboard focus.
- **Rename** and **remove** are the buttons that appear when you point at a computer. Removing a computer only takes it off this list. This computer can also be removed and added back.
- A **number** on a computer counts the sessions to look at: unread, or waiting for your answer. A **turning ring** means sessions are running there.
- An **offline** computer opens by itself once it answers again.

### Let a session use another computer

Say it in the chat, for example "run the tests on Studio". The agent finds the computer by its name in the rail, and a card with its name and address asks whether this session may use it. Choose **Allow**.

- It applies to that session and that computer only. Other sessions, forks, and sessions it starts ask for themselves.
- The agent can start, read and stop sessions there, and those can run commands and change files. Allow it only if you would do that work there yourself.
- It ends after a day without use. To end it sooner, point at the computer in the rail and click the shield, which is there while sessions have access. Sessions already started there keep running.
- The two computers must reach each other, and [remote access](/en/docs/get-started/remote-access/) must be on at the one being used. Both need a Cockpit version with this feature.
- Only the desktop app can allow it. In a browser or on a phone the card tells you so.

## Closing and quitting

Closing the window or quitting the app leaves the server running in the background, like `cockpit start`. Stop the one on this computer from the app's **Server** menu (**Stop…**) or with `cockpit stop`. Stopping also ends running terminals and agents.

The **Server** menu also has **Restart**, **Open in Browser** and **Open Logs Folder**. The menu acts on this computer only; on other computers, use `cockpit` there.

## Look and feel

The window uses the native title bar. Its light or dark look follows **Settings → Theme** (System / Light / Dark) of the computer in front, not just the OS setting. The rail, menu and dialogs follow its **Settings → Language**.

## Updates

Updating Cockpit (`cockpit update`, or the version pill in the sidebar) does not require a new app. The app is a thin shell that rarely changes: each Cockpit release records which build of the shell it carries, and the app only offers an update when that differs from its own.

When it does:

1. You get a notification, and the app menu shows **Download Update (version)…** (**Help** menu on Windows).
2. Downloading happens in the background while you keep working.
3. Choose **Restart to Update**, or just quit the app — the new version is swapped in on quit.

Nothing downloads without asking. Tick **Download Updates Automatically** in the same menu to skip the prompt. `cockpit app update` does the same by hand.

If Cockpit is not installed on this computer, the app cannot update itself. It tells you about a new version and opens the download page.

## Uninstall

```bash
cockpit app uninstall
```

This removes the app (and its Start-menu entry on Windows). Your projects, sessions and settings in `~/.cockpit` are untouched, and Cockpit itself stays installed.

## Troubleshooting

**"OpenCockpit is not installed yet" although `cockpit` works in my terminal**

The app looks for `cockpit` on your login shell's `PATH`. If your shell setup prints errors or takes more than ten seconds to start, the app falls back to a minimal `PATH`. Check that `$SHELL -ilc 'command -v cockpit'` prints a path.

**A computer cannot be reached**

Check that it is on, that Cockpit runs there, and that both computers are connected to Tailscale. To test the address, open it in a browser on this computer.

**The server did not start**

The app shows the last lines of `cockpit start`. Click **Open logs folder** for `server.log`, or run `cockpit start` in a terminal to see the full error.

**`cockpit app install` says the install carries no desktop app checksums**

You are running Cockpit from a source checkout or a version older than 1.1.6. Update Cockpit, or build the app yourself and install it with `--from`.

**macOS says the app "is damaged and can't be opened"**

The download was blocked by Gatekeeper. Remove the quarantine mark as shown under [Downloading by hand](#downloading-by-hand), or reinstall with `cockpit app install`.
