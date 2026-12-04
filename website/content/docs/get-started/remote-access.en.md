Reach Cockpit on your own computer or in Docker from a phone or another computer. Projects, terminals, and agents run on your machine.

## Connect directly over a VPN or LAN

Connect the computer and phone to the same VPN or local network. On the computer, open `http://127.0.0.1:3457`, go to **Settings → Remote access**, and enable token authentication. If you generate a token in Settings, restart Cockpit to activate it. Under **Direct IP access**, select an interface address your phone can reach, then choose **Enable IP access**. For Tailscale, select your computer's Tailscale IP. Use **Copy open link** or **Show QR code** to open Cockpit on your phone.

Cockpit listens on the selected IP using the same port as the local listener. The browser connects over HTTP. On a VPN, the VPN provides link encryption. This setting works on macOS, Windows, and Linux.

## Create a Cloudflare Tunnel

If you use Cloudflare Tunnel, keep the connector running while you need remote access.

Add your domain to Cloudflare and choose a dedicated subdomain such as `cockpit.example.com`. In the Cloudflare dashboard, create a remotely managed tunnel using **Cloudflared**. Keep the connector token from the dashboard for the Docker example.

Once Cockpit and your chosen connector are running, add a **Published application route** to the tunnel. Select your subdomain and the **HTTP** service type, and enter `127.0.0.1:3457` as the origin address. Cloudflare serves HTTPS to the browser and the connector reaches Cockpit over loopback. Both examples use the same route. Choose one way to run Cockpit and its connector for each tunnel. [Create a tunnel in the Cloudflare dashboard](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/)

## Run Cockpit on your computer

Run this from the project you want to use remotely. To install Cockpit first, see [Quickstart](/en/docs/get-started/quickstart/#install). If Cockpit is already using port 3457, stop it normally before starting it with this configuration. To reuse an existing access token, first save it in `~/.config/opencockpit/remote-access-token` with permissions set to `600`.

```bash
(
  set -eu
  umask 077
  token_dir="$HOME/.config/opencockpit"
  mkdir -p "$token_dir"
  if [ ! -s "$token_dir/remote-access-token" ]; then
    token=$(openssl rand -hex 32)
    printf '%s\n' "$token" > "$token_dir/remote-access-token"
  fi

  COCKPIT_HOST=127.0.0.1 \
  COCKPIT_TOKEN="$(cat "$token_dir/remote-access-token")" \
  cockpit . --port 3457 --no-open
)
```

Install `cloudflared` on the same computer and run the connector command Cloudflare shows for your operating system. On macOS you can install it with `brew install cloudflared`. Use the dashboard instructions to run the connector as a system service if desired. [Install cloudflared](https://developers.cloudflare.com/tunnel/downloads/)

Cockpit listens on `127.0.0.1:3457`. You can leave your router's port forwarding disabled for this tunnel.

## Run Cockpit in Docker

You need Docker and `docker compose`. Clone the Cockpit repository and open its [Cloudflare Tunnel example](https://github.com/Surething-io/cockpit/tree/main/examples/cloudflare-tunnel). If you already have a checkout, open `examples/cloudflare-tunnel` in it.

```bash
git clone --depth 1 https://github.com/Surething-io/cockpit.git
cd cockpit/examples/cloudflare-tunnel
(umask 077; [ -e .env ] || cp .env.example .env)
openssl rand -hex 32
```

Copy the generated value into `COCKPIT_TOKEN` in `.env` and set `TUNNEL_TOKEN` to the connector token from Cloudflare. Compose requires both values. Keep `.env` on your machine. The example excludes it from Git and the Docker build context.

By default, the image installs the latest published Cockpit package. To build a specific release, set `COCKPIT_VERSION` in `.env`. Start both services.

```bash
docker compose up -d --build
docker compose ps
docker compose logs --tail=50 cockpit cloudflared
```

The containers share a network namespace, so the connector reaches Cockpit at `127.0.0.1:3457` without publishing a host port. The `cockpit-home` named volume holds projects, `~/.cockpit`, and agent credentials stored in the home directory across container recreations.

Run `docker compose exec cockpit bash` to clone projects or sign in to an agent inside the container. Install additional system tools or agent CLIs in the Dockerfile.

## Sign in and scan the phone QR code

After publishing the route, check it from another device. This request carries no Cockpit token and should return `401` when Cloudflare Access is disabled. If it returns `200`, disable the public route while you check that Cockpit loaded its token and the proxy forwards the visitor's address header.

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://cockpit.example.com/api/health
```

1. Open `https://cockpit.example.com/?token=YOUR_ACCESS_TOKEN` in your desktop browser. Cockpit sets a login cookie and removes the token from the URL.
2. Open a project in the desktop workspace. Click **Open on phone** in the project top bar and scan the QR code. If a session is open, the phone goes straight to it. When you open Cockpit on `localhost`, it uses the active direct IP address for the QR code.
3. Open a chat on the phone. To test the terminal WebSocket, tap **Desktop** from the mobile session list and open the terminal in the desktop workspace. The QR code includes the shared access token, so treat it like a password.

To require an email-based identity check before the Cockpit token, configure a [Cloudflare Access self-hosted application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) on the same subdomain. A phone opening the QR link for the first time must also pass Access. Anonymous requests can be redirected or denied by Access before reaching Cockpit.

## Stop and troubleshoot

- **502 from Cloudflare**. Check that Cockpit is running and the tunnel origin is `http://127.0.0.1:3457`. In Docker, check `docker compose ps` and the logs of both services.
- **Disable direct IP access**. Open **Settings → Remote access** on the computer and choose **Disable IP access**. Cockpit closes the selected network listener and removes its link from the toolbar.
- **Pause the Tunnel**. Stop `cloudflared` on your computer, or run `docker compose stop` in Docker. The named volume keeps your projects and sessions. Run `docker compose up -d` to start the containers again.
- **Update the Docker setup**. Run `docker compose build --pull --no-cache cockpit`, then `docker compose up -d --force-recreate` to recreate both containers so the connector moves into Cockpit's new network namespace. If you pinned `COCKPIT_VERSION`, change it in `.env` before building. Keep the existing volume and `.env` file.

If you need Cockpit while your computer is off, see [Server Deployment](/en/docs/get-started/server-deployment/).
