Run OpenCockpit as a systemd service on an Ubuntu server and access it through Tailscale. Project files, terminals, and agent processes stay on the server.

If Cockpit runs on your own computer, see [Remote Access from Your Computer](/en/docs/get-started/remote-access/).

## Install

Use Ubuntu with [Node.js 22.19.0 or later](https://nodejs.org/en/download), npm, Git, and OpenSSL. Install Node and npm system-wide so the systemd service user can run them.

```bash
sudo node -v
sudo npm install -g @surething/cockpit
command -v cockpit
cockpit -v
```

Create a dedicated service user and a projects directory. This example uses `/home/opencockpit/projects`.

```bash
id -u opencockpit >/dev/null 2>&1 || sudo useradd --create-home --shell /bin/bash opencockpit
sudo -u opencockpit -H mkdir -p /home/opencockpit/projects
sudo -u opencockpit -H node -v
```

Sign in to or configure your agents as this user and put projects in a directory it can access. Sessions, settings, and credentials live in `/home/opencockpit/.cockpit` by default. Anyone with the shared token can use the service account's terminal and access the same projects and sessions. [AI engines](/en/docs/agent/engines/)

## Join Tailscale

Install Tailscale on the server, run the commands below, and sign in. Join the same tailnet on your admin computer and phone. [Install Tailscale on Linux](https://tailscale.com/docs/install/linux)

```bash
sudo tailscale up
tailscale ip -4
```

Enable MagicDNS and HTTPS Certificates in Tailscale's DNS settings, then grant the Cockpit service account permission to operate the local `tailscaled` daemon. [Enable HTTPS Certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) · [Tailscale CLI](https://tailscale.com/docs/reference/tailscale-cli#set)

```bash
sudo tailscale set --operator=opencockpit
```

Use your tailnet access policy to grant the devices that need Cockpit access to the server's chosen TCP port. For HTTPS, use the port in the address you look up after deployment. Direct IP access uses `3457`. Keep the main Cockpit listener on `127.0.0.1:3457`. [Tailscale access control](https://tailscale.com/docs/features/access-control)

## Configure systemd

Create a root-readable environment file. The following command generates a token only if the file is absent.

```bash
sudo install -d -m 0750 /etc/opencockpit
sudo sh -ec '
  umask 077
  if [ ! -e /etc/opencockpit/access.env ]; then
    token=$(openssl rand -hex 32)
    printf "COCKPIT_TOKEN=%s\n" "$token" > /etc/opencockpit/access.env
  fi
'
```

Before the first start, save the service user's Tailscale DNS setting as enabled. This command only writes the settings file if it is absent. If the unit sets `COCKPIT_HOME`, point `config_dir` to the same directory.

```bash
sudo -u opencockpit -H sh -ec '
  umask 077
  config_dir="$HOME/.cockpit"
  mkdir -p "$config_dir"
  if [ ! -e "$config_dir/tailscale-dns.json" ]; then
    printf "%s\n" "{\"enabled\":true}" > "$config_dir/tailscale-dns.json"
  fi
'
```

Create the unit with `sudoedit /etc/systemd/system/opencockpit.service`. In `ExecStart`, use the system-wide absolute path returned by `command -v cockpit`.

```ini
[Unit]
Description=OpenCockpit
After=network-online.target tailscaled.service
Wants=network-online.target tailscaled.service

[Service]
User=opencockpit
WorkingDirectory=/home/opencockpit/projects
Environment=COCKPIT_HOST=127.0.0.1
EnvironmentFile=/etc/opencockpit/access.env
ExecStart=/usr/local/bin/cockpit --port 3457 --no-open
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Start Cockpit and check its local health endpoint. Cockpit reads the saved setting on the first start and after each restart, and starts Tailscale DNS once it loads the access token.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now opencockpit
sudo systemctl status opencockpit
curl -fsS http://127.0.0.1:3457/api/health
```

Look up the active HTTPS address on the server. If the command prints `starting`, wait a moment and try again. Use `sudo journalctl -u opencockpit -n 100 --no-pager` to read the service logs.

```bash
node --input-type=module -e '
  const response = await fetch("http://127.0.0.1:3457/api/tailscale-serve");
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { url, state } = await response.json();
  console.log(url ?? state);
'
```

This deployment reads `COCKPIT_TOKEN` from `/etc/opencockpit/access.env`. It takes precedence over any token saved in Cockpit Settings. To rotate it, edit the file with `sudoedit` and run `sudo systemctl restart opencockpit`. Remote devices must sign in with the new token. If you use the managed updater below, load the same new token in both services.

### Optional: manage Settings through an SSH tunnel

Use port forwarding from your admin computer to see connected devices, configure direct IP access, or show a QR code in Settings. Substitute your own SSH account and the server's Tailscale IP. Make sure the server allows local port forwarding. [SSH over Tailscale](https://tailscale.com/docs/reference/ssh-over-tailscale)

```bash
ssh -N -L 127.0.0.1:13457:127.0.0.1:3457 admin@100.101.102.103
```

Keep the SSH connection open and visit `http://127.0.0.1:13457` in your browser. Open **Settings → Remote access**. To enable direct IP access, choose the server address reported by `tailscale ip -4` and select **Enable IP access**.

### Use existing Codex and Claude history

If the service account should use agent data outside its own home directory, set the agent directories in the unit's `[Service]` section. Use absolute paths:

```ini
Environment=CODEX_HOME=/home/alice/.codex
Environment=CLAUDE_CONFIG_DIR=/home/alice/.claude
```

Cockpit passes these settings to the agent subprocesses and reads history from `CODEX_HOME/sessions` and `CLAUDE_CONFIG_DIR/projects`. Unset variables default to `.codex` and `.claude` under the service account's home. Cockpit's own data directory is unchanged.

These settings do not change the Unix user. Grant the service account directory traversal and transcript read access for history. Resuming sessions also requires write access to the agent state and working credentials. Sharing the full directories can give the service account access to your login credentials, so only do this for a trusted service and avoid making credentials world-readable. After editing the unit, run `sudo systemctl daemon-reload` and `sudo systemctl restart opencockpit`.

## Open on your phone

From another device on the tailnet, check `/api/health` using the address you looked up after deployment or found in Settings. This example uses the HTTPS domain. Substitute your own address and keep the port if one is shown. A request without a token should return `401`.

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://cockpit.example-tailnet.ts.net/api/health
```

To sign in for the first time, open `https://YOUR_DOMAIN/?token=YOUR_ACCESS_TOKEN` in the browser, including the port when shown. Use the token from the service's `/etc/opencockpit/access.env`. Then open a session to check live output. After signing in at the same Tailscale address on a computer, use **Open on phone** in the project top bar to share the current session. [Phone apps and QR codes](/en/docs/get-started/remote-access/#scan-the-phone-qr-code-and-check-connected-devices)

When migrating an existing installation, verify the Tailscale address first, then retire the old entry point. Check the old address from a device outside your tailnet.

## Upgrade and roll back

Record the current version with `cockpit -v` and back up the service user's `~/.cockpit` directory. Use the same global npm installation path as before, and let systemd manage the process.

```bash
sudo systemctl stop opencockpit
sudo npm install -g @surething/cockpit@latest && sudo systemctl start opencockpit
```

Check the systemd status, the local health endpoint, and sign-in at the Tailscale address after upgrading. To roll back, replace `PREVIOUS_VERSION` with the version you recorded and keep the service's `/etc/opencockpit/access.env`. Verify the Tailscale endpoint both signed out and signed in.

```bash
sudo systemctl stop opencockpit
sudo npm install -g @surething/cockpit@PREVIOUS_VERSION && sudo systemctl start opencockpit
```

### Web updates for a managed installation

An installation that runs Cockpit and its updater as separate user-level systemd
services can use the bundled `bin/managed-npm-updater.mjs` with the same Node
installation as Cockpit and Ubuntu's GNU tar. The updater stages the official
npm release in a new directory, then restarts the Cockpit service and checks
the new build. It restores the previous release if that health check fails.

This setup expects the service account to own an installation directory
(`COCKPIT_INSTALL_BASE`, defaulting to `~/.local/share/opencockpit-server`)
with a `releases/` directory and a `current` symlink to the active release.
For a new managed installation, run this as the service account. An existing
managed installation can keep its current layout.

```bash
managed_root="$HOME/.local/share/opencockpit-server"
install -d -m 0700 "$managed_root/releases"
release=$(mktemp -d "$managed_root/releases/initial.XXXXXX")
npm install -g --prefix "$release" --include=optional @surething/cockpit@latest &&
  ln -s "$release" "$managed_root/current"
```

Set the user-level `opencockpit.service` to use the absolute path to
`current/bin/cockpit` with `--port 3457 --no-open`. Copy
`managed-npm-updater.mjs`, `update-control.mjs`, and `instanceLock.mjs` from the
same release's `lib/node_modules/@surething/cockpit/bin/` into a stable
directory outside `releases/`. Set the updater unit's `ExecStart` to
`/absolute/path/to/node /absolute/path/to/managed-npm-updater.mjs`. The web
update switches the application release. To upgrade the separate updater, wait
for any update in progress to finish, replace all three files from the target
npm release, and restart the updater unit.
Give both services the same `COCKPIT_TOKEN` and absolute `COCKPIT_HOME`.
Set `COCKPIT_UPDATE_ORIGIN` to the Tailscale HTTPS origin you looked up after deployment. Include the port if shown and use only the origin.
The updater uses the Node binary in `ExecStart` and the npm beside it.
`COCKPIT_NODE` can override that Node path.

Sign in at the Tailscale HTTPS address to request an update from the web interface.
Cockpit submits updates through a private Unix socket in the installation directory.
Over SSH within the tailnet, `current/bin/cockpit update` uses the same updater, even when Cockpit is stopped.
The web interface shows download progress. An archive download can continue as
long as data arrives. The updater stops the download after 90 seconds without data.

Managed updates use distinct npm user and global configuration paths. They
check the registry for dependency versions on every update and reuse cached
package files. See `~/.cockpit/logs/updater.log`
under the service account, or the equivalent path under `COCKPIT_HOME`.

For manual recovery, check the log and user-level unit status. Stop Cockpit,
point `current` back at the previous release, and start the same unit.

For startup and access errors, see [FAQ & Troubleshooting](/en/docs/reference/faq/).
