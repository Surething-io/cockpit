Use Tailscale to open Cockpit on your computer from a phone or another computer. Use a private HTTPS domain for everyday access, or connect to your Tailscale IPv4 address. Follow [Quickstart](/en/docs/get-started/quickstart/#install) to start Cockpit first.

## Prepare

1. Install Tailscale on the computer running Cockpit and on your phone. Join the same tailnet on both devices. [Install Tailscale](https://tailscale.com/docs/install)
2. On the computer running Cockpit, open `http://127.0.0.1:3457` and go to **Settings → Remote access**.
3. If you need a token, select **Generate token** and restart Cockpit. You can reuse an active token. After replacing a token, restart Cockpit and sign in again on remote devices.

## Connect using a Tailscale domain

1. Enable MagicDNS and HTTPS Certificates in your Tailscale DNS settings. [Enable HTTPS Certificates](https://tailscale.com/docs/how-to/set-up-https-certificates)
2. In Cockpit, open **Settings → Remote access** and select **Enable Tailscale DNS**. Settings shows the private HTTPS address provided by Tailscale Serve. [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)
3. Use **Copy open link** or **Show QR code** to open Cockpit on your phone. Both contain the access token, so treat them like a password.

## Connect directly to a Tailscale IP

1. In **Settings → Remote access → Direct IP access**, select the Tailscale IPv4 address of the computer running Cockpit, then select **Enable IP access**.
2. Use **Copy open link** or **Show QR code** to open Cockpit on your phone.

Direct IP access uses HTTP over the encrypted Tailscale connection. You can enable both direct IP access and Tailscale DNS. The project QR code uses the HTTPS domain when both are active. [Tailscale encryption](https://tailscale.com/docs/concepts/tailscale-encryption)

## Scan the phone QR code and check connected devices

Once remote access is on, **Open on phone** appears in the project top bar when you use `127.0.0.1`. Its QR code can open the current session on your phone. Check **Settings → Remote access → Connected devices** for the online device count, browsers, source IPs, and connection types.

- **Android**. Add the Cockpit link to Native Alpha to open it in the app or create a Home screen shortcut. [Native Alpha](https://github.com/cylonid/NativeAlphaForAndroid)
- **iPhone**. Open Cockpit in Safari. For quick access, choose **Share → Add to Home Screen**. [Apple Support](https://support.apple.com/guide/iphone/iphea86e5236/ios)

## Open a local service from your phone

A link such as `http://localhost:5173/` in an AI reply points to the computer running Cockpit. When you tap one on your phone, Cockpit asks whether to open that port. Select **Open port**, and the page opens full screen inside Cockpit. Swipe right from the left edge to close it. If it stays blank, use the new-window button at the top right.

- Open Cockpit on your phone at its Tailscale domain. Ports cannot be opened over direct IP access or another tunnel.
- Each port is opened separately. Only devices on your tailnet that are signed in to Cockpit can reach it. Closing the page leaves the port open. All opened ports close when Cockpit restarts or you turn off **Tailscale DNS**.
- See and close ports in **Settings → Remote access → Opened ports**. On your phone, you can also use the close port button at the top of the page.
- If the page's code calls another `localhost` port, those requests still fail on the phone. Use relative paths and let the dev server forward them.

## Stop and troubleshoot

- **The phone cannot reach the direct IP address**. Check that both devices are on the same tailnet and that **Direct IP access** shows **Listening**. Try the link or QR code in Settings and check that the phone opens your computer's Tailscale IPv4 address with `http://`.
- **Disable remote access**. In **Settings → Remote access**, choose **Disable IP access** or **Disable Tailscale DNS**. Disabling Tailscale DNS also closes the ports you opened from links. The project QR code switches to the other address if it is still available.

### Check for relays when Tailscale is slow

Tailscale tries to connect the two devices directly. If it cannot, it automatically uses an available Peer Relay or falls back to a Tailscale DERP relay. Both the Tailscale IP and the HTTPS domain in Cockpit use the path that Tailscale selects. [Tailscale connection types](https://tailscale.com/docs/reference/connection-types)

With Cockpit open on your phone, run these commands on the computer. Replace `my-phone` with the phone's Tailscale device name or IP address.

```bash
tailscale ping my-phone
tailscale status
```

In `tailscale status`, `direct` indicates a direct connection, `relay` indicates DERP, and `peer-relay` indicates a relay device in your tailnet. The first ping may go through DERP, so wait for the command to finish before judging the path. [Troubleshoot DERP routing](https://tailscale.com/docs/reference/troubleshooting/network-configuration/derp-routing)

If the connection stays on DERP and performance is poor, you can set up a **Peer Relay** on a tailnet device that both the phone and computer can reach over UDP. Enable the relay on that device and grant both endpoints access to it in your tailnet policy. Check for `peer-relay` in `tailscale status`, then open your existing Cockpit link. [Set up Tailscale Peer Relay](https://tailscale.com/docs/features/peer-relay)

### Run your own DERP server

If your phone can reach TCP port `443` but its network cannot reach a Peer Relay over UDP, or the default DERP route adds significant latency, you can run a DERP server in a region that both devices can reach with low latency. It relays encrypted traffic at the Tailscale network layer. Keep using the same Cockpit link on your phone. [Tailscale DERP servers](https://tailscale.com/docs/reference/derp-servers)

1. Run Tailscale's `derper` on a server with a public IP and a dedicated domain. With the default settings, open TCP ports `80` and `443` and UDP port `3478`, and allow ICMP. Point the relay domain at the DERP server and let `derper` handle TLS. The Cockpit address stays inside your tailnet. [Deployment requirements](https://tailscale.com/docs/reference/derp-servers/custom-derp-servers#requirements)
2. For a relay dedicated to your tailnet, run `tailscaled` on the same host and start `derper` with `--verify-clients`. Use the same source revision for both binaries. [Client verification and version requirements](https://github.com/tailscale/tailscale/blob/main/cmd/derper/README.md)
3. Add the node to `derpMap.Regions` in your tailnet policy using an unused region ID from `900` to `999`. Keep the default Tailscale regions available as a fallback while testing. [DERP map example](https://tailscale.com/docs/reference/derp-servers/custom-derp-servers#add-the-custom-derp-servers-to-your-tailnet)

Use `tailscale netcheck` to check reachability, then `tailscale ping my-phone` and `tailscale status` to see which route the devices use. Tailscale still prefers an available direct connection or Peer Relay. [Tailscale connection types](https://tailscale.com/docs/reference/connection-types)

If you need Cockpit while your computer is off, see [Server Deployment](/en/docs/get-started/server-deployment/).
