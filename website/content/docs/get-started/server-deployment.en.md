Run OpenCockpit as a systemd service on an Ubuntu server and access it through Tailscale. Project files, terminals, and agent processes stay on the server.

If Cockpit runs on your own computer, see [Remote Access from Your Computer](/en/docs/get-started/remote-access/).

## Install

Use Ubuntu with [Node.js 22.19.0 or later](https://nodejs.org/en/download), npm, Git, and OpenSSL. Install Node and npm system-wide so the service account can run them.

Create a dedicated account and install Cockpit in its home directory. The account then owns the installation, which is what lets Cockpit update itself. `enable-linger` keeps its services running while nobody is signed in.

```bash
sudo useradd --create-home --shell /bin/bash opencockpit
sudo loginctl enable-linger opencockpit
sudo -u opencockpit -H sh -ec '
  cd
  mkdir -p projects
  npm config set prefix "$HOME/.local"
  npm install -g @surething/cockpit
  .local/bin/cockpit -v
'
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

Create an environment file that only the service account can read. The following command generates a token only if the file is absent.

```bash
sudo -u opencockpit -H sh -ec '
  umask 077
  mkdir -p "$HOME/.config/opencockpit" "$HOME/.config/systemd/user"
  if [ ! -e "$HOME/.config/opencockpit/access.env" ]; then
    token=$(openssl rand -hex 32)
    printf "COCKPIT_TOKEN=%s\n" "$token" > "$HOME/.config/opencockpit/access.env"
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

Create the unit with `sudo -u opencockpit -H nano /home/opencockpit/.config/systemd/user/opencockpit.service`. If Node is not in `/usr/local/bin` or `/usr/bin`, add a line such as `Environment=PATH=/path/to/node/bin:/usr/local/bin:/usr/bin:/bin`.

```ini
[Unit]
Description=OpenCockpit

[Service]
WorkingDirectory=%h/projects
Environment=COCKPIT_HOST=127.0.0.1
EnvironmentFile=%h/.config/opencockpit/access.env
ExecStart=%h/.local/bin/cockpit --port 3457 --no-open
Restart=on-failure

[Install]
WantedBy=default.target
```

Start Cockpit and check its local health endpoint. Cockpit reads the saved setting on the first start and after each restart, and starts Tailscale DNS once it loads the access token.

```bash
sudo systemctl --user -M opencockpit@ daemon-reload
sudo systemctl --user -M opencockpit@ enable --now opencockpit
sudo systemctl --user -M opencockpit@ status opencockpit
curl -fsS http://127.0.0.1:3457/api/health
```

Look up the active HTTPS address on the server. If the command prints `starting`, wait a moment and try again. Use `sudo journalctl _SYSTEMD_USER_UNIT=opencockpit.service -n 100 --no-pager` to read the service logs.

```bash
node --input-type=module -e '
  const response = await fetch("http://127.0.0.1:3457/api/tailscale-serve");
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { url, state } = await response.json();
  console.log(url ?? state);
'
```

This deployment reads `COCKPIT_TOKEN` from `/home/opencockpit/.config/opencockpit/access.env`. It takes precedence over any token saved in Cockpit Settings. To rotate it, edit that file and run `sudo systemctl --user -M opencockpit@ restart opencockpit`. Remote devices must sign in with the new token.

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

Cockpit passes these settings to the agent subprocesses and Console commands, and reads history from `CODEX_HOME/sessions` and `CLAUDE_CONFIG_DIR/projects`. Unset variables default to `.codex` and `.claude` under the service account's home. Cockpit's own data directory is unchanged.

These settings do not change the Unix user. Grant the service account directory traversal and transcript read access for history. Resuming sessions also requires write access to the agent state and working credentials. Sharing the full directories can give the service account access to your login credentials, so only do this for a trusted service and avoid making credentials world-readable. After editing the unit, run `sudo systemctl --user -M opencockpit@ daemon-reload` and `sudo systemctl --user -M opencockpit@ restart opencockpit`.

Editing a session in Cockpit, such as deleting a turn, replaces its transcript with a new file owned by the service account. The original user may then be unable to open that session until the ownership is restored. To avoid this, run Cockpit as the same user as the agents, or set default ACLs that give both users access.

## Open on your phone

From another device on the tailnet, check `/api/health` using the address you looked up after deployment or found in Settings. This example uses the HTTPS domain. Substitute your own address and keep the port if one is shown. A request without a token should return `401`.

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://cockpit.example-tailnet.ts.net/api/health
```

To sign in for the first time, open `https://YOUR_DOMAIN/?token=YOUR_ACCESS_TOKEN` in the browser, including the port when shown. Use the token from `/home/opencockpit/.config/opencockpit/access.env`. Then open a session to check live output. After signing in at the same Tailscale address on a computer, use **Open on phone** in the project top bar to share the current session. [Phone apps and QR codes](/en/docs/get-started/remote-access/#scan-the-phone-qr-code-and-check-connected-devices)

When migrating an existing installation, verify the Tailscale address first, then retire the old entry point. Check the old address from a device outside your tailnet.

## Upgrade and roll back

When a new version is out, the version number in the sidebar shows it. Select it and start the update. This works from any browser that is signed in, a remote one included. Cockpit stops while npm installs the release, which takes a few minutes and longer on a slow connection to the npm registry, and then systemd starts the new version. If the new version does not start, Cockpit reinstalls the previous one. Anything running in Cockpit, such as terminals and agent runs, ends with the restart.

Over SSH, this does the same:

```bash
sudo -u opencockpit -H /home/opencockpit/.local/bin/cockpit update
```

The log is at `/home/opencockpit/.cockpit/logs/updater.log`.

To install a specific version by hand, for example to go back to an earlier one, replace `VERSION`:

```bash
sudo systemctl --user -M opencockpit@ stop opencockpit
sudo -u opencockpit -H sh -ec 'cd; npm install -g @surething/cockpit@VERSION'
sudo systemctl --user -M opencockpit@ start opencockpit
```

### System services and `sudo npm` installations

The web update and `cockpit update` refuse and change nothing, because Cockpit can neither replace those files nor restart that service. Upgrade over SSH with `sudo systemctl stop opencockpit`, `sudo npm install -g @surething/cockpit@latest`, and `sudo systemctl start opencockpit`, or move to the setup above. Sessions and settings stay in `~/.cockpit`.

For startup and access errors, see [FAQ & Troubleshooting](/en/docs/reference/faq/).
