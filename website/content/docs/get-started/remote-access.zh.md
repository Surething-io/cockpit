用手机或另一台电脑，通过 Tailscale 访问电脑上的 Cockpit。日常使用私有 HTTPS 域名，也可用 Tailscale IPv4 直连。先按[快速开始](/zh/docs/get-started/quickstart/#安装)启动 Cockpit。

## 准备

1. 在运行 Cockpit 的电脑和手机上安装 Tailscale，并加入同一个 Tailnet。 [安装 Tailscale](https://tailscale.com/docs/install)
2. 在运行 Cockpit 的电脑上打开 `http://127.0.0.1:3457`，进入 **设置 → 远程访问**。
3. 如果还没有访问令牌，点 **生成令牌**，再重启 Cockpit。已生效的令牌可以直接使用。更换令牌后需要重启，远程设备也需要重新登录。

## 用 Tailscale 域名访问

1. 在 Tailscale 的 DNS 设置里启用 MagicDNS 和 HTTPS 证书。 [Tailscale HTTPS 证书说明](https://tailscale.com/docs/how-to/set-up-https-certificates)
2. 在 Cockpit 的 **设置 → 远程访问** 中点 **开启 Tailscale DNS**。设置会显示 Tailscale Serve 提供的私有 HTTPS 地址。 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)
3. 点 **复制打开链接** 或 **查看二维码**，在手机上打开。链接和二维码都包含访问令牌，请按密码保管。

## 用 Tailscale IP 直连

1. 在 **设置 → 远程访问 → IP 直连** 中选运行 Cockpit 的电脑的 Tailscale IPv4 地址，再点 **开启 IP 直连**。
2. 点 **复制打开链接** 或 **查看二维码**，在手机上打开。

IP 直连使用 HTTP，由 Tailscale 加密设备之间的流量。Tailscale DNS 和 IP 直连可同时开启，项目顶栏二维码优先使用 HTTPS 域名。 [Tailscale 加密机制](https://tailscale.com/docs/concepts/tailscale-encryption)

## 手机扫码与在线设备

开启远程入口后，通过 `127.0.0.1` 打开的项目顶栏会显示 **在手机上打开**。用这个二维码可以直达当前会话。回到 **设置 → 远程访问 → 已连接的设备**，可以查看在线设备数量、浏览器、来源 IP 和连接方式。

- **Android**。在 Native Alpha 里添加 Cockpit 的打开链接，就能从应用内打开，也可以创建主屏幕快捷方式。 [Native Alpha](https://github.com/cylonid/NativeAlphaForAndroid)
- **iPhone**。用 Safari 打开 Cockpit。经常使用时，可以在 Safari 中点 **分享 → 添加到主屏幕**。 [Apple 支持](https://support.apple.com/guide/iphone/iphea86e5236/ios)

## 在手机上打开电脑的本地服务

AI 回复里的 `http://localhost:5173/` 这类链接指向运行 Cockpit 的电脑。在手机上点这种链接，Cockpit 会询问是否开放该端口。点 **开放端口** 后，页面会在 Cockpit 内全屏打开，从屏幕左边缘向右滑即可关闭。如果页面空白，点右上角的新窗口按钮。

- 手机需要用 Tailscale 域名打开 Cockpit。用 IP 直连或其他隧道打开时，不能开放端口。
- 每个端口单独开放，只有同一 Tailnet 中已登录 Cockpit 的设备能访问。关闭网页后，端口仍保持开放；重启 Cockpit 或关闭 **Tailscale DNS** 时，所有端口自动关闭。
- 在 **设置 → 远程访问 → 已开放的端口** 中可以查看和关闭端口。手机上也可以点页面顶部的关闭端口按钮。
- 如果网页代码固定请求另一个 `localhost` 端口，这些请求在手机上仍会失败。请改用相对路径，由开发服务器转发。

## 停止与故障排查

- **手机打不开直连地址**。确认手机与电脑已加入同一个 Tailnet，且 **IP 直连**显示 **监听中**。用设置里的链接或二维码重试，确保手机打开的是电脑的 Tailscale IPv4，且地址以 `http://` 开头。
- **关闭远程入口**。在 **设置 → 远程访问** 中，按需点 **关闭 IP 直连** 或 **关闭 Tailscale DNS**。关闭 Tailscale DNS 会同时关闭从链接开放的端口。项目顶栏二维码会切换到仍可用的入口。

### Tailscale 连接慢时检查中继

Tailscale 会尝试在两台设备之间直连。直连失败时，它会自动使用可用的 Peer Relay，或回退到 Tailscale 的 DERP 中继。切换 Cockpit 的 Tailscale IP 和 HTTPS 域名时，两个入口都沿用 Tailscale 选出的连接路径。 [Tailscale 连接类型](https://tailscale.com/docs/reference/connection-types)

在手机打开 Cockpit 时，在电脑终端运行以下命令，把 `my-phone` 换成手机的 Tailscale 设备名或 IP。

```bash
tailscale ping my-phone
tailscale status
```

在 `tailscale status` 中，`direct` 表示直连，`relay` 表示 DERP，`peer-relay` 表示使用自设中继。`tailscale ping` 的首个响应可能经过 DERP，等命令结束再判断最终路径。 [排查 DERP 路由](https://tailscale.com/docs/reference/troubleshooting/network-configuration/derp-routing)

如果两端始终走 DERP 且访问很慢，可以选一台手机和电脑都能通过 UDP 到达的 Tailnet 设备作为 **Peer Relay**。在该设备上启用中继，并在 Tailnet 策略中授权手机和电脑使用它。配置后用 `tailscale status` 确认是否切换到 `peer-relay`，然后继续用原来的 Cockpit 链接访问。 [配置 Tailscale Peer Relay](https://tailscale.com/docs/features/peer-relay)

### 自建 DERP

如果手机所在网络无法通过 UDP 到达 Peer Relay，但能访问 TCP `443`，或者默认 DERP 节点绕路明显，可以在两端都能低延迟访问的地区部署自建 DERP。它在 Tailscale 网络层转发加密流量，手机继续用原来的 Cockpit 链接。 [Tailscale 的 DERP 说明](https://tailscale.com/docs/reference/derp-servers)

1. 准备一台有公网 IP 的服务器和独立域名，运行 Tailscale 的 `derper`。默认配置放行 TCP `80` 和 `443`、UDP `3478`，并允许 ICMP。将中继域名指向 DERP 服务器，由 `derper` 处理 TLS。Cockpit 的访问入口仍在 Tailnet 内。 [部署要求与端口](https://tailscale.com/docs/reference/derp-servers/custom-derp-servers#requirements)
2. 如果中继供自己的 Tailnet 使用，在同机运行 `tailscaled`，并以 `--verify-clients` 启动 `derper`。两者使用同一源码版本。 [客户端验证与版本要求](https://github.com/tailscale/tailscale/blob/main/cmd/derper/README.md)
3. 在 Tailnet 策略的 `derpMap.Regions` 中添加该节点，选一个未使用的 `900`–`999` 区域 ID。初次验证时保留 Tailscale 默认节点作为备用。 [DERP Map 配置示例](https://tailscale.com/docs/reference/derp-servers/custom-derp-servers#add-the-custom-derp-servers-to-your-tailnet)

配置后用 `tailscale netcheck` 查看自建区域是否可达，再用 `tailscale ping my-phone` 和 `tailscale status` 确认实际连接路径。Tailscale 会优先使用可用的直连或 Peer Relay。 [Tailscale 连接类型](https://tailscale.com/docs/reference/connection-types)

如果希望电脑关机后仍能远程使用，见 [服务端部署](/zh/docs/get-started/server-deployment/)。
